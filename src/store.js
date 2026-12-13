import { DurableObject } from "cloudflare:workers";
import { quotaDecision, LIMITS, dayKey } from "./lib.js";

// One SQLite-backed Durable Object: videos, chunks, daily quota. Free plan, no D1 needed.
export class Store extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS videos (id TEXT PRIMARY KEY, title TEXT, date TEXT, duration INTEGER, status TEXT NOT NULL DEFAULT 'pending', chunks INTEGER DEFAULT 0);
      CREATE TABLE IF NOT EXISTS chunks (id TEXT PRIMARY KEY, video_id TEXT NOT NULL, t INTEGER NOT NULL, e INTEGER, text TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS chunks_video ON chunks(video_id);
      CREATE TABLE IF NOT EXISTS characters (slug TEXT PRIMARY KEY, name TEXT NOT NULL, channel_id TEXT NOT NULL, langs TEXT, enabled INTEGER NOT NULL DEFAULT 1, avatar BLOB, avatar_type TEXT, sort INTEGER DEFAULT 0);
      CREATE TABLE IF NOT EXISTS usage (day TEXT NOT NULL, k TEXT NOT NULL, n REAL NOT NULL DEFAULT 0, PRIMARY KEY (day, k));
    `);
    // Videos predating characters are all Charles.
    try { this.sql.exec("ALTER TABLE videos ADD COLUMN character TEXT NOT NULL DEFAULT 'charles'"); } catch {}
  }

  upsertCharacter(c) {
    this.sql.exec("INSERT INTO characters (slug,name,channel_id,langs,enabled,avatar,avatar_type,sort) VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(slug) DO UPDATE SET name=excluded.name, channel_id=excluded.channel_id, langs=excluded.langs, enabled=excluded.enabled, avatar=COALESCE(excluded.avatar, characters.avatar), avatar_type=COALESCE(excluded.avatar_type, characters.avatar_type), sort=excluded.sort",
      c.slug, c.name, c.channel_id, JSON.stringify(c.langs || []), c.enabled === false ? 0 : 1, c.avatar || null, c.avatar_type || null, c.sort || 0);
  }

  characters(all = false) {
    const rows = this.sql.exec("SELECT slug, name, channel_id, langs, enabled, sort, (SELECT COUNT(*) FROM videos v WHERE v.character=c.slug AND v.status='ready') videos FROM characters c " + (all ? "" : "WHERE enabled=1 ") + "ORDER BY sort, name").toArray();
    return rows.map((r) => ({ ...r, langs: JSON.parse(r.langs || "[]"), enabled: !!r.enabled }));
  }

  avatar(slug) {
    const r = this.sql.exec("SELECT avatar, avatar_type FROM characters WHERE slug=?", slug).toArray()[0];
    return r && r.avatar ? { bytes: r.avatar, type: r.avatar_type } : null;
  }

  chunkIds(after, limit) {
    return this.sql.exec("SELECT c.id, v.character FROM chunks c JOIN videos v ON v.id=c.video_id WHERE c.id > ? ORDER BY c.id LIMIT ?", after, limit).toArray();
  }

  upsertVideo(v, status, character = "charles") {
    this.sql.exec("INSERT INTO videos (id,title,date,duration,status,character) VALUES (?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET title=excluded.title, date=COALESCE(excluded.date, videos.date), duration=COALESCE(excluded.duration, videos.duration), status=excluded.status, character=excluded.character",
      v.id, v.title || "", v.date || null, v.duration || null, status, character);
  }

  ingest(video, chunks, done, character = "charles") {
    this.upsertVideo(video, done ? "ready" : "loading", character);
    for (const c of chunks) this.sql.exec("INSERT OR REPLACE INTO chunks (id,video_id,t,e,text) VALUES (?,?,?,?,?)", c.id, video.id, c.t, c.e, c.text);
    if (done) this.sql.exec("UPDATE videos SET chunks=(SELECT COUNT(*) FROM chunks WHERE video_id=?) WHERE id=?", video.id, video.id);
  }

  markPending(videos, character = "charles") {
    let added = 0;
    for (const v of videos) {
      const row = this.sql.exec("SELECT 1 FROM videos WHERE id=?", v.id).toArray();
      if (!row.length) { this.upsertVideo(v, "pending", character); added++; }
    }
    return added;
  }

  list(status, character = null) {
    const q = "SELECT id FROM videos WHERE status=?" + (character ? " AND character=?" : "");
    return this.sql.exec(q, ...(character ? [status, character] : [status])).toArray().map((r) => r.id);
  }

  getChunks(ids) {
    if (!ids.length) return [];
    const q = "SELECT c.id, c.video_id, c.t, c.e, c.text, v.title, v.date, v.character FROM chunks c JOIN videos v ON v.id=c.video_id WHERE c.id IN (" + ids.map(() => "?").join(",") + ")";
    return this.sql.exec(q, ...ids).toArray();
  }

  read(day, k) {
    const r = this.sql.exec("SELECT n FROM usage WHERE day=? AND k=?", day, k).toArray();
    return r.length ? r[0].n : 0;
  }

  bump(day, k, n) {
    this.sql.exec("INSERT INTO usage (day,k,n) VALUES (?,?,?) ON CONFLICT(day,k) DO UPDATE SET n=n+excluded.n", day, k, n);
  }

  take(kind, ipHash, exempt = false) {
    const day = dayKey();
    const state = { count: this.read(day, kind), ipCount: this.read(day, kind + ":" + ipHash), neurons: this.read(day, "neurons") };
    const d = quotaDecision(kind, state, LIMITS, exempt);
    if (d.ok) { this.bump(day, kind, 1); this.bump(day, kind + ":" + ipHash, 1); }
    return d;
  }

  addNeurons(n) { this.bump(dayKey(), "neurons", n); }

  canIngest() { return this.read(dayKey(), "neurons") < LIMITS.neuronBudget; }

  feedDue() {
    const day = dayKey();
    if (this.read(day, "feed")) return false;
    this.bump(day, "feed", 1);
    return true;
  }

  cleanup() { this.sql.exec("DELETE FROM usage WHERE day < ?", dayKey(Date.now() - 3 * 864e5)); }

  stats() {
    const day = dayKey();
    const v = this.sql.exec("SELECT status, COUNT(*) n, SUM(chunks) c FROM videos GROUP BY status").toArray();
    return { videos: v, ask: this.read(day, "ask"), search: this.read(day, "search"), neurons: Math.round(this.read(day, "neurons")) };
  }
}
