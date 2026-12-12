import { z } from "zod";

export const STATUSES = ["todo", "in_progress", "blocked", "done", "cancelled"] as const;
export const MATERIAL_STATUSES = ["needed", "ordered", "have", "installed", "returned"] as const;
export const SUGGESTED_TRADES = [
  "planning", "permit", "demo", "waterproofing", "framing", "plumbing", "electrical", "hvac",
  "insulation", "inspection", "drywall", "paint", "flooring", "tile", "trim", "doors",
  "cabinetry", "fixtures", "cleanup", "other",
];

const nullable = <T extends z.ZodTypeAny>(s: T) => s.nullable().optional();

export const TaskFields = z.object({
  title: z.string().min(1).max(200),
  description: z.string().max(10000).optional(),
  status: z.enum(STATUSES).optional(),
  area: nullable(z.string().max(100)).describe("Room or zone, e.g. 'Bathroom', 'Rec room', 'Utility'"),
  trade: nullable(z.string().max(100)).describe(`Phase or trade. Suggested: ${SUGGESTED_TRADES.join(", ")}`),
  parent_id: nullable(z.number().int()).describe("Make this a subtask of another task"),
  estimated_cost: nullable(z.number().nonnegative()),
  actual_cost: nullable(z.number().nonnegative()),
  blocked_reason: nullable(z.string().max(1000)).describe("What is holding this task up; set it with status 'blocked'"),
  checklist: z.array(z.string().min(1).max(500)).max(100).optional()
    .describe("Checklist items to add to the task (appended to any existing ones)"),
  depends_on: z.array(z.number().int()).optional()
    .describe("IDs of tasks that must be done before this one can start (replaces the existing list)"),
});
export const TaskCreate = TaskFields;
export const TaskPatch = TaskFields.partial();
export type TaskInput = z.infer<typeof TaskPatch>;

export const TaskFilter = z.object({
  status: z.array(z.enum(STATUSES)).optional().describe("Only these statuses"),
  area: z.string().optional(),
  trade: z.string().optional(),
  parent_id: z.number().int().optional().describe("Only subtasks of this task"),
  top_level_only: z.boolean().optional().describe("Exclude subtasks"),
  q: z.string().optional().describe("Text search in title and description"),
  ready_only: z.boolean().optional()
    .describe("Only 'todo' tasks whose dependencies are all done or cancelled"),
  include_closed: z.boolean().optional().describe("Include done and cancelled tasks (default false)"),
});
export type TaskFilterInput = z.infer<typeof TaskFilter>;

export const MaterialFields = z.object({
  name: z.string().min(1).max(200),
  task_id: nullable(z.number().int()),
  quantity: nullable(z.number().nonnegative()),
  unit: nullable(z.string().max(30)),
  status: z.enum(MATERIAL_STATUSES).optional(),
  unit_cost: nullable(z.number().nonnegative()),
  total_cost: nullable(z.number().nonnegative()).describe("Defaults to quantity × unit_cost when omitted"),
  vendor: nullable(z.string().max(100)),
  url: nullable(z.string().max(1000)),
  notes: z.string().max(5000).optional(),
});
export const MaterialPatch = MaterialFields.partial();
export type MaterialInput = z.infer<typeof MaterialPatch>;

export const MaterialFilter = z.object({
  status: z.array(z.enum(MATERIAL_STATUSES)).optional(),
  task_id: z.number().int().optional(),
  vendor: z.string().optional(),
});

export const STAGES = ["rough_in", "inspected", "finished"] as const;
export const SUGGESTED_FIXTURE_TYPES = [
  "outlet", "GFCI outlet", "switch", "dimmer", "light", "pot light", "smoke/CO alarm", "exhaust fan",
  "data/TV", "heat register", "cold air return", "sink", "toilet", "shower", "other",
];

export const FixtureAdd = z.object({
  area: z.string().min(1).max(100).describe("Room, e.g. 'Rec room'"),
  type: z.string().min(1).max(50).describe(`What it is. Suggested: ${SUGGESTED_FIXTURE_TYPES.join(", ")}`),
  count: z.number().int().min(1).max(50).optional().describe("Add this many identical items (default 1)"),
  location: z.string().max(200).optional().describe("Where it is, e.g. 'north wall by couch'"),
  note: z.string().max(1000).optional(),
});
export const FixturePatch = z.object({
  area: z.string().min(1).max(100).optional(),
  type: z.string().min(1).max(50).optional(),
  location: z.string().max(200).optional(),
  note: z.string().max(1000).optional(),
  rough_in: z.boolean().optional().describe("Box set and wired"),
  inspected: z.boolean().optional().describe("Passed inspection"),
  finished: z.boolean().optional().describe("Device, fixture or cover plate installed and working"),
});
export const FixtureFilter = z.object({
  area: z.string().optional(),
  type: z.string().optional(),
  not_done: z.enum(STAGES).optional().describe("Only items that haven't reached this stage"),
});
export const FixtureStageSet = z.object({
  stage: z.enum(STAGES),
  done: z.boolean().optional().describe("Default true"),
  ids: z.array(z.number().int()).optional(),
  area: z.string().optional(),
  type: z.string().optional(),
});

export const NoteCreate = z.object({
  body: z.string().min(1).max(10000),
});
