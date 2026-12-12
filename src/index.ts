import { Hono } from "hono";
import { z } from "zod";
import { BadRequest, NotFound, Store } from "./db";
import { handleMcp } from "./mcp";
import { Photos } from "./photos";
import { accessUser } from "./access";
import indexHtml from "../public/index.html";
// @ts-ignore: bundled as text by the wrangler "rules" setting
import appJs from "../public/app.js";
import appCss from "../public/app.css";

// The web app is three small files, bundled into the Worker.
const STATIC: Record<string, [string, string]> = {
  "/": [indexHtml, "text/html; charset=utf-8"],
  "/index.html": [indexHtml, "text/html; charset=utf-8"],
  "/app.js": [appJs, "text/javascript; charset=utf-8"],
  "/app.css": [appCss, "text/css; charset=utf-8"],
};
import { FixtureAdd, FixtureFilter, FixturePatch, FixtureStageSet, MaterialFields, MaterialPatch, NoteCreate, TaskCreate, TaskFilter, TaskPatch } from "./schemas";

// ACCESS_TEAM_DOMAIN / ACCESS_AUD: when set, a valid Cloudflare Access login also authorises the web API.
// TRUSTED_IPS (a secret, kept out of the repo): comma-separated addresses that skip sign-in,
// matching the Access bypass policy.
type Env = { DB: D1Database; PHOTOS: R2Bucket; AUTH_TOKEN: string; ACCESS_TEAM_DOMAIN?: string; ACCESS_AUD?: string; TRUSTED_IPS?: string };

/** The visitor's address if it is one of TRUSTED_IPS. CF-Connecting-IP is set by Cloudflare and can't be forged. */
function trustedIp(req: Request, list?: string) {
  const ip = req.headers.get("cf-connecting-ip")?.toLowerCase();
  if (!ip || !list) return null;
  return list.split(",").map((s) => s.trim().toLowerCase()).includes(ip) ? ip : null;
}
type Ctx = { Bindings: Env; Variables: { store: Store; photos: Photos; actor: string } };

const app = new Hono<Ctx>();

/** Constant-time string comparison. */
async function safeEqual(a: string, b: string) {
  const enc = new TextEncoder();
  const [ha, hb] = await Promise.all([crypto.subtle.digest("SHA-256", enc.encode(a)), crypto.subtle.digest("SHA-256", enc.encode(b))]);
  return crypto.subtle.timingSafeEqual(ha, hb);
}

async function authorised(env: Env, token: string | undefined) {
  if (!env.AUTH_TOKEN) throw new Error("AUTH_TOKEN secret is not set");
  return !!token && (await safeEqual(token, env.AUTH_TOKEN));
}

const bearer = (h: string | undefined) => h?.match(/^Bearer\s+(.+)$/i)?.[1];

// ---------- MCP: POST /mcp (Bearer header) or /mcp/<token> (for clients that can't send headers) ----------

app.all("/mcp/:token?", async (c) => {
  const token = c.req.param("token") ?? bearer(c.req.header("authorization"));
  if (!(await authorised(c.env, token))) {
    return c.json({ jsonrpc: "2.0", id: null, error: { code: -32001, message: "unauthorised" } }, 401);
  }
  return handleMcp(c.req.raw, new Store(c.env.DB), new Photos(c.env.DB, c.env.PHOTOS));
});

// ---------- REST API for the web UI ----------

const api = new Hono<Ctx>();

api.use("*", async (c, next) => {
  const email = await accessUser(c.req.raw, c.env.ACCESS_TEAM_DOMAIN, c.env.ACCESS_AUD);
  const home = email ? null : trustedIp(c.req.raw, c.env.TRUSTED_IPS);
  if (!email && !home && !(await authorised(c.env, bearer(c.req.header("authorization"))))) return c.json({ error: "unauthorised" }, 401);
  c.set("store", new Store(c.env.DB));
  c.set("photos", new Photos(c.env.DB, c.env.PHOTOS));
  c.set("actor", (email || c.req.header("x-actor") || (home ? "home" : "user")).slice(0, 50));
  await next();
});

api.onError((e, c) => {
  if (e instanceof NotFound) return c.json({ error: e.message }, 404);
  if (e instanceof BadRequest) return c.json({ error: e.message }, 400);
  if (e instanceof z.ZodError) return c.json({ error: z.prettifyError(e) }, 400);
  console.error(e);
  return c.json({ error: "internal error" }, 500);
});

const intParam = (v: string) => {
  const n = Number(v);
  if (!Number.isInteger(n)) throw new BadRequest(`bad id: ${v}`);
  return n;
};

api.get("/overview", async (c) => c.json(await c.var.store.summary()));
api.get("/values", async (c) => c.json(await c.var.store.distinctValues()));
api.get("/activity", async (c) => c.json(await c.var.store.recentActivity(Number(c.req.query("limit") ?? 100))));

api.get("/tasks", async (c) => {
  const q = c.req.query();
  const bool = (v?: string) => (v === undefined ? undefined : v === "true" || v === "1");
  const filter = TaskFilter.parse({
    status: q.status ? q.status.split(",") : undefined,
    area: q.area || undefined,
    trade: q.trade || undefined,
    parent_id: q.parent_id ? Number(q.parent_id) : undefined,
    top_level_only: bool(q.top_level_only),
    q: q.q || undefined,
    ready_only: bool(q.ready_only),
    include_closed: bool(q.include_closed),
  });
  return c.json(await c.var.store.listTasks(filter));
});
api.post("/tasks", async (c) => c.json(await c.var.store.createTask(TaskCreate.parse(await c.req.json()), c.var.actor), 201));
api.get("/tasks/:id", async (c) => c.json(await c.var.store.getTask(intParam(c.req.param("id")))));
api.patch("/tasks/:id", async (c) =>
  c.json(await c.var.store.updateTask(intParam(c.req.param("id")), TaskPatch.parse(await c.req.json()), c.var.actor)));
