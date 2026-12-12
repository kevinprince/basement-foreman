import type { MaterialInput, TaskFilterInput, TaskInput } from "./schemas";
import { STAGES } from "./schemas";

type Stage = (typeof STAGES)[number];

export class NotFound extends Error {}
export class BadRequest extends Error {}

const now = () => new Date().toISOString();

const TASK_COLS = [
  "title", "description", "status", "area", "trade", "parent_id",
  "estimated_cost", "actual_cost", "blocked_reason",
] as const;

const MATERIAL_COLS = [
  "name", "task_id", "quantity", "unit", "status", "unit_cost", "total_cost", "vendor", "url", "notes",
] as const;

type Row = Record<string, unknown>;

export class Store {
  constructor(private db: D1Database) {}

  private async log(actor: string, action: string, entity: string, entityId: number | null, detail: unknown = {}) {
    await this.db
      .prepare("INSERT INTO activity (actor, action, entity, entity_id, detail) VALUES (?,?,?,?,?)")
      .bind(actor, action, entity, entityId, JSON.stringify(detail))
      .run();
  }

  // ---------- tasks ----------

  async listTasks(f: TaskFilterInput = {}) {
    const where: string[] = [];
    const args: unknown[] = [];
    if (f.status?.length) {
      where.push(`t.status IN (${f.status.map(() => "?").join(",")})`);
      args.push(...f.status);
    } else if (!f.include_closed) {
      where.push("t.status NOT IN ('done','cancelled')");
    }
    if (f.area) { where.push("t.area = ? COLLATE NOCASE"); args.push(f.area); }
    if (f.trade) { where.push("t.trade = ? COLLATE NOCASE"); args.push(f.trade); }
    if (f.parent_id !== undefined) { where.push("t.parent_id = ?"); args.push(f.parent_id); }
    if (f.top_level_only) where.push("t.parent_id IS NULL");
    if (f.q) {
      where.push("(t.title LIKE ? OR t.description LIKE ?)");
      const like = `%${f.q}%`;
      args.push(like, like);
    }
    if (f.ready_only) {
      where.push(`t.status = 'todo' AND NOT EXISTS (
        SELECT 1 FROM task_dependencies d JOIN tasks p ON p.id = d.depends_on_id
        WHERE d.task_id = t.id AND p.status NOT IN ('done','cancelled'))`);
    }
    const sql = `
      SELECT t.*,
        (SELECT json_group_array(depends_on_id) FROM task_dependencies WHERE task_id = t.id) AS depends_on,
        (SELECT COUNT(*) FROM task_dependencies d JOIN tasks p ON p.id = d.depends_on_id
           WHERE d.task_id = t.id AND p.status NOT IN ('done','cancelled')) AS open_dependencies,
        (SELECT COUNT(*) FROM tasks s WHERE s.parent_id = t.id) AS subtask_count,
        (SELECT COUNT(*) FROM notes n WHERE n.task_id = t.id) AS note_count,
        (SELECT COUNT(*) FROM photos ph WHERE ph.task_id = t.id) AS photo_count,
        (SELECT COUNT(*) FROM checklist_items c WHERE c.task_id = t.id) AS checklist_total,
        (SELECT COUNT(*) FROM checklist_items c WHERE c.task_id = t.id AND c.done = 1) AS checklist_done
      FROM tasks t
      ${where.length ? "WHERE " + where.join(" AND ") : ""}
      ORDER BY
        CASE t.status WHEN 'in_progress' THEN 0 WHEN 'blocked' THEN 1 WHEN 'todo' THEN 2 WHEN 'done' THEN 3 ELSE 4 END,
        t.id`;
    const { results } = await this.db.prepare(sql).bind(...args).all<Row>();
    return results.map((r) => ({ ...r, depends_on: JSON.parse(r.depends_on as string) as number[] }));
  }

