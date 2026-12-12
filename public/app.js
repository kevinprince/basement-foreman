const STATUSES = ["todo", "in_progress", "blocked", "done", "cancelled"];
const STATUS_LABEL = { todo: "To do", in_progress: "In progress", blocked: "Blocked", done: "Done", cancelled: "Cancelled" };
const MATERIAL_STATUSES = ["needed", "ordered", "have", "installed", "returned"];
const STAGES = ["rough_in", "inspected", "finished"];
const STAGE_LABEL = { rough_in: "Rough-in", inspected: "Inspected", finished: "Finished" };
const FIXTURE_TYPES = ["outlet", "GFCI outlet", "switch", "dimmer", "light", "pot light", "smoke/CO alarm", "exhaust fan",
  "data/TV", "heat register", "cold air return", "sink", "toilet", "shower", "other"];
const TRADES = ["planning", "permit", "demo", "waterproofing", "framing", "plumbing", "electrical", "hvac", "insulation",
  "inspection", "drywall", "paint", "flooring", "tile", "trim", "doors", "cabinetry", "fixtures", "cleanup", "other"];

const $ = (s, el = document) => el.querySelector(s);
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const money = (n) => (n == null ? "—" : n.toLocaleString(undefined, { style: "currency", currency: "USD", maximumFractionDigits: 0 }));
const opts = (list, sel, labels = {}) => list.map((v) => `<option value="${esc(v)}" ${v === sel ? "selected" : ""}>${esc(labels[v] ?? v)}</option>`).join("");

let view = localStorage.getItem("view") || "overview";
let allTasks = [];