api.delete("/tasks/:id", async (c) => c.json(await c.var.store.deleteTask(intParam(c.req.param("id")), c.var.actor)));
api.post("/tasks/:id/notes", async (c) =>
  c.json(await c.var.store.addNote(intParam(c.req.param("id")), NoteCreate.parse(await c.req.json()).body, c.var.actor), 201));
const ChecklistAdd = z.object({ items: z.array(z.string().min(1).max(500)).min(1).max(100) });
const ChecklistPatch = z.object({ text: z.string().min(1).max(500).optional(), done: z.boolean().optional() });
api.post("/tasks/:id/checklist", async (c) =>
  c.json(await c.var.store.addChecklistItems(intParam(c.req.param("id")), ChecklistAdd.parse(await c.req.json()).items, c.var.actor), 201));
api.patch("/checklist/:id", async (c) =>
  c.json(await c.var.store.updateChecklistItem(intParam(c.req.param("id")), ChecklistPatch.parse(await c.req.json()), c.var.actor)));
api.delete("/checklist/:id", async (c) => c.json(await c.var.store.deleteChecklistItem(intParam(c.req.param("id")), c.var.actor)));
api.delete("/notes/:id", async (c) => c.json(await c.var.store.deleteNote(intParam(c.req.param("id")), c.var.actor)));

api.get("/fixtures", async (c) => c.json(await c.var.store.listFixtures(FixtureFilter.parse({
  area: c.req.query("area") || undefined, type: c.req.query("type") || undefined, not_done: c.req.query("not_done") || undefined,
}))));
api.get("/fixtures/summary", async (c) => c.json(await c.var.store.fixtureSummary()));
api.post("/fixtures", async (c) =>
  c.json(await c.var.store.addFixtures(z.array(FixtureAdd).min(1).max(50).parse(await c.req.json()), c.var.actor), 201));
api.post("/fixtures/stage", async (c) => c.json(await c.var.store.setFixtureStage(FixtureStageSet.parse(await c.req.json()), c.var.actor)));
api.patch("/fixtures/:id", async (c) =>
  c.json(await c.var.store.updateFixture(intParam(c.req.param("id")), FixturePatch.parse(await c.req.json()), c.var.actor)));
api.delete("/fixtures/:id", async (c) => c.json(await c.var.store.deleteFixture(intParam(c.req.param("id")), c.var.actor)));

const optInt = (v: unknown) => (v === undefined || v === null || v === "" ? undefined : intParam(String(v)));
api.get("/photos", async (c) => c.json(await c.var.photos.list({
  task_id: optInt(c.req.query("task_id")), fixture_id: optInt(c.req.query("fixture_id")), area: c.req.query("area") || undefined,
})));
api.post("/photos", async (c) => {
  const form = await c.req.formData();
  const file = form.get("file");
  if (!(file instanceof File)) throw new BadRequest("missing file");
  const str = (k: string) => { const v = form.get(k); return typeof v === "string" && v !== "" ? v : undefined; };
  return c.json(await c.var.photos.upload(file, {
    caption: str("caption"), area: str("area"), task_id: optInt(str("task_id")), fixture_id: optInt(str("fixture_id")),
    width: optInt(str("width")), height: optInt(str("height")),
  }, c.var.actor), 201);
});
api.get("/photos/:id/file", async (c) => {
  const { obj } = await c.var.photos.file(intParam(c.req.param("id")));
  return new Response(obj.body, { headers: {
    "content-type": obj.httpMetadata?.contentType ?? "application/octet-stream", "cache-control": "private, max-age=31536000, immutable" } });
});
const PhotoPatch = z.object({ caption: z.string().max(500).optional(), area: z.string().max(100).nullable().optional(),
  task_id: z.number().int().nullable().optional(), fixture_id: z.number().int().nullable().optional() });
api.patch("/photos/:id", async (c) =>
  c.json(await c.var.photos.update(intParam(c.req.param("id")), PhotoPatch.parse(await c.req.json()), c.var.actor)));
api.delete("/photos/:id", async (c) => c.json(await c.var.photos.remove(intParam(c.req.param("id")), c.var.actor)));

api.get("/materials", async (c) => {
  const status = c.req.query("status");
  return c.json(await c.var.store.listMaterials({ status: status ? status.split(",") : undefined }));
});
api.post("/materials", async (c) => c.json(await c.var.store.createMaterial(MaterialFields.parse(await c.req.json()), c.var.actor), 201));
api.patch("/materials/:id", async (c) =>
  c.json(await c.var.store.updateMaterial(intParam(c.req.param("id")), MaterialPatch.parse(await c.req.json()), c.var.actor)));
api.delete("/materials/:id", async (c) => c.json(await c.var.store.deleteMaterial(intParam(c.req.param("id")), c.var.actor)));

app.route("/api", api);

// Everything else is the web app.
app.get("*", (c) => {
  const file = STATIC[new URL(c.req.url).pathname];
  if (!file) return c.text("Not found", 404);
  return new Response(file[0], { headers: { "content-type": file[1], "cache-control": "no-cache" } });
});

export default app;
