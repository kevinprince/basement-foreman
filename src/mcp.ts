// Minimal MCP server over Streamable HTTP (stateless, JSON responses).
import { z } from "zod";
import { BadRequest, NotFound, Store } from "./db";
import { Photos, toBase64 } from "./photos";
import {
  FixtureAdd, FixtureFilter, FixturePatch, FixtureStageSet, MaterialFields, MaterialFilter, MaterialPatch, NoteCreate, SUGGESTED_TRADES, TaskCreate, TaskFilter, TaskPatch,
} from "./schemas";

const SUPPORTED_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

const id = z.number().int();
const actor = z.string().max(50).optional()
  .describe("Who is making the change, recorded in the history (default 'claude')");

type Tool = {
  name: string;
  description: string;
  input: z.ZodObject<z.ZodRawShape>;
  readOnly?: boolean;
  destructive?: boolean;
  run: (s: Store, a: any, p: Photos) => Promise<unknown>;
};

const who = (a: { actor?: string }) => a.actor || "claude";

const TOOLS: Tool[] = [
  {
    name: "get_overview",
    description:
      "Project dashboard for the basement renovation: task counts, % done, progress per area, budget (estimated vs actual), " +
      "materials spend, what's in progress, blocked, and the tasks that are ready to start now. Call this first.",
    input: z.object({}),
    readOnly: true,
    run: (s) => s.summary(),
  },
  {
    name: "list_tasks",
    description:
      "List tasks, in-progress and blocked first. Closed (done/cancelled) tasks are hidden unless " +
      "include_closed is true or status is given. Use ready_only to find what can be worked on now.",
    input: TaskFilter,
    readOnly: true,
    run: (s, a) => s.listTasks(a),
  },
  {
    name: "get_task",
    description: "Full detail for one task: checklist, dependencies, what it blocks, subtasks, notes, materials and change history.",
    input: z.object({ id }),
    readOnly: true,
    run: (s, a) => s.getTask(a.id),
  },
  {
    name: "create_task",
    description:
      "Create a task. Use area for the room/zone and trade for the phase " +
      `(${SUGGESTED_TRADES.join(", ")}). Use depends_on for ordering (e.g. drywall depends on the ` +
      "insulation inspection) and parent_id for subtasks. Check list_tasks first to avoid duplicates.",
    input: TaskCreate.extend({ actor }),
    run: (s, a) => s.createTask(a, who(a)),
  },
  {
    name: "create_tasks",
    description: "Create several tasks in one call (e.g. when breaking down a phase). Returns the created tasks in order.",
    input: z.object({ tasks: z.array(TaskCreate).min(1).max(50), actor }),
    run: async (s, a) => {
      const out = [];
      for (const t of a.tasks) out.push(await s.createTask(t, who(a)));
      return out;
    },
  },
  {
    name: "update_task",
    description:
      "Change any fields of a task: status, blocked_reason, area, trade, costs and so on. Only the fields you pass change. " +
      "Setting status to 'done' records completed_at. Passing depends_on replaces the whole dependency list.",
    input: TaskPatch.extend({ id, actor }),
    run: (s, { id, actor: _a, ...patch }) => s.updateTask(id, patch, _a || "claude"),
  },
  {
    name: "delete_task",
    description: "Permanently delete a task with its subtasks and notes. Prefer status 'cancelled' to keep the record.",
    input: z.object({ id, actor }),
    destructive: true,
    run: (s, a) => s.deleteTask(a.id, who(a)),
  },
  {
    name: "add_dependency",
    description: "Record that task_id cannot start until depends_on_id is done. Cycles are rejected.",
    input: z.object({ task_id: id, depends_on_id: id, actor }),
    run: (s, a) => s.addDependency(a.task_id, a.depends_on_id, who(a)),
  },
  {
    name: "remove_dependency",
    description: "Remove a dependency between two tasks.",
    input: z.object({ task_id: id, depends_on_id: id, actor }),
    run: (s, a) => s.removeDependency(a.task_id, a.depends_on_id, who(a)),
  },
  {
    name: "add_note",
    description: "Add a note to a task: a decision, measurement, quote, contractor call, inspection result, etc.",
    input: NoteCreate.extend({ task_id: id, author: actor }),
    run: (s, a) => s.addNote(a.task_id, a.body, a.author || "claude"),
  },
  {
    name: "add_checklist_items",
    description: "Append items to a task's checklist, e.g. the steps of a job or what an inspector will look for.",
    input: z.object({ task_id: id, items: z.array(z.string().min(1).max(500)).min(1).max(100), actor }),
    run: (s, a) => s.addChecklistItems(a.task_id, a.items, who(a)),
  },
  {
    name: "update_checklist_item",
    description: "Tick or untick a checklist item (done), or change its text. Item ids come from get_task.",
    input: z.object({ id, done: z.boolean().optional(), text: z.string().min(1).max(500).optional(), actor }),
    run: (s, a) => s.updateChecklistItem(a.id, { done: a.done, text: a.text }, who(a)),
  },
  {
    name: "delete_checklist_item",
    description: "Remove an item from a task's checklist.",
    input: z.object({ id, actor }),
    destructive: true,
    run: (s, a) => s.deleteChecklistItem(a.id, who(a)),
  },
  {
    name: "list_materials",
    description: "The materials / shopping list, optionally filtered by status (needed, ordered, have, installed, returned), task or vendor.",
    input: MaterialFilter,
    readOnly: true,
    run: (s, a) => s.listMaterials(a),
  },
  {
    name: "add_material",
    description: "Add an item to the materials list, optionally tied to a task. total_cost defaults to quantity × unit_cost.",
    input: MaterialFields.extend({ actor }),
    run: (s, a) => s.createMaterial(a, who(a)),
  },
  {
    name: "update_material",
    description: "Update a material, e.g. mark it ordered or have, or record the price paid.",
    input: MaterialPatch.extend({ id, actor }),
    run: (s, { id, actor: _a, ...patch }) => s.updateMaterial(id, patch, _a || "claude"),
  },
  {
    name: "delete_material",
    description: "Remove an item from the materials list.",
    input: z.object({ id, actor }),
    destructive: true,
    run: (s, a) => s.deleteMaterial(a.id, who(a)),
  },
  {
    name: "list_checkoff_items",
    description:
      "The room-by-room checkoff list of physical items (outlets, switches, lights, alarms, registers, fixtures), " +
      "each with three stages: rough_in (box set and wired), inspected, finished (device/cover installed and working). " +
      "Use not_done to see what's left at a stage.",
    input: FixtureFilter,
    readOnly: true,
    run: (s, a) => s.listFixtures(a),
  },
  {
    name: "checkoff_summary",
    description: "Counts per area and type of how many items are roughed in, inspected and finished.",
    input: z.object({}),
    readOnly: true,
    run: (s) => s.fixtureSummary(),
  },
  {
    name: "add_checkoff_items",
    description:
      "Add items to the checkoff list, e.g. {area:'Rec room', type:'outlet', count:6}. Use location to tell " +
      "identical items apart (e.g. 'by couch', 'bar counter').",
    input: z.object({ items: z.array(FixtureAdd).min(1).max(50), actor }),
    run: (s, a) => s.addFixtures(a.items, who(a)),
  },
  {
    name: "update_checkoff_item",
    description: "Tick or untick stages (rough_in, inspected, finished) or edit location, type, area or note for one item.",
    input: FixturePatch.extend({ id, actor }),
    run: (s, { id, actor: _a, ...patch }) => s.updateFixture(id, patch, _a || "claude"),
  },
  {
    name: "tick_checkoff_stage",
    description:
      "Tick (or untick with done:false) one stage for many items at once, by ids or by area and/or type. " +
      "E.g. 'all the rec room outlets are roughed in' → {stage:'rough_in', area:'Rec room', type:'outlet'}.",
    input: FixtureStageSet.extend({ actor }),
    run: (s, a) => s.setFixtureStage(a, who(a)),
  },
  {
    name: "delete_checkoff_item",
    description: "Remove an item from the checkoff list.",
    input: z.object({ id, actor }),
    destructive: true,
    run: (s, a) => s.deleteFixture(a.id, who(a)),
  },
  {
    name: "list_photos",
    description: "Photos taken on site, newest first, optionally for one task, checkoff item or area. Use view_photo to look at one.",
    input: z.object({ task_id: id.optional(), fixture_id: id.optional(), area: z.string().optional(), limit: z.number().int().min(1).max(500).optional() }),
    readOnly: true,
    run: (_s, a, p) => p.list(a),
  },
  {
    name: "view_photo",
    description: "Look at a photo (returns the image). Useful for checking work, reading labels, or answering questions about what's in the wall.",
    input: z.object({ id }),
    readOnly: true,
    run: async (_s, a, p) => {
      const { row, obj } = await p.file(a.id);
      if ((row.size as number) > 5 * 1024 * 1024) throw new BadRequest("photo is too large to view here");
      return { __image: { data: toBase64(await obj.arrayBuffer()), mimeType: row.content_type as string },
        meta: { id: row.id, caption: row.caption, area: row.area, task_id: row.task_id, fixture_id: row.fixture_id, taken: row.created_at } };
    },
  },
  {
    name: "update_photo",
    description: "Set a photo's caption, or link it to a task, a checkoff item or an area.",
    input: z.object({ id, caption: z.string().max(500).optional(), area: z.string().max(100).nullable().optional(),
      task_id: id.nullable().optional(), fixture_id: id.nullable().optional(), actor }),
    run: (_s, { id, actor: _a, ...patch }, p) => p.update(id, patch, _a || "claude"),
  },
  {
    name: "delete_photo",
    description: "Permanently delete a photo.",
    input: z.object({ id, actor }),
    destructive: true,
    run: (_s, a, p) => p.remove(a.id, who(a)),
  },
  {
    name: "recent_activity",
    description: "Recent changes across the project and who made them.",
    input: z.object({ limit: z.number().int().min(1).max(500).optional() }),
    readOnly: true,
    run: (s, a) => s.recentActivity(a.limit ?? 50),
  },
  {
    name: "list_values",
    description: "The areas, trades and checkoff item types already in use, so new tasks can reuse the same spelling.",
    input: z.object({}),
    readOnly: true,
    run: (s) => s.distinctValues(),
  },
];