  async getTask(id: number) {
    const t = await this.db.prepare("SELECT * FROM tasks WHERE id = ?").bind(id).first<Row>();
    if (!t) throw new NotFound(`task ${id} not found`);
    const brief = "SELECT t.id, t.title, t.status FROM tasks t";
    const [deps, dependents, subtasks, checklist, notes, materials, photos, activity] = await this.db.batch<Row>([
      this.db.prepare(`${brief} JOIN task_dependencies d ON d.depends_on_id = t.id WHERE d.task_id = ?`).bind(id),
      this.db.prepare(`${brief} JOIN task_dependencies d ON d.task_id = t.id WHERE d.depends_on_id = ?`).bind(id),
      this.db.prepare(`${brief} WHERE t.parent_id = ? ORDER BY t.id`).bind(id),
      this.db.prepare("SELECT id, text, done, done_at FROM checklist_items WHERE task_id = ? ORDER BY position, id").bind(id),
      this.db.prepare("SELECT * FROM notes WHERE task_id = ? ORDER BY id").bind(id),
      this.db.prepare("SELECT * FROM materials WHERE task_id = ? ORDER BY id").bind(id),
      this.db.prepare("SELECT id, caption, created_at FROM photos WHERE task_id = ? ORDER BY id").bind(id),
      this.db.prepare("SELECT actor, action, detail, created_at FROM activity WHERE entity = 'task' AND entity_id = ? ORDER BY id DESC LIMIT 25").bind(id),
    ]);
    return {
      ...t,
      depends_on: deps.results,
      blocks: dependents.results,
      subtasks: subtasks.results,
      checklist: checklist.results.map((c) => ({ ...c, done: !!c.done })),
      notes: notes.results,
      materials: materials.results,
      photos: photos.results.map((p) => ({ ...p, url: `/api/photos/${p.id}/file` })),
      history: activity.results.map((a) => ({ ...a, detail: JSON.parse(a.detail as string) })),
    };
  }

  private async assertTask(id: number) {
    const r = await this.db.prepare("SELECT id FROM tasks WHERE id = ?").bind(id).first();
    if (!r) throw new NotFound(`task ${id} not found`);
  }

  /** Would making `taskId` depend on `dependsOnId` create a cycle? */
  private async createsCycle(taskId: number, dependsOnId: number) {
    const r = await this.db
      .prepare(`WITH RECURSIVE up(id) AS (
          SELECT ? UNION SELECT d.depends_on_id FROM task_dependencies d JOIN up ON d.task_id = up.id)
        SELECT 1 FROM up WHERE id = ? LIMIT 1`)
      .bind(dependsOnId, taskId)
      .first();
    return !!r;
  }

  private async setDependencies(taskId: number, ids: number[]) {
    const unique = [...new Set(ids)];
    for (const d of unique) {
      if (d === taskId) throw new BadRequest("a task cannot depend on itself");
      await this.assertTask(d);
    }
    await this.db.prepare("DELETE FROM task_dependencies WHERE task_id = ?").bind(taskId).run();
    for (const d of unique) {
      if (await this.createsCycle(taskId, d)) throw new BadRequest(`depending on task ${d} would create a cycle`);
      await this.db.prepare("INSERT INTO task_dependencies (task_id, depends_on_id) VALUES (?,?)").bind(taskId, d).run();
    }
  }

  async addDependency(taskId: number, dependsOnId: number, actor: string) {
    if (taskId === dependsOnId) throw new BadRequest("a task cannot depend on itself");
    await this.assertTask(taskId);
    await this.assertTask(dependsOnId);
    if (await this.createsCycle(taskId, dependsOnId)) throw new BadRequest("that dependency would create a cycle");
    await this.db.prepare("INSERT OR IGNORE INTO task_dependencies (task_id, depends_on_id) VALUES (?,?)").bind(taskId, dependsOnId).run();
    await this.log(actor, "add_dependency", "task", taskId, { depends_on_id: dependsOnId });
    return this.getTask(taskId);
  }

