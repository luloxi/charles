#!/usr/bin/env node
// Loads transcripts into the Worker (DO + Vectorize). Idempotent: stable chunk ids, upserts, skips ready videos.
// Usage: CHARLES_KEY=... node scripts/ingest.mjs [--fetch-pending] [--force]
// Subs live in data/subs/<id>.en.json3, metadata in data/meta*.tsv (id, upload_date, duration, title).
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { parseJson3, chunkLines, chunkId } from "../src/lib.js";

const BASE = process.env.CHARLES_URL || "https://charles.lulox.com.ar";
const KEY = process.env.CHARLES_KEY || (fs.existsSync(".ingest_key") ? fs.readFileSync(".ingest_key", "utf8").trim() : "");
const DATA = process.env.CHARLES_DATA || "data";
const force = process.argv.includes("--force");
if (!KEY) { console.error("Missing CHARLES_KEY"); process.exit(1); }

const api = async (p, body) => {
  for (let attempt = 0; ; attempt++) {
    const r = await fetch(BASE + p, { method: body ? "POST" : "GET", headers: { authorization: "Bearer " + KEY, "content-type": "application/json" }, body: body && JSON.stringify(body) });
    if (r.status === 429) { const j = await r.json().catch(() => ({})); if (j.error === "budget") { console.log("Daily AI budget reached. Run again tomorrow, it resumes where it stopped."); process.exit(0); } }
    if (r.ok) return r.json();
    if (attempt >= 3) throw new Error(p + " " + r.status + " " + (await r.text()).slice(0, 200));
    await new Promise((res) => setTimeout(res, 2000 * (attempt + 1)));
  }
};

const meta = new Map();
for (const f of fs.readdirSync(DATA).filter((f) => /^meta.*\.tsv$/.test(f))) {
  for (const line of fs.readFileSync(path.join(DATA, f), "utf8").split("\n")) {
    const [id, d, dur, ...title] = line.split("\t");
    if (id && title.length) meta.set(id, { id, date: d && d.length === 8 ? d.slice(0, 4) + "-" + d.slice(4, 6) + "-" + d.slice(6) : null, duration: Number(dur) || null, title: title.join("\t") });
  }
}

const { pending, ready } = await api("/api/admin/pending");
if (process.argv.includes("--fetch-pending") && pending.length) {
  console.log("Fetching subs for", pending.length, "pending videos");
  for (const id of pending) {
    try {
      execFileSync("yt-dlp", ["--skip-download", "--write-auto-subs", "--sub-langs", "en", "--sub-format", "json3", "-o", DATA + "/subs/%(id)s.%(ext)s", "--print-to-file", "%(id)s\t%(upload_date)s\t%(duration)s\t%(title)s", DATA + "/meta_new.tsv", "https://www.youtube.com/watch?v=" + id], { stdio: "ignore" });
    } catch { console.log("skip", id); }
  }
  for (const line of fs.readFileSync(path.join(DATA, "meta_new.tsv"), "utf8").split("\n")) {
    const [id, d, dur, ...title] = line.split("\t");
    if (id && title.length) meta.set(id, { id, date: d.slice(0, 4) + "-" + d.slice(4, 6) + "-" + d.slice(6), duration: Number(dur) || null, title: title.join("\t") });
  }
}

const done = new Set(force ? [] : ready);
let videos = 0, chunksTotal = 0, missing = 0;
const queue = [...meta.values()];
async function worker() {
  for (let v; (v = queue.shift()); ) {
    const file = path.join(DATA, "subs", v.id + ".en.json3");
    if (!fs.existsSync(file)) { missing++; continue; }
    if (done.has(v.id)) continue;
    const chunks = chunkLines(parseJson3(JSON.parse(fs.readFileSync(file, "utf8")))).map((c) => ({ ...c, id: chunkId(v.id, c.t) }));
    if (!chunks.length) { missing++; continue; }
    for (let i = 0; i < chunks.length; i += 16) {
      await api("/api/admin/ingest", { video: v, chunks: chunks.slice(i, i + 16), done: i + 16 >= chunks.length });
    }
    videos++; chunksTotal += chunks.length;
    if (videos % 25 === 0) console.log(videos, "videos,", chunksTotal, "chunks");
  }
}
await Promise.all(Array.from({ length: Number(process.env.CONCURRENCY || 4) }, worker));
console.log(JSON.stringify({ loaded: videos, chunks: chunksTotal, alreadyReady: done.size, withoutSubs: missing }));