const toolList = TOOLS.map((t) => {
  const { $schema: _, ...inputSchema } = z.toJSONSchema(t.input, { io: "input" }) as Record<string, unknown>;
  return {
    name: t.name,
    description: t.description,
    inputSchema,
    annotations: { readOnlyHint: !!t.readOnly, destructiveHint: !!t.destructive, idempotentHint: !!t.readOnly },
  };
});

type RpcRequest = { jsonrpc: "2.0"; id?: string | number | null; method: string; params?: any };

const ok = (id: RpcRequest["id"], result: unknown) => ({ jsonrpc: "2.0", id, result });
const err = (id: RpcRequest["id"], code: number, message: string) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });

async function handleOne(store: Store, photos: Photos, req: RpcRequest) {
  switch (req.method) {
    case "initialize": {
      const asked = req.params?.protocolVersion;
      return ok(req.id, {
        protocolVersion: SUPPORTED_VERSIONS.includes(asked) ? asked : SUPPORTED_VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "basement-reno", title: "Basement renovation tracker", version: "1.0.0" },
        instructions:
          "Task tracker for a basement renovation. Start with get_overview. Use list_values to reuse existing " +
          "area/trade names. Track outlets, switches, lights etc. room by room with the checkoff tools. Photos from site can be viewed with view_photo. Break jobs into steps with checklists (create_task accepts checklist). Record decisions and measurements with add_note. Pass actor with your name if you are not Claude.",
      });
    }
    case "ping":
      return ok(req.id, {});
    case "tools/list":
      return ok(req.id, { tools: toolList });
    case "tools/call": {
      const tool = TOOLS.find((t) => t.name === req.params?.name);
      if (!tool) return err(req.id, -32602, `unknown tool: ${req.params?.name}`);
      const parsed = tool.input.safeParse(req.params?.arguments ?? {});
      if (!parsed.success) {
        return ok(req.id, { isError: true, content: [{ type: "text", text: `Invalid arguments: ${z.prettifyError(parsed.error)}` }] });
      }
      try {
        const result: any = await tool.run(store, parsed.data, photos);
        if (result?.__image) {
          return ok(req.id, { content: [
            { type: "image", data: result.__image.data, mimeType: result.__image.mimeType },
            { type: "text", text: JSON.stringify(result.meta) },
          ] });
        }
        return ok(req.id, {
          content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
          ...(result && typeof result === "object" && !Array.isArray(result) ? { structuredContent: result } : {}),
        });
      } catch (e) {
        if (e instanceof NotFound || e instanceof BadRequest) {
          return ok(req.id, { isError: true, content: [{ type: "text", text: e.message }] });
        }
        throw e;
      }
    }
    default:
      return err(req.id, -32601, `method not found: ${req.method}`);
  }
}

export async function handleMcp(request: Request, store: Store, photos: Photos): Promise<Response> {
  if (request.method === "GET") return new Response("SSE stream not supported", { status: 405, headers: { Allow: "POST" } });
  if (request.method === "DELETE") return new Response(null, { status: 405 });
  if (request.method !== "POST") return new Response(null, { status: 405 });

  let body: RpcRequest | RpcRequest[];
  try {
    body = await request.json();
  } catch {
    return Response.json(err(null, -32700, "parse error"), { status: 400 });
  }
  const batch = Array.isArray(body) ? body : [body];
  const responses = [];
  for (const msg of batch) {
    if (msg?.id === undefined || msg.id === null) continue; // notification
    try {
      responses.push(await handleOne(store, photos, msg));
    } catch (e) {
      console.error(e);
      responses.push(err(msg.id, -32603, "internal error"));
    }
  }
  if (!responses.length) return new Response(null, { status: 202 });
  return Response.json(Array.isArray(body) ? responses : responses[0]);
}