  async removeDependency(taskId: number, dependsOnId: number, actor: string) {
    await this.db.prepare("DELETE FROM task_dependencies WHERE task_id = ? AND depends_on_id = ?").bind(taskId, dependsOnId).run();
    await this.log(actor, "remove_dependency", "task", taskId, { depends_on_id: dependsOnId });
    return this.getTask(taskId);
  }

  private taskValues(input: TaskInput) {
    const out: Record<string, unknown> = {};
    for (const c of TASK_COLS) {
      if (!(c in input) || (input as Row)[c] === undefined) continue;
      out[c] = (input as Row)[c];
    }
    return out;
  }

  async createTask(input: TaskInput & { title: string }, actor: string) {
    if (input.parent_id != null) await this.assertTask(input.parent_id);
    const vals = this.taskValues(input);
    if (vals.status === "done") vals.completed_at = now();
    const cols = Object.keys(vals);
    const row = await this.db
      .prepare(`INSERT INTO tasks (${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")}) RETURNING id`)
      .bind(...Object.values(vals))
      .first<{ id: number }>();
    const id = row!.id;
    if (input.depends_on?.length || input.checklist?.length) {
      try {
        if (input.depends_on?.length) await this.setDependencies(id, input.depends_on);
        if (input.checklist?.length) await this.insertChecklist(id, input.checklist);
      } catch (e) {
        await this.db.prepare("DELETE FROM tasks WHERE id = ?").bind(id).run();
        throw e;
      }
    }
    await this.log(actor, "create", "task", id, { title: input.title });
    return this.getTask(id);
  }

  async updateTask(id: number, patch: TaskInput, actor: string) {
    const before = await this.db.prepare("SELECT * FROM tasks WHERE id = ?").bind(id).first<Row>();
    if (!before) throw new NotFound(`task ${id} not found`);
    if (patch.parent_id != null) {
      if (patch.parent_id === id) throw new BadRequest("a task cannot be its own parent");
      await this.assertTask(patch.parent_id);
    }
    const vals = this.taskValues(patch);
    if (vals.status && vals.status !== before.status) {
      vals.completed_at = vals.status === "done" ? now() : null;
      if (vals.status !== "blocked" && !("blocked_reason" in vals)) vals.blocked_reason = null;
    }
    const changes: Record<string, { from: unknown; to: unknown }> = {};
    for (const [k, v] of Object.entries(vals)) {
      if (k !== "completed_at" && before[k] !== v) changes[k] = { from: before[k], to: v };
    }
    if (Object.keys(vals).length) {
      vals.updated_at = now();
      const sets = Object.keys(vals).map((k) => `${k} = ?`).join(", ");
      await this.db.prepare(`UPDATE tasks SET ${sets} WHERE id = ?`).bind(...Object.values(vals), id).run();
    }
    if (patch.depends_on) {
      await this.setDependencies(id, patch.depends_on);
      changes.depends_on = { from: null, to: patch.depends_on };
    }
    if (patch.checklist?.length) {
      await this.insertChecklist(id, patch.checklist);
      changes.checklist = { from: null, to: patch.checklist };
    }
    if (Object.keys(changes).length) await this.log(actor, "update", "task", id, changes);
    return this.getTask(id);
  }

  async deleteTask(id: number, actor: string) {
    const t = await this.db.prepare("SELECT title FROM tasks WHERE id = ?").bind(id).first<{ title: string }>();
    if (!t) throw new NotFound(`task ${id} not found`);
    await this.db.prepare("DELETE FROM tasks WHERE id = ?").bind(id).run();
    await this.log(actor, "delete", "task", id, { title: t.title });
    return { deleted: id };
  }

