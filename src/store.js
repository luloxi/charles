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
      CREATE TABLE IF NOT EXISTS usage (day TEXT NOT NULL, k TEXT NOT NULL, n REAL NOT NULL DEFAULT 0, PRIMARY KEY (day, k));
    `);
  }

  upsertVideo(v, status) {
    this.sql.exec("INSERT INTO videos (id,title,date,duration,status) VALUES (?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET title=excluded.title, date=COALESCE(excluded.date, videos.date), duration=COALESCE(excluded.duration, videos.duration), status=excluded.status",
      v.id, v.title || "", v.date || null, v.duration || null, status);
  }

  ingest(video, chunks, done) {
    this.upsertVideo(video, done ? "ready" : "loading");
    for (const c of chunks) this.sql.exec("INSERT OR REPLACE INTO chunks (id,video_id,t,e,text) VALUES (?,?,?,?,?)", c.id, video.id, c.t, c.e, c.text);
    if (done) this.sql.exec("UPDATE videos SET chunks=(SELECT COUNT(*) FROM chunks WHERE video_id=?) WHERE id=?", video.id, video.id);
  }

  markPending(videos) {
    let added = 0;
    for (const v of videos) {
      const row = this.sql.exec("SELECT 1 FROM videos WHERE id=?", v.id).toArray();
      if (!row.length) { this.upsertVideo(v, "pending"); added++; }
    }
    return added;
  }

  list(status) {
    return this.sql.exec("SELECT id FROM videos WHERE status=?", status).toArray().map((r) => r.id);
  }

  getChunks(ids) {
    if (!ids.length) return [];
    const q = "SELECT c.id, c.video_id, c.t, c.e, c.text, v.title, v.date FROM chunks c JOIN videos v ON v.id=c.video_id WHERE c.id IN (" + ids.map(() => "?").join(",") + ")";
    return this.sql.exec(q, ...ids).toArray();
  }

  read(day, k) {
    const r = this.sql.exec("SELECT n FROM usage WHERE day=? AND k=?", day, k).toArray();
    return r.length ? r[0].n : 0;
  }

  bump(day, k, n) {
    this.sql.exec("INSERT INTO usage (day,k,n) VALUES (?,?,?) ON CONFLICT(day,k) DO UPDATE SET n=n+excluded.n", day, k, n);
  }

  take(kind, ipHash) {
    const day = dayKey();
    const state = { count: this.read(day, kind), ipCount: this.read(day, kind + ":" + ipHash), neurons: this.read(day, "neurons") };
    const d = quotaDecision(kind, state);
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
