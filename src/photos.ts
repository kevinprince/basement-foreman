import { BadRequest, NotFound } from "./db";

export const MAX_PHOTO_BYTES = 10 * 1024 * 1024;
const TYPES: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/heic": "heic" };

type Row = Record<string, unknown>;
export type PhotoLinks = { caption?: string; area?: string | null; task_id?: number | null; fixture_id?: number | null };

export class Photos {
  constructor(private db: D1Database, private bucket: R2Bucket) {}

  private async log(actor: string, action: string, id: number, detail: unknown) {
    await this.db.prepare("INSERT INTO activity (actor, action, entity, entity_id, detail) VALUES (?,?,?,?,?)")
      .bind(actor, action, "photo", id, JSON.stringify(detail)).run();
  }

  private async checkLinks(l: PhotoLinks) {
    if (l.task_id != null && !(await this.db.prepare("SELECT 1 FROM tasks WHERE id = ?").bind(l.task_id).first()))
      throw new NotFound(`task ${l.task_id} not found`);
    if (l.fixture_id != null && !(await this.db.prepare("SELECT 1 FROM fixtures WHERE id = ?").bind(l.fixture_id).first()))
      throw new NotFound(`item ${l.fixture_id} not found`);
  }

  async upload(file: File, meta: PhotoLinks & { width?: number; height?: number }, actor: string) {
    const ext = TYPES[file.type];
    if (!ext) throw new BadRequest(`unsupported image type: ${file.type || "unknown"}`);
    if (file.size > MAX_PHOTO_BYTES) throw new BadRequest("photo is larger than 10 MB");
    await this.checkLinks(meta);
    // Fill in the area from the task or item when it isn't given.
    let area = meta.area ?? null;
    if (!area && meta.fixture_id != null) area = (await this.db.prepare("SELECT area FROM fixtures WHERE id = ?").bind(meta.fixture_id).first<{ area: string }>())?.area ?? null;
    if (!area && meta.task_id != null) area = (await this.db.prepare("SELECT area FROM tasks WHERE id = ?").bind(meta.task_id).first<{ area: string }>())?.area ?? null;
    const key = `photos/${crypto.randomUUID()}.${ext}`;
    await this.bucket.put(key, file.stream(), { httpMetadata: { contentType: file.type } });
    const row = await this.db.prepare(`INSERT INTO photos (r2_key, content_type, size, width, height, caption, area, task_id, fixture_id, author)
        VALUES (?,?,?,?,?,?,?,?,?,?) RETURNING *`)
      .bind(key, file.type, file.size, meta.width ?? null, meta.height ?? null, meta.caption ?? "", area,
        meta.task_id ?? null, meta.fixture_id ?? null, actor)
      .first<Row>();
    await this.log(actor, "upload", row!.id as number, { caption: meta.caption, task_id: meta.task_id, fixture_id: meta.fixture_id });
    return this.public(row!);
  }

  private public(r: Row) {
    const { r2_key: _, ...rest } = r;
    return { ...rest, url: `/api/photos/${r.id}/file` };
  }

  async list(f: { task_id?: number; fixture_id?: number; area?: string; limit?: number } = {}) {
    const where: string[] = [];
    const args: unknown[] = [];
    if (f.task_id !== undefined) { where.push("p.task_id = ?"); args.push(f.task_id); }
    if (f.fixture_id !== undefined) { where.push("p.fixture_id = ?"); args.push(f.fixture_id); }
    if (f.area) { where.push("p.area = ? COLLATE NOCASE"); args.push(f.area); }
    const { results } = await this.db.prepare(`SELECT p.*, t.title AS task_title,
          CASE WHEN fx.id IS NULL THEN NULL ELSE trim(fx.type || ' ' || fx.location) END AS fixture_label
        FROM photos p LEFT JOIN tasks t ON t.id = p.task_id LEFT JOIN fixtures fx ON fx.id = p.fixture_id
        ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY p.id DESC LIMIT ?`)
      .bind(...args, Math.min(f.limit ?? 200, 500)).all<Row>();
    return results.map((r) => this.public(r));
  }

  async get(id: number) {
    const r = await this.db.prepare("SELECT * FROM photos WHERE id = ?").bind(id).first<Row>();
    if (!r) throw new NotFound(`photo ${id} not found`);
    return r;
  }

  async file(id: number) {
    const r = await this.get(id);
    const obj = await this.bucket.get(r.r2_key as string);
    if (!obj) throw new NotFound(`photo ${id} file is missing`);
    return { row: r, obj };
  }

  async update(id: number, patch: PhotoLinks, actor: string) {
    await this.get(id);
    await this.checkLinks(patch);
    const vals = Object.fromEntries(Object.entries(patch).filter(([k, v]) => v !== undefined && ["caption", "area", "task_id", "fixture_id"].includes(k)));
    if (Object.keys(vals).length) {
      await this.db.prepare(`UPDATE photos SET ${Object.keys(vals).map((k) => `${k} = ?`).join(", ")} WHERE id = ?`)
        .bind(...Object.values(vals), id).run();
      await this.log(actor, "update", id, vals);
    }
    return this.public(await this.get(id));
  }

  async remove(id: number, actor: string) {
    const r = await this.get(id);
    await this.bucket.delete(r.r2_key as string);
    await this.db.prepare("DELETE FROM photos WHERE id = ?").bind(id).run();
    await this.log(actor, "delete", id, { caption: r.caption });
    return { deleted: id };
  }
}

export function toBase64(buf: ArrayBuffer) {
  const bytes = new Uint8Array(buf);
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