  async addNote(taskId: number, body: string, author: string) {
    await this.assertTask(taskId);
    const note = await this.db
      .prepare("INSERT INTO notes (task_id, author, body) VALUES (?,?,?) RETURNING *")
      .bind(taskId, author, body)
      .first<Row>();
    await this.db.prepare("UPDATE tasks SET updated_at = ? WHERE id = ?").bind(now(), taskId).run();
    await this.log(author, "note", "task", taskId, { note_id: note!.id });
    return note;
  }

  async deleteNote(noteId: number, actor: string) {
    const n = await this.db.prepare("DELETE FROM notes WHERE id = ? RETURNING task_id").bind(noteId).first<{ task_id: number }>();
    if (!n) throw new NotFound(`note ${noteId} not found`);
    await this.log(actor, "delete_note", "task", n.task_id, { note_id: noteId });
    return { deleted: noteId };
  }

  // ---------- checklists ----------

  private async insertChecklist(taskId: number, items: string[]) {
    const max = await this.db.prepare("SELECT COALESCE(MAX(position), 0) AS p FROM checklist_items WHERE task_id = ?")
      .bind(taskId).first<{ p: number }>();
    const stmt = this.db.prepare("INSERT INTO checklist_items (task_id, text, position) VALUES (?,?,?)");
    await this.db.batch(items.map((text, i) => stmt.bind(taskId, text.trim(), max!.p + i + 1)));
  }

  async addChecklistItems(taskId: number, items: string[], actor: string) {
    await this.assertTask(taskId);
    await this.insertChecklist(taskId, items);
    await this.log(actor, "add_checklist", "task", taskId, { items });
    return this.getChecklist(taskId);
  }

  async getChecklist(taskId: number) {
    const { results } = await this.db
      .prepare("SELECT id, text, done, done_at FROM checklist_items WHERE task_id = ? ORDER BY position, id")
      .bind(taskId).all<Row>();
    return { task_id: taskId, items: results.map((c) => ({ ...c, done: !!c.done })) };
  }

  async updateChecklistItem(id: number, patch: { text?: string; done?: boolean }, actor: string) {
    const before = await this.db.prepare("SELECT * FROM checklist_items WHERE id = ?").bind(id).first<Row>();
    if (!before) throw new NotFound(`checklist item ${id} not found`);
    const vals: Record<string, unknown> = {};
    if (patch.text !== undefined) vals.text = patch.text.trim();
    if (patch.done !== undefined && !!before.done !== patch.done) {
      vals.done = patch.done ? 1 : 0;
      vals.done_at = patch.done ? now() : null;
    }
    if (Object.keys(vals).length) {
      const sets = Object.keys(vals).map((k) => `${k} = ?`).join(", ");
      await this.db.prepare(`UPDATE checklist_items SET ${sets} WHERE id = ?`).bind(...Object.values(vals), id).run();
      await this.db.prepare("UPDATE tasks SET updated_at = ? WHERE id = ?").bind(now(), before.task_id).run();
      const action = "done" in vals ? (vals.done ? "check" : "uncheck") : "edit_checklist";
      await this.log(actor, action, "task", before.task_id as number, { item: vals.text ?? before.text });
    }
    return this.getChecklist(before.task_id as number);
  }

  async deleteChecklistItem(id: number, actor: string) {
    const c = await this.db.prepare("DELETE FROM checklist_items WHERE id = ? RETURNING task_id, text")
      .bind(id).first<{ task_id: number; text: string }>();
    if (!c) throw new NotFound(`checklist item ${id} not found`);
    await this.log(actor, "delete_checklist", "task", c.task_id, { item: c.text });
    return this.getChecklist(c.task_id);
  }

  // ---------- materials ----------

