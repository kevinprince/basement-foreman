// Usage: BASE=http://localhost:8787 TOKEN=... node test/smoke.mjs
const BASE = process.env.BASE ?? "http://localhost:8787";
const TOKEN = process.env.TOKEN ?? "dev-token";
let n = 0;
const assert = (c, m) => { if (!c) { console.error("FAIL:", m); process.exit(1); } n++; };
const rpc = async (method, params, id = 1) => {
  const r = await fetch(`${BASE}/mcp`, { method: "POST", headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id, method, params }) });
  return r.json();
};
const call = async (name, args) => {
  const r = await rpc("tools/call", { name, arguments: args });
  if (r.error) throw new Error(JSON.stringify(r.error));
  return { ...r.result, data: r.result.isError ? null : JSON.parse(r.result.content[0].text) };
};
const api = (p, o = {}) => fetch(`${BASE}/api${p}`, { ...o, headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json" }, body: o.body && JSON.stringify(o.body) });

assert((await fetch(`${BASE}/mcp`, { method: "POST", body: "{}" })).status === 401, "mcp needs auth");
assert((await fetch(`${BASE}/api/tasks`)).status === 401, "api needs auth");
const init = await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "1" } });
assert(init.result.protocolVersion === "2025-06-18", "init version");
const path = await fetch(`${BASE}/mcp/${TOKEN}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }) });
assert(path.status === 200, "token-in-path auth");
assert((await fetch(`${BASE}/mcp`, { method: "POST", headers: { authorization: `Bearer ${TOKEN}` }, body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) })).status === 202, "notification 202");
const tools = await rpc("tools/list");
assert(tools.result.tools.length >= 15, "tools listed");

const insul = (await call("create_task", { title: "Insulate exterior walls", area: "Rec room", trade: "insulation", estimated_cost: 900 })).data;
const insp = (await call("create_task", { title: "Insulation inspection", trade: "inspection", depends_on: [insul.id] })).data;
const [dry] = (await call("create_tasks", { tasks: [{ title: "Hang drywall", area: "Rec room", trade: "drywall", depends_on: [insp.id] }] })).data;
assert(dry.depends_on[0].id === insp.id, "deps stored");
const cyc = await call("add_dependency", { task_id: insul.id, depends_on_id: dry.id });
assert(cyc.isError, "cycle rejected");
let ready = (await call("list_tasks", { ready_only: true })).data.map((t) => t.id);
assert(ready.includes(insul.id) && !ready.includes(dry.id), "ready only");
await call("update_task", { id: insul.id, status: "done", actual_cost: 950, actor: "duet" });
await call("update_task", { id: insp.id, status: "done" });
ready = (await call("list_tasks", { ready_only: true })).data.map((t) => t.id);
assert(ready.includes(dry.id), "drywall now ready");
await call("add_note", { task_id: dry.id, body: "Use 5/8 type X on ceiling under the kitchen" });
const mat = (await call("add_material", { name: "1/2in drywall 4x8", task_id: dry.id, quantity: 40, unit: "sheets", unit_cost: 15.5 })).data;
assert(mat.total_cost === 620, "auto total");
const full = (await call("get_task", { id: dry.id })).data;
assert(full.notes.length === 1 && full.materials.length === 1, "detail");
const ov = (await call("get_overview", {})).data;
assert(ov.tasks.percent_done === 67 && ov.budget.actual === 950 && ov.budget.materials_total === 620, "overview " + JSON.stringify(ov.budget));
const bad = await call("update_task", { id: dry.id, status: "nope" });
assert(bad.isError, "validation");
const hist = (await call("recent_activity", { limit: 5 })).data;
assert(hist.some((h) => h.actor === "duet"), "actor recorded");

// checklists
const fan = (await call("create_task", { title: "Bathroom rough-in", area: "Bathroom", checklist: ["Fan duct run", "Drain slope checked"] })).data;
assert(fan.checklist.length === 2 && fan.checklist.every((c) => !c.done), "checklist on create");
let cl = (await call("add_checklist_items", { task_id: fan.id, items: ["Shower valve depth"] })).data;
assert(cl.items.length === 3 && cl.items[2].text === "Shower valve depth", "append checklist");
cl = (await call("update_checklist_item", { id: cl.items[0].id, done: true, actor: "duet" })).data;
assert(cl.items[0].done && cl.items[0].done_at, "tick item");
const listed = (await call("list_tasks", { q: "rough-in" })).data[0];
assert(listed.checklist_total === 3 && listed.checklist_done === 1, "checklist counts");
cl = (await call("delete_checklist_item", { id: cl.items[1].id })).data;
assert(cl.items.length === 2, "delete item");
const rc = await api(`/tasks/${fan.id}/checklist`, { method: "POST", body: { items: ["GFCI by vanity"] } });
assert(rc.status === 201 && (await rc.json()).items.length === 3, "rest checklist add");
const rid = (await (await api(`/tasks/${fan.id}`)).json()).checklist[2].id;
assert((await (await api(`/checklist/${rid}`, { method: "PATCH", body: { done: true } })).json()).items[2].done, "rest tick");
await api(`/tasks/${fan.id}`, { method: "DELETE" });

// checkoff items
let fx = (await call("add_checkoff_items", { items: [{ area: "Rec room", type: "outlet", count: 3 }, { area: "Rec room", type: "switch", location: "by stairs" }] })).data;
assert(fx.length === 4 && fx[3].location === "by stairs" && fx[0].rough_in === false, "add items");
const tick = (await call("tick_checkoff_stage", { stage: "rough_in", area: "Rec room", type: "outlet" })).data;
assert(tick.updated === 3, "bulk tick");
assert((await call("tick_checkoff_stage", { stage: "rough_in" })).isError, "bulk tick needs a target");
await call("update_checkoff_item", { id: fx[3].id, rough_in: true, inspected: true });
const left = (await call("list_checkoff_items", { not_done: "inspected" })).data;
assert(left.length === 3, "not_done filter");
const sum = (await call("checkoff_summary", {})).data;
assert(sum.totals.total === 4 && sum.totals.rough_in === 4 && sum.totals.inspected === 1, "checkoff summary");
assert((await call("get_overview", {})).data.checkoff.total === 4, "overview checkoff");

// photos (1x1 PNG)
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const form = new FormData();
form.append("file", new Blob([png], { type: "image/png" }), "a.png");
form.append("fixture_id", String(fx[3].id)); form.append("caption", "switch box");
const up = await fetch(`${BASE}/api/photos`, { method: "POST", body: form, headers: { authorization: `Bearer ${TOKEN}` } });
const photo = await up.json();
assert(up.status === 201 && photo.area === "Rec room", "upload + area inferred " + JSON.stringify(photo));
const badForm = new FormData(); badForm.append("file", new Blob(["hi"], { type: "text/plain" }), "a.txt");
assert((await fetch(`${BASE}/api/photos`, { method: "POST", body: badForm, headers: { authorization: `Bearer ${TOKEN}` } })).status === 400, "reject non-image");
const fileRes = await api(`/photos/${photo.id}/file`);
assert(fileRes.headers.get("content-type") === "image/png" && (await fileRes.arrayBuffer()).byteLength === png.length, "serve file");
assert((await fetch(`${BASE}/api/photos/${photo.id}/file`)).status === 401, "file needs auth");
const view = await rpc("tools/call", { name: "view_photo", arguments: { id: photo.id } });
assert(view.result.content[0].type === "image" && view.result.content[0].data === png.toString("base64"), "mcp view photo");
assert((await call("list_photos", { fixture_id: fx[3].id })).data.length === 1, "list photos");
assert((await call("list_checkoff_items", { area: "rec room" })).data.find((x) => x.id === fx[3].id).photo_count === 1, "photo count");
await call("delete_photo", { id: photo.id });
assert((await api(`/photos/${photo.id}/file`)).status === 404, "photo deleted");

// REST
const r = await api(`/tasks/${dry.id}`, { method: "PATCH", body: { status: "in_progress" } });
assert(r.ok && (await r.json()).status === "in_progress", "rest patch");
assert((await api(`/tasks/99999`)).status === 404, "404");
assert((await api(`/tasks`, { method: "POST", body: {} })).status === 400, "400");
assert((await api(`/tasks/${insul.id}`, { method: "DELETE" })).ok, "delete");
assert((await (await api(`/tasks/${insp.id}`)).json()).depends_on.length === 0, "cascade deps");
assert((await fetch(`${BASE}/`)).headers.get("content-type").includes("text/html"), "ui served");
console.log(`ok: ${n} checks passed`);