// ---------- API ----------
// Behind Cloudflare Access the browser is already signed in and no token is needed;
// otherwise the access token is asked for once and kept in this browser.
function authHeaders() {
  const token = localStorage.getItem("token");
  return token ? { authorization: `Bearer ${token}`, "x-actor": localStorage.getItem("actor") || "user" } : {};
}
async function api(path, { method = "GET", body } = {}) {
  const res = await fetch(`/api${path}`, {
    method,
    headers: { ...authHeaders(), "content-type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 401) { await login(); return api(path, { method, body }); }
  const data = await res.json();
  if (!res.ok) { toast(data.error || "Request failed"); throw new Error(data.error); }
  return data;
}

function login() {
  const dlg = $("#login-dialog");
  return new Promise((resolve) => {
    $("#login-form").onsubmit = () => { localStorage.setItem("token", $("#login-form").token.value.trim()); resolve(); };
    dlg.showModal();
  });
}

function toast(msg) {
  const t = $("#toast"); t.textContent = msg; t.hidden = false;
  clearTimeout(toast.timer); toast.timer = setTimeout(() => (t.hidden = true), 2500);
}

// ---------- shared ----------
async function refreshValues() {
  const v = await api("/values");
  const fill = (id, vals, extra = []) => ($(id).innerHTML = [...new Set([...vals, ...extra])].map((x) => `<option value="${esc(x)}">`).join(""));
  fill("#dl-area", v.areas); fill("#dl-trade", v.trades, TRADES); fill("#dl-ftype", v.fixture_types, FIXTURE_TYPES);
  for (const [id, vals, all] of [["#f-area", v.areas, "All areas"], ["#f-trade", v.trades, "All trades"]]) {
    const cur = $(id).value;
    $(id).innerHTML = `<option value="">${all}</option>` + opts(vals, cur);
  }
}

function filterQuery(forBoard) {
  const p = new URLSearchParams();
  for (const [k, id] of [["q", "#f-q"], ["area", "#f-area"], ["trade", "#f-trade"]]) if ($(id).value) p.set(k, $(id).value);
  if ($("#f-ready").checked) p.set("ready_only", "true");
  if ($("#f-closed").checked || forBoard) p.set("include_closed", "true");
  return p.toString();
}

function taskCard(t) {
  return `<div class="task s-${t.status}" draggable="true" data-id="${t.id}">
    <div class="t">${esc(t.title)}</div>
    <div class="meta">
      ${t.area ? `<span class="chip">${esc(t.area)}</span>` : ""}
      ${t.trade ? `<span class="chip">${esc(t.trade)}</span>` : ""}
      ${t.open_dependencies && t.status === "todo" ? `<span class="chip warn">waiting on ${t.open_dependencies}</span>` : ""}
      ${t.subtask_count ? `<span>${t.subtask_count} subtasks</span>` : ""}
      ${t.checklist_total ? `<span class="chip ${t.checklist_done === t.checklist_total ? "ok" : ""}">☑ ${t.checklist_done}/${t.checklist_total}</span>` : ""}
      ${t.note_count ? `<span>💬 ${t.note_count}</span>` : ""}
      ${t.photo_count ? `<span>📷 ${t.photo_count}</span>` : ""}
      ${t.estimated_cost != null ? `<span>${money(t.estimated_cost)}</span>` : ""}
    </div>
    ${t.status === "blocked" && t.blocked_reason ? `<div class="meta">⚠ ${esc(t.blocked_reason)}</div>` : ""}
  </div>`;
}

// ---------- views ----------
async function renderOverview(main) {
  const o = await api("/overview");
  const b = o.budget;
  const card = (label, value, sub = "") => `<div class="card"><div class="label">${label}</div><div class="value">${value}</div><div class="sub">${sub}</div></div>`;
  const list = (items, fmt) => (items.length ? `<ul class="mini">${items.map((t) => `<li data-id="${t.id}">${fmt(t)}</li>`).join("")}</ul>` : `<p class="empty">Nothing here.</p>`);
  main.innerHTML = `
    <div class="cards">
      ${card("Progress", `${o.tasks.percent_done}%`, `${o.tasks.by_status.done ?? 0} of ${o.tasks.total - (o.tasks.by_status.cancelled ?? 0)} tasks done`)}
      ${card("In progress", o.tasks.by_status.in_progress ?? 0, `${o.tasks.by_status.blocked ?? 0} blocked`)}
      ${card("To do", o.tasks.by_status.todo ?? 0, `${o.ready_to_start.length} ready to start`)}
      ${card("Spent", money(b.actual), `of ${money(b.estimated)} estimated`)}
      ${card("Remaining est.", money(b.remaining_estimated), "still to do")}
      ${o.checkoff.total ? card("Checkoff", `${o.checkoff.finished}/${o.checkoff.total}`, `finished · ${o.checkoff.rough_in} roughed in · ${o.checkoff.inspected} inspected`) : ""}
      ${card("Materials", money(b.materials_total), `${(o.materials.find((m) => m.status === "needed") || {}).n ?? 0} items still needed`)}
    </div>
    <div class="cols">
      <div class="panel"><h3>Progress by area</h3>
        ${o.areas.length ? o.areas.map((a) => `<div class="area-row"><span>${esc(a.area)}</span>
          <div class="bar"><span style="width:${a.total ? Math.round((a.closed / a.total) * 100) : 0}%"></span></div>
          <span class="n">${a.closed}/${a.total}</span></div>`).join("") : `<p class="empty">No tasks yet.</p>`}
      </div>
      <div class="panel"><h3>Ready to start</h3>${list(o.ready_to_start, (t) => `${esc(t.title)} <span class="why">${[t.area, t.trade].filter(Boolean).map(esc).join(" · ")}</span>`)}</div>
      <div class="panel"><h3>In progress</h3>${list(o.in_progress, (t) => `${esc(t.title)} ${t.area ? `<span class="why">${esc(t.area)}</span>` : ""}`)}</div>
      <div class="panel"><h3>Blocked</h3>${list(o.blocked, (t) => `${esc(t.title)}<div class="why">${esc(t.blocked_reason || "")}</div>`)}</div>
    </div>`;
  main.querySelectorAll("li[data-id]").forEach((li) => (li.onclick = () => openTask(+li.dataset.id)));
}

async function renderBoard(main) {
  const tasks = await api(`/tasks?${filterQuery(true)}`);
  const showDone = $("#f-closed").checked;
  const cols = ["todo", "in_progress", "blocked", "done"];
  main.innerHTML = `<div class="board">${cols.map((s) => {
    let items = tasks.filter((t) => t.status === s);
    if (s === "done" && !showDone) items = items.sort((a, b) => (b.completed_at || "").localeCompare(a.completed_at || "")).slice(0, 10);
    return `<div class="column" data-status="${s}"><h3><span class="dot" style="background:var(--${s})"></span>${STATUS_LABEL[s]} <span class="count">${tasks.filter((t) => t.status === s).length}</span></h3>
      ${items.map(taskCard).join("")}</div>`;
  }).join("")}</div>`;
  main.querySelectorAll(".task").forEach((el) => {
    el.onclick = () => openTask(+el.dataset.id);
    el.ondragstart = (e) => e.dataTransfer.setData("text/plain", el.dataset.id);
  });
  main.querySelectorAll(".column").forEach((col) => {
    col.ondragover = (e) => { e.preventDefault(); col.classList.add("over"); };
    col.ondragleave = () => col.classList.remove("over");
    col.ondrop = async (e) => {
      e.preventDefault(); col.classList.remove("over");
      const id = +e.dataTransfer.getData("text/plain");
      const t = tasks.find((x) => x.id === id);
      if (!t || t.status === col.dataset.status) return;
      await api(`/tasks/${id}`, { method: "PATCH", body: { status: col.dataset.status } });
      render();
    };
  });
}

async function renderList(main) {
  const tasks = await api(`/tasks?${filterQuery(false)}`);
  const groupBy = localStorage.getItem("groupBy") || "area";
  const groups = {};
  for (const t of tasks) (groups[t[groupBy] || "(none)"] ??= []).push(t);
  main.innerHTML = `<div class="toolbar">Group by <select id="group-by">${opts(["area", "trade", "status"], groupBy)}</select>
      <span class="spacer"></span><span class="why">${tasks.length} tasks</span></div>
    <table><thead><tr><th>Task</th><th>Status</th><th>Area</th><th>Trade</th><th class="num">Est.</th><th class="num">Actual</th></tr></thead>
    <tbody>${Object.keys(groups).sort().map((g) => `<tr class="group"><td colspan="6">${esc(STATUS_LABEL[g] ?? g)} <span class="why">(${groups[g].length})</span></td></tr>` +
      groups[g].map((t) => `<tr data-id="${t.id}">
        <td>${t.parent_id ? "↳ " : ""}${esc(t.title)}${t.open_dependencies && t.status === "todo" ? ` <span class="chip warn">waiting on ${t.open_dependencies}</span>` : ""}</td>
        <td><select class="status-select" data-id="${t.id}">${opts(STATUSES, t.status, STATUS_LABEL)}</select></td>
        <td>${esc(t.area)}</td><td>${esc(t.trade)}</td>
        <td class="num">${money(t.estimated_cost)}</td><td class="num">${money(t.actual_cost)}</td></tr>`).join("")).join("")}
    </tbody></table>`;
  $("#group-by").onchange = (e) => { localStorage.setItem("groupBy", e.target.value); render(); };
  main.querySelectorAll("tbody tr[data-id]").forEach((tr) => (tr.onclick = (e) => { if (e.target.tagName !== "SELECT") openTask(+tr.dataset.id); }));
  main.querySelectorAll(".status-select").forEach((s) => (s.onchange = async () => { await api(`/tasks/${s.dataset.id}`, { method: "PATCH", body: { status: s.value } }); toast("Updated"); }));
}

async function renderMaterials(main) {
  const filter = localStorage.getItem("matFilter") || "";
  const items = await api(`/materials${filter ? `?status=${filter}` : ""}`);
  const total = items.filter((m) => m.status !== "returned").reduce((a, m) => a + (m.total_cost || 0), 0);
  main.innerHTML = `<div class="toolbar">
      <select id="mat-filter"><option value="">All</option><option value="needed,ordered" ${filter === "needed,ordered" ? "selected" : ""}>Still to get</option>${opts(MATERIAL_STATUSES, filter)}</select>
      <span class="spacer"></span><span class="why">${items.length} items · ${money(total)}</span>
      <button id="new-material" class="primary">+ Material</button></div>
    <table><thead><tr><th>Item</th><th>Status</th><th class="num">Qty</th><th>Vendor</th><th>For task</th><th class="num">Unit</th><th class="num">Total</th></tr></thead>
    <tbody>${items.map((m) => `<tr data-id="${m.id}"><td>${esc(m.name)}${m.url ? ` <a href="${esc(m.url)}" target="_blank" rel="noopener">↗</a>` : ""}</td>
      <td><select class="status-select" data-id="${m.id}">${opts(MATERIAL_STATUSES, m.status)}</select></td>
      <td class="num">${m.quantity ?? ""} ${esc(m.unit)}</td><td>${esc(m.vendor)}</td><td>${esc(m.task_title)}</td>
      <td class="num">${money(m.unit_cost)}</td><td class="num">${money(m.total_cost)}</td></tr>`).join("") || `<tr><td colspan="7" class="empty">No materials.</td></tr>`}</tbody></table>`;
  $("#mat-filter").onchange = (e) => { localStorage.setItem("matFilter", e.target.value); render(); };
  $("#new-material").onclick = () => openMaterial(null);
  main.querySelectorAll("tbody tr[data-id]").forEach((tr) => (tr.onclick = (e) => { if (!["SELECT", "A"].includes(e.target.tagName)) openMaterial(items.find((m) => m.id === +tr.dataset.id)); }));
  main.querySelectorAll(".status-select").forEach((s) => (s.onchange = async () => { await api(`/materials/${s.dataset.id}`, { method: "PATCH", body: { status: s.value } }); toast("Updated"); }));
}

// ---------- photos ----------
const blobUrls = new Map();
async function photoSrc(p) {
  if (!blobUrls.has(p.id)) {
    const res = await fetch(p.url, { headers: authHeaders() });
    blobUrls.set(p.id, URL.createObjectURL(await res.blob()));
  }
  return blobUrls.get(p.id);
}

function renderThumbs(el, photos, onChange) {
  el.innerHTML = photos.length ? photos.map((p) => `<button type="button" class="thumb" data-id="${p.id}"><img alt="${esc(p.caption)}"></button>`).join("") : `<div class="empty">No photos yet.</div>`;
  el.querySelectorAll(".thumb").forEach(async (b) => {
    const p = photos.find((x) => x.id === +b.dataset.id);
    b.querySelector("img").src = await photoSrc(p);
    b.onclick = () => openPhoto(p, onChange || (() => renderThumbs(el, photos.filter((x) => x.id !== p.id || !p._deleted))));
  });
}

/** Shrink big camera photos before upload so they're quick to send and for Claude to view. */
async function shrink(file) {
  try {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, 2000 / Math.max(bmp.width, bmp.height));
    const w = Math.round(bmp.width * scale), h = Math.round(bmp.height * scale);
    const canvas = document.createElement("canvas"); canvas.width = w; canvas.height = h;
    canvas.getContext("2d").drawImage(bmp, 0, 0, w, h);
    const blob = await new Promise((r) => canvas.toBlob(r, "image/jpeg", 0.85));
    return { blob, name: "photo.jpg", w, h };
  } catch {
    return { blob: file, name: file.name, w: null, h: null };
  }
}

function takePhoto(links, done) {
  const input = document.createElement("input");
  input.type = "file"; input.accept = "image/*"; input.multiple = true;
  input.onchange = async () => {
    const files = [...input.files];
    for (const [i, file] of files.entries()) {
      toast(`Uploading ${files.length > 1 ? `${i + 1} of ${files.length}` : "photo"}…`);
      const { blob, name, w, h } = await shrink(file);
      const form = new FormData();
      form.append("file", blob, name);
      for (const [k, v] of Object.entries(links)) if (v != null) form.append(k, v);
      if (w) { form.append("width", w); form.append("height", h); }
      const res = await fetch("/api/photos", { method: "POST", body: form,
        headers: authHeaders() });
      if (!res.ok) { toast((await res.json()).error || "Upload failed"); return; }
    }
    toast(files.length > 1 ? `${files.length} photos saved` : "Photo saved");
    done?.();
  };
  input.click();
}

async function openPhoto(p, onChange) {
  const dlg = $("#photo-dialog"), f = $("#photo-form");
  $("#photo-full").src = await photoSrc(p);
  $("#photo-meta").textContent = [new Date(p.created_at).toLocaleString(), p.area, p.task_title, p.fixture_label, p.author].filter(Boolean).join(" · ");
  f.caption.value = p.caption || "";
  f.onsubmit = async (e) => { e.preventDefault(); await api(`/photos/${p.id}`, { method: "PATCH", body: { caption: f.caption.value.trim() } }); dlg.close(); toast("Saved"); onChange?.(); };
  $("#delete-photo").onclick = async () => {
    if (!confirm("Delete this photo?")) return;
    await api(`/photos/${p.id}`, { method: "DELETE" }); p._deleted = true; dlg.close(); onChange?.();
  };
  dlg.showModal();
}

async function renderPhotos(main) {
  const area = localStorage.getItem("photoArea") || "";
  const [photos, values] = await Promise.all([api(`/photos${area ? `?area=${encodeURIComponent(area)}` : ""}`), api("/values")]);
  main.innerHTML = `<div class="toolbar"><select id="photo-area"><option value="">All rooms</option>${opts(values.areas, area)}</select>
    <span class="spacer"></span><span class="why">${photos.length} photos</span><button id="add-photo" class="primary">📷 Add photo</button></div>
    <div class="gallery">${photos.map((p) => `<button class="tile" data-id="${p.id}"><img alt=""><span>${esc(p.caption || p.fixture_label || p.task_title || p.area || "")}</span></button>`).join("") || `<p class="empty">No photos yet. Use 📷 on a phone to take one.</p>`}</div>`;
  $("#photo-area").onchange = (e) => { localStorage.setItem("photoArea", e.target.value); render(); };
  $("#add-photo").onclick = () => takePhoto({ area: area || null }, render);
  main.querySelectorAll(".tile").forEach(async (b) => {
    const p = photos.find((x) => x.id === +b.dataset.id);
    b.querySelector("img").src = await photoSrc(p);
    b.onclick = () => openPhoto(p, render);
  });
}

// ---------- checkoff ----------
async function renderCheckoff(main) {
  const area = localStorage.getItem("fxArea") || "", type = localStorage.getItem("fxType") || "";
  const hideDone = localStorage.getItem("fxHideDone") === "1";
  const q = new URLSearchParams(); if (area) q.set("area", area); if (type) q.set("type", type); if (hideDone) q.set("not_done", "finished");
  const [items, values] = await Promise.all([api(`/fixtures?${q}`), api("/values")]);
  const groups = {};
  for (const it of items) (groups[it.area] ??= []).push(it);
  const count = (list, s) => list.filter((x) => x[s]).length;
  main.innerHTML = `<div class="toolbar">
      <select id="fx-area"><option value="">All rooms</option>${opts(values.areas, area)}</select>
      <select id="fx-type"><option value="">Everything</option>${opts(values.fixture_types, type)}</select>
      <label class="inline"><input type="checkbox" id="fx-hide" ${hideDone ? "checked" : ""}> Hide finished</label>
      <span class="spacer"></span><button id="fx-add" class="primary">+ Add items</button></div>
    ${Object.keys(groups).sort().map((g) => `<table class="checkoff"><thead>
      <tr><th>${esc(g)} <span class="why">${groups[g].length}</span></th>${STAGES.map((s) =>
        `<th class="stage"><button class="tick-all" data-area="${esc(g)}" data-stage="${s}" title="Tick all">${STAGE_LABEL[s]}<br><span class="why" data-count="${esc(g)}|${s}">${count(groups[g], s)}/${groups[g].length}</span></button></th>`).join("")}<th></th></tr></thead>
      <tbody>${groups[g].map((it) => `<tr data-id="${it.id}" class="${it.finished ? "is-done" : ""}">
        <td class="fx-label"><b>${esc(it.type)}</b> ${esc(it.location)}${it.note ? `<div class="why">${esc(it.note)}</div>` : ""}</td>
        ${STAGES.map((s) => `<td class="stage"><input type="checkbox" class="big" data-stage="${s}" ${it[s] ? "checked" : ""} aria-label="${STAGE_LABEL[s]}"></td>`).join("")}
        <td class="fx-actions"><button class="ghost fx-photo" title="Photo">📷${it.photo_count ? `<small>${it.photo_count}</small>` : ""}</button><button class="ghost fx-del" title="Remove">✕</button></td>
      </tr>`).join("")}</tbody></table>`).join("") || `<p class="empty">Nothing to check off yet. Add the outlets, switches and lights for each room, or ask Claude to.</p>`}`;
  $("#fx-area").onchange = (e) => { localStorage.setItem("fxArea", e.target.value); render(); };
  $("#fx-type").onchange = (e) => { localStorage.setItem("fxType", e.target.value); render(); };
  $("#fx-hide").onchange = (e) => { localStorage.setItem("fxHideDone", e.target.checked ? "1" : ""); render(); };
  $("#fx-add").onclick = () => openFixtureAdd(area);
  main.querySelectorAll("tr[data-id]").forEach((tr) => {
    const it = items.find((x) => x.id === +tr.dataset.id);
    tr.querySelectorAll("input.big").forEach((cb) => (cb.onchange = async () => {
      await api(`/fixtures/${it.id}`, { method: "PATCH", body: { [cb.dataset.stage]: cb.checked } });
      it[cb.dataset.stage] = cb.checked;
      const cell = [...main.querySelectorAll("[data-count]")].find((x) => x.dataset.count === `${it.area}|${cb.dataset.stage}`);
      if (cell) cell.textContent = `${count(groups[it.area], cb.dataset.stage)}/${groups[it.area].length}`;
      if (hideDone && it.finished) render(); else tr.classList.toggle("is-done", it.finished);
    }));
    tr.querySelector(".fx-label").onclick = async () => {
      const loc = prompt(`Where is this ${it.type}?`, it.location);
      if (loc === null) return;
      const note = prompt("Note (optional)", it.note);
      await api(`/fixtures/${it.id}`, { method: "PATCH", body: { location: loc, note: note ?? it.note } });
      render();
    };
    tr.querySelector(".fx-photo").onclick = async () => {
      const photos = await api(`/photos?fixture_id=${it.id}`);
      if (photos.length && !confirm(`${photos.length} photo(s) already. OK to add another, Cancel to view them.`)) {
        return openPhoto(photos[0], render);
      }
      takePhoto({ fixture_id: it.id }, render);
    };
    tr.querySelector(".fx-del").onclick = async () => {
      if (!confirm(`Remove ${it.type} ${it.location}?`)) return;
      await api(`/fixtures/${it.id}`, { method: "DELETE" }); render();
    };
  });
  main.querySelectorAll(".tick-all").forEach((b) => (b.onclick = async () => {
    const list = groups[b.dataset.area].filter((x) => !type || x.type === type);
    const allDone = list.every((x) => x[b.dataset.stage]);
    if (!confirm(`${allDone ? "Untick" : "Tick"} ${STAGE_LABEL[b.dataset.stage]} for all ${list.length} items in ${b.dataset.area}?`)) return;
    await api("/fixtures/stage", { method: "POST", body: { stage: b.dataset.stage, done: !allDone, ids: list.map((x) => x.id) } });
    render();
  }));
}

function openFixtureAdd(area) {
  const dlg = $("#fixture-dialog"), f = $("#fixture-form");
  f.reset(); f.area.value = area || "";
  f.onsubmit = async (e) => {
    e.preventDefault();
    await api("/fixtures", { method: "POST", body: [{ area: f.area.value.trim(), type: f.type.value.trim(), count: Number(f.count.value), location: f.location.value.trim() }] });
    dlg.close(); toast("Added"); refreshValues(); render();
  };
  dlg.showModal();
}

async function renderActivity(main) {
  const rows = await api("/activity?limit=200");
  const describe = (a) => {
    if (a.action === "update" && a.entity === "task") return Object.entries(a.detail).map(([k, v]) => `${k}: ${esc(v.from ?? "—")} → ${esc(v.to ?? "—")}`).join("; ");
    if (a.detail.title || a.detail.name) return esc(a.detail.title || a.detail.name);
    return esc(JSON.stringify(a.detail));
  };
  main.innerHTML = `<table><thead><tr><th>When</th><th>Who</th><th>What</th><th>Task</th><th>Details</th></tr></thead><tbody>
    ${rows.map((a) => `<tr ${a.entity === "task" && a.task_title ? `data-id="${a.entity_id}"` : ""}><td>${new Date(a.created_at).toLocaleString()}</td><td>${esc(a.actor)}</td>
      <td>${esc(a.action)} ${esc(a.entity)}</td><td>${esc(a.task_title)}</td><td>${describe(a)}</td></tr>`).join("") || `<tr><td colspan="5" class="empty">No activity yet.</td></tr>`}</tbody></table>`;
  main.querySelectorAll("tbody tr[data-id]").forEach((tr) => (tr.onclick = () => openTask(+tr.dataset.id)));
}

// ---------- task dialog ----------
const NUM_FIELDS = ["estimated_cost", "actual_cost"];
const TEXT_FIELDS = ["area", "trade", "blocked_reason"];

async function openTask(id) {
  const dlg = $("#task-dialog"), f = $("#task-form");
  allTasks = await api("/tasks?include_closed=true");
  const t = id ? await api(`/tasks/${id}`) : { status: "todo", depends_on: [] };
  const others = allTasks.filter((x) => x.id !== id);
  f.reset();
  f.title.value = t.title ?? "";
  f.status.innerHTML = opts(STATUSES, t.status, STATUS_LABEL);
  f.parent_id.innerHTML = `<option value="">(none)</option>` + others.map((x) => `<option value="${x.id}" ${x.id === t.parent_id ? "selected" : ""}>#${x.id} ${esc(x.title)}</option>`).join("");
  const depIds = new Set((t.depends_on || []).map((d) => d.id ?? d));
  f.depends_on.innerHTML = others.map((x) => `<option value="${x.id}" ${depIds.has(x.id) ? "selected" : ""}>#${x.id} ${esc(x.title)} (${STATUS_LABEL[x.status]})</option>`).join("");
  for (const k of [...TEXT_FIELDS, ...NUM_FIELDS]) f[k].value = t[k] ?? "";
  f.description.value = t.description ?? "";
  $("#delete-task").hidden = !id;

  const link = (x) => `<a data-open="${x.id}">#${x.id} ${esc(x.title)} (${STATUS_LABEL[x.status]})</a>`;
  $("#task-extra").innerHTML = `<div class="section-title">Checklist</div><div id="checklist"></div>
    <div class="note-add"><input id="check-new" placeholder="${id ? "Add an item…" : "Add an item (saved with the task)…"}"><button type="button" id="check-add">Add</button></div>` + (id ? `
    ${t.blocks?.length ? `<div class="section-title">Blocks</div><div class="links">${t.blocks.map(link).join("")}</div>` : ""}
    ${t.subtasks?.length ? `<div class="section-title">Subtasks</div><div class="links">${t.subtasks.map(link).join("")}</div>` : ""}
    ${t.materials?.length ? `<div class="section-title">Materials</div><div>${t.materials.map((m) => `${esc(m.name)} (${esc(m.status)})`).join(", ")}</div>` : ""}
    <div class="section-title">Photos</div>
    <div class="thumbs" id="task-photos"></div>
    <button type="button" id="task-photo" style="align-self:start">📷 Add photo</button>
    <div class="section-title">Notes</div>
    ${t.notes.map((n) => `<div class="note"><div class="by">${esc(n.author)} · ${new Date(n.created_at).toLocaleString()}</div>${esc(n.body)}</div>`).join("") || `<div class="empty">No notes yet.</div>`}
    <div class="note-add"><textarea id="note-body" rows="2" placeholder="Add a note…"></textarea><button type="button" id="add-note">Add</button></div>
    <button type="button" id="add-subtask" class="ghost" style="align-self:start">+ Add subtask</button>
    ${t.history?.length ? `<details><summary class="section-title">History</summary><div class="history">${t.history.map((h) => `<div>${new Date(h.created_at).toLocaleString()} · ${esc(h.actor)} · ${esc(h.action)} ${h.action === "update" ? esc(Object.keys(h.detail).join(", ")) : ""}</div>`).join("")}</div></details>` : ""}` : "");
  $("#task-extra").querySelectorAll("[data-open]").forEach((a) => (a.onclick = () => openTask(+a.dataset.open)));
  let pending = [];
  const renderChecklist = (items) => {
    $("#checklist").innerHTML = items.map((c, i) => `<div class="check ${c.done ? "done" : ""}">
      <input type="checkbox" data-i="${i}" ${c.done ? "checked" : ""} ${id ? "" : "disabled"}><span>${esc(c.text)}</span>
      <button type="button" class="ghost del" data-i="${i}" title="Remove">✕</button></div>`).join("") || `<div class="empty">No checklist items.</div>`;
    $("#checklist").querySelectorAll("input[type=checkbox]").forEach((cb) => (cb.onchange = async () => {
      const item = items[+cb.dataset.i];
      renderChecklist((await api(`/checklist/${item.id}`, { method: "PATCH", body: { done: cb.checked } })).items);
    }));
    $("#checklist").querySelectorAll(".del").forEach((b) => (b.onclick = async () => {
      if (!id) { pending.splice(+b.dataset.i, 1); return renderChecklist(pending.map((text) => ({ text }))); }
      renderChecklist((await api(`/checklist/${items[+b.dataset.i].id}`, { method: "DELETE" })).items);
    }));
  };
  renderChecklist(id ? t.checklist : []);
  const addItem = async () => {
    const text = $("#check-new").value.trim();
    if (!text) return;
    $("#check-new").value = "";
    if (!id) { pending.push(text); return renderChecklist(pending.map((x) => ({ text: x }))); }
    renderChecklist((await api(`/tasks/${id}/checklist`, { method: "POST", body: { items: [text] } })).items);
  };
  $("#check-add").onclick = addItem;
  $("#check-new").onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); addItem(); } };
  if (id) {
    renderThumbs($("#task-photos"), t.photos);
    $("#task-photo").onclick = () => takePhoto({ task_id: id }, async () => renderThumbs($("#task-photos"), await api(`/photos?task_id=${id}`)));
    $("#add-note").onclick = async () => {
      const body = $("#note-body").value.trim();
      if (!body) return;
      await api(`/tasks/${id}/notes`, { method: "POST", body: { body } });
      openTask(id);
    };
    $("#add-subtask").onclick = () => { dlg.close(); openTask(null).then(() => { $("#task-form").parent_id.value = id; $("#task-form").area.value = t.area ?? ""; }); };
  }

  f.onsubmit = async (e) => {
    e.preventDefault();
    const body = { title: f.title.value.trim(), status: f.status.value, description: f.description.value };
    for (const k of TEXT_FIELDS) body[k] = f[k].value.trim() || null;
    for (const k of NUM_FIELDS) body[k] = f[k].value === "" ? null : Number(f[k].value);
    body.parent_id = f.parent_id.value ? Number(f.parent_id.value) : null;
    body.depends_on = [...f.depends_on.selectedOptions].map((o) => Number(o.value));
    if (!id && pending.length) body.checklist = pending;
    await api(id ? `/tasks/${id}` : "/tasks", { method: id ? "PATCH" : "POST", body });
    dlg.close(); toast("Saved"); refreshValues(); render();
  };
  $("#delete-task").onclick = async () => {
    if (!confirm(`Delete "${t.title}" and its subtasks and notes? Consider marking it cancelled instead.`)) return;
    await api(`/tasks/${id}`, { method: "DELETE" });
    dlg.close(); toast("Deleted"); render();
  };
  if (!dlg.open) dlg.showModal();
}