  async listMaterials(f: { status?: string[]; task_id?: number; vendor?: string } = {}) {
    const where: string[] = [];
    const args: unknown[] = [];
    if (f.status?.length) { where.push(`m.status IN (${f.status.map(() => "?").join(",")})`); args.push(...f.status); }
    if (f.task_id !== undefined) { where.push("m.task_id = ?"); args.push(f.task_id); }
    if (f.vendor) { where.push("m.vendor = ? COLLATE NOCASE"); args.push(f.vendor); }
    const { results } = await this.db
      .prepare(`SELECT m.*, t.title AS task_title FROM materials m LEFT JOIN tasks t ON t.id = m.task_id
        ${where.length ? "WHERE " + where.join(" AND ") : ""}
        ORDER BY CASE m.status WHEN 'needed' THEN 0 WHEN 'ordered' THEN 1 WHEN 'have' THEN 2 ELSE 3 END, m.vendor, m.name`)
      .bind(...args)
      .all();
    return results;
  }

  private materialValues(input: MaterialInput, existing?: Row) {
    const out: Record<string, unknown> = {};
    for (const c of MATERIAL_COLS) if ((input as Row)[c] !== undefined) out[c] = (input as Row)[c];
    const merged = { ...existing, ...out };
    if (input.total_cost === undefined && (input.quantity !== undefined || input.unit_cost !== undefined)
        && merged.quantity != null && merged.unit_cost != null) {
      out.total_cost = Math.round((merged.quantity as number) * (merged.unit_cost as number) * 100) / 100;
    }
    return out;
  }

  async createMaterial(input: MaterialInput & { name: string }, actor: string) {
    if (input.task_id != null) await this.assertTask(input.task_id);
    const vals = this.materialValues(input);
    const cols = Object.keys(vals);
    const m = await this.db
      .prepare(`INSERT INTO materials (${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")}) RETURNING *`)
      .bind(...Object.values(vals))
      .first<Row>();
    await this.log(actor, "create", "material", m!.id as number, { name: input.name });
    return m;
  }

  async updateMaterial(id: number, patch: MaterialInput, actor: string) {
    const before = await this.db.prepare("SELECT * FROM materials WHERE id = ?").bind(id).first<Row>();
    if (!before) throw new NotFound(`material ${id} not found`);
    if (patch.task_id != null) await this.assertTask(patch.task_id);
    const vals = this.materialValues(patch, before);
    if (!Object.keys(vals).length) return before;
    vals.updated_at = now();
    const sets = Object.keys(vals).map((k) => `${k} = ?`).join(", ");
    const m = await this.db.prepare(`UPDATE materials SET ${sets} WHERE id = ? RETURNING *`).bind(...Object.values(vals), id).first();
    await this.log(actor, "update", "material", id, patch);
    return m;
  }

  async deleteMaterial(id: number, actor: string) {
    const m = await this.db.prepare("DELETE FROM materials WHERE id = ? RETURNING name").bind(id).first<{ name: string }>();
    if (!m) throw new NotFound(`material ${id} not found`);
    await this.log(actor, "delete", "material", id, { name: m.name });
    return { deleted: id };
  }

  // ---------- fixtures (checkoff list) ----------

  private fixtureRow = (r: Row) => ({ ...r, rough_in: !!r.rough_in, inspected: !!r.inspected, finished: !!r.finished });

  async listFixtures(f: { area?: string; type?: string; not_done?: Stage } = {}) {
    const where: string[] = [];
    const args: unknown[] = [];
    if (f.area) { where.push("area = ? COLLATE NOCASE"); args.push(f.area); }
    if (f.type) { where.push("type = ? COLLATE NOCASE"); args.push(f.type); }
    if (f.not_done && STAGES.includes(f.not_done)) where.push(`${f.not_done} = 0`);
    const { results } = await this.db
      .prepare(`SELECT f.*, (SELECT COUNT(*) FROM photos p WHERE p.fixture_id = f.id) AS photo_count FROM fixtures f ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY area, type, id`)
      .bind(...args).all<Row>();
    return results.map(this.fixtureRow);
  }

  async addFixtures(items: { area: string; type: string; count?: number; location?: string; note?: string }[], actor: string) {
    const stmt = this.db.prepare("INSERT INTO fixtures (area, type, location, note) VALUES (?,?,?,?) RETURNING *");
    const rows: Row[] = [];
    for (const it of items) {
      const n = it.count ?? 1;
      const res = await this.db.batch<Row>(Array.from({ length: n }, () =>
        stmt.bind(it.area.trim(), it.type.trim(), (it.location ?? "").trim(), it.note ?? "")));
      rows.push(...res.flatMap((r) => r.results));
      await this.log(actor, "create", "fixture", null, { area: it.area, type: it.type, count: n });
    }
    return rows.map(this.fixtureRow);
  }

  async updateFixture(id: number, patch: Record<string, unknown>, actor: string) {
    const before = await this.db.prepare("SELECT * FROM fixtures WHERE id = ?").bind(id).first<Row>();
    if (!before) throw new NotFound(`item ${id} not found`);
    const vals: Record<string, unknown> = {};
    for (const k of ["area", "type", "location", "note"]) if (typeof patch[k] === "string") vals[k] = (patch[k] as string).trim();
    for (const k of STAGES) if (typeof patch[k] === "boolean") vals[k] = patch[k] ? 1 : 0;
    if (!Object.keys(vals).length) return this.fixtureRow(before);
    vals.updated_at = now();
    const sets = Object.keys(vals).map((k) => `${k} = ?`).join(", ");
    const row = await this.db.prepare(`UPDATE fixtures SET ${sets} WHERE id = ? RETURNING *`).bind(...Object.values(vals), id).first<Row>();
    const { updated_at: _, ...changed } = vals;
    await this.log(actor, "update", "fixture", id, { item: `${before.area} ${before.type} ${before.location}`.trim(), ...changed });
    return this.fixtureRow(row!);
  }

  /** Tick (or untick) one stage for many items at once. */
  async setFixtureStage(s: { stage: Stage; done?: boolean; ids?: number[]; area?: string; type?: string }, actor: string) {
    if (!STAGES.includes(s.stage)) throw new BadRequest(`unknown stage ${s.stage}`);
    const where: string[] = [];
    const args: unknown[] = [];
    if (s.ids?.length) { where.push(`id IN (${s.ids.map(() => "?").join(",")})`); args.push(...s.ids); }
    if (s.area) { where.push("area = ? COLLATE NOCASE"); args.push(s.area); }
    if (s.type) { where.push("type = ? COLLATE NOCASE"); args.push(s.type); }
    if (!where.length) throw new BadRequest("give ids, area or type");
    const done = s.done ?? true;
    const r = await this.db
      .prepare(`UPDATE fixtures SET ${s.stage} = ?, updated_at = ? WHERE ${where.join(" AND ")}`)
      .bind(done ? 1 : 0, now(), ...args).run();
    await this.log(actor, done ? "check" : "uncheck", "fixture", null, { stage: s.stage, area: s.area, type: s.type, ids: s.ids, changed: r.meta.changes });
    return { updated: r.meta.changes };
  }

  async deleteFixture(id: number, actor: string) {
    const f = await this.db.prepare("DELETE FROM fixtures WHERE id = ? RETURNING area, type, location").bind(id).first<Row>();
    if (!f) throw new NotFound(`item ${id} not found`);
    await this.log(actor, "delete", "fixture", id, f);
    return { deleted: id };
  }

  async fixtureSummary() {
    const { results } = await this.db.prepare(`SELECT area, type, COUNT(*) AS total,
        SUM(rough_in) AS rough_in, SUM(inspected) AS inspected, SUM(finished) AS finished
      FROM fixtures GROUP BY area, type ORDER BY area, type`).all<Row>();
    const totals = { total: 0, rough_in: 0, inspected: 0, finished: 0 };
    for (const r of results) for (const k of Object.keys(totals) as (keyof typeof totals)[]) totals[k] += r[k] as number;
    return { totals, by_area_and_type: results };
  }