// ---------- material dialog ----------
async function openMaterial(m) {
  const dlg = $("#material-dialog"), f = $("#material-form");
  allTasks = await api("/tasks?include_closed=true");
  f.reset();
  m = m || { status: "needed" };
  f.name.value = m.name ?? "";
  f.status.innerHTML = opts(MATERIAL_STATUSES, m.status);
  f.task_id.innerHTML = `<option value="">(none)</option>` + allTasks.map((x) => `<option value="${x.id}" ${x.id === m.task_id ? "selected" : ""}>#${x.id} ${esc(x.title)}</option>`).join("");
  for (const k of ["quantity", "unit", "unit_cost", "total_cost", "vendor", "url", "notes"]) f[k].value = m[k] ?? "";
  $("#delete-material").hidden = !m.id;
  f.onsubmit = async (e) => {
    e.preventDefault();
    const num = (k) => (f[k].value === "" ? null : Number(f[k].value));
    const body = { name: f.name.value.trim(), status: f.status.value, task_id: f.task_id.value ? Number(f.task_id.value) : null,
      quantity: num("quantity"), unit: f.unit.value.trim() || null, unit_cost: num("unit_cost"), vendor: f.vendor.value.trim() || null,
      url: f.url.value.trim() || null, notes: f.notes.value };
    if (f.total_cost.value !== "") body.total_cost = Number(f.total_cost.value);
    await api(m.id ? `/materials/${m.id}` : "/materials", { method: m.id ? "PATCH" : "POST", body });
    dlg.close(); toast("Saved"); render();
  };
  $("#delete-material").onclick = async () => {
    if (!confirm(`Delete "${m.name}"?`)) return;
    await api(`/materials/${m.id}`, { method: "DELETE" });
    dlg.close(); render();
  };
  dlg.showModal();
}

// ---------- wiring ----------
const VIEWS = { overview: renderOverview, board: renderBoard, list: renderList, checkoff: renderCheckoff, photos: renderPhotos, materials: renderMaterials, activity: renderActivity };

async function render() {
  document.querySelectorAll("nav button").forEach((b) => b.classList.toggle("active", b.dataset.view === view));
  $("#filters").hidden = !["board", "list"].includes(view);
  await VIEWS[view]($("#main"));
}

document.querySelectorAll("nav button").forEach((b) => (b.onclick = () => { view = b.dataset.view; localStorage.setItem("view", view); render(); }));
document.querySelectorAll("[data-close]").forEach((b) => (b.onclick = () => b.closest("dialog").close()));
$("#new-task").onclick = () => openTask(null);
let debounce;
$("#f-q").oninput = () => { clearTimeout(debounce); debounce = setTimeout(render, 250); };
for (const id of ["#f-area", "#f-trade", "#f-ready", "#f-closed"]) $(id).onchange = render;
window.addEventListener("focus", () => { if (!document.querySelector("dialog[open]")) render(); });

(async () => {
  await refreshValues();
  render();
})();