  // ---------- overview ----------

  async summary() {
    const [byStatus, byArea, budget, materials, blocked, inProgress, ready] = await this.db.batch<Row>([
      this.db.prepare("SELECT status, COUNT(*) AS n FROM tasks GROUP BY status"),
      this.db.prepare(`SELECT COALESCE(area,'(none)') AS area, COUNT(*) AS total,
          SUM(status IN ('done','cancelled')) AS closed FROM tasks WHERE parent_id IS NULL GROUP BY 1 ORDER BY 1`),
      this.db.prepare(`SELECT ROUND(SUM(COALESCE(estimated_cost,0)),2) AS estimated, ROUND(SUM(COALESCE(actual_cost,0)),2) AS actual,
          ROUND(SUM(CASE WHEN status NOT IN ('done','cancelled') THEN COALESCE(estimated_cost,0) END),2) AS remaining_estimated
        FROM tasks WHERE status <> 'cancelled'`),
      this.db.prepare(`SELECT status, COUNT(*) AS n, ROUND(SUM(COALESCE(total_cost,0)),2) AS cost FROM materials GROUP BY status`),
      this.db.prepare("SELECT id, title, blocked_reason FROM tasks WHERE status = 'blocked'"),
      this.db.prepare("SELECT id, title, area FROM tasks WHERE status = 'in_progress'"),
      this.db.prepare(`SELECT t.id, t.title, t.area, t.trade FROM tasks t WHERE t.status = 'todo' AND NOT EXISTS (
          SELECT 1 FROM task_dependencies d JOIN tasks p ON p.id = d.depends_on_id
          WHERE d.task_id = t.id AND p.status NOT IN ('done','cancelled'))
        ORDER BY t.id LIMIT 15`),
    ]);
    const counts = Object.fromEntries(byStatus.results.map((r) => [r.status, r.n]));
    const total = byStatus.results.reduce((a, r) => a + (r.n as number), 0);
    const done = (counts.done as number) ?? 0;
    const cancelled = (counts.cancelled as number) ?? 0;
    const materialCost = materials.results
      .filter((r) => r.status !== "returned")
      .reduce((a, r) => a + (r.cost as number), 0);
    return {
      tasks: { total, by_status: counts, percent_done: total - cancelled ? Math.round((done / (total - cancelled)) * 100) : 0 },
      areas: byArea.results,
      budget: { ...budget.results[0], materials_total: Math.round(materialCost * 100) / 100 },
      materials: materials.results,
      in_progress: inProgress.results,
      blocked: blocked.results,
      ready_to_start: ready.results,
      checkoff: (await this.fixtureSummary()).totals,
    };
  }

  async recentActivity(limit = 50) {
    const { results } = await this.db
      .prepare(`SELECT a.*, t.title AS task_title FROM activity a
        LEFT JOIN tasks t ON a.entity = 'task' AND t.id = a.entity_id ORDER BY a.id DESC LIMIT ?`)
      .bind(Math.min(Math.max(limit, 1), 500))
      .all<Row>();
    return results.map((r) => ({ ...r, detail: JSON.parse(r.detail as string) }));
  }

  async distinctValues() {
    const [areas, trades, types] = await this.db.batch<{ v: string }>([
      this.db.prepare(`SELECT area AS v FROM tasks WHERE area IS NOT NULL
        UNION SELECT area FROM fixtures ORDER BY 1`),
      this.db.prepare("SELECT DISTINCT trade AS v FROM tasks WHERE trade IS NOT NULL ORDER BY 1"),
      this.db.prepare("SELECT DISTINCT type AS v FROM fixtures ORDER BY 1"),
    ]);
    return {
      areas: areas.results.map((r) => r.v),
      trades: trades.results.map((r) => r.v),
      fixture_types: types.results.map((r) => r.v),
    };
  }
}
