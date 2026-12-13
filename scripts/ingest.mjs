#!/usr/bin/env node
// Loads a character (a YouTube channel) into the Worker: DO rows + Vectorize vectors tagged with the character.
// Idempotent: stable chunk ids (videoId:startSecond), upserts, skips videos already ready.
//
// Add a character: add it to characters.json, then
//   node scripts/ingest.mjs --character <slug> --download
// That registers the character (name, channel, avatar), downloads auto-subs with yt-dlp and loads them.
//
// Flags: --character <slug> (default charles) | --download (full channel backfill) | --fetch-pending (new videos from the RSS)
//        --force (reload ready videos) | --retag (tag existing vectors with their character, no AI cost)
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { parseJson3, chunkLines, chunkId } from "../src/lib.js";

const arg = (name, d = null) => { const i = process.argv.indexOf("--" + name); return i > 0 ? process.argv[i + 1] : d; };
const flag = (name) => process.argv.includes("--" + name);
const BASE = process.env.CHARLES_URL || "https://charles.lulox.com.ar";
const KEY = process.env.CHARLES_KEY || (fs.existsSync(".ingest_key") ? fs.readFileSync(".ingest_key", "utf8").trim() : "");
if (!KEY) { console.error("Missing CHARLES_KEY"); process.exit(1); }

const slug = arg("character", "charles");
const character = JSON.parse(fs.readFileSync("characters.json", "utf8")).find((c) => c.slug === slug);
if (!character) { console.error("Unknown character " + slug + ": add it to characters.json"); process.exit(1); }
const DATA = character.data || path.join("data", slug);
const LANG = (character.langs || ["en"])[0];
fs.mkdirSync(path.join(DATA, "subs"), { recursive: true });

const api = async (p, body) => {
  for (let attempt = 0; ; attempt++) {
    const r = await fetch(BASE + p, { method: body ? "POST" : "GET", headers: { authorization: "Bearer " + KEY, "content-type": "application/json" }, body: body && JSON.stringify(body) });
    if (r.status === 429) { const j = await r.json().catch(() => ({})); if (j.error === "budget") { console.log("Daily AI budget reached. Run again tomorrow, it resumes where it stopped."); process.exit(0); } }
    if (r.ok) return r.json();
    if (attempt >= 3) throw new Error(p + " " + r.status + " " + (await r.text()).slice(0, 200));
    await new Promise((res) => setTimeout(res, 2000 * (attempt + 1)));
  }
};
const ytdlp = (args) => execFileSync("yt-dlp", args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 64e6 });
const channelUrl = "https://www.youtube.com/channel/" + character.channel_id;

// 1. Register the character with a small avatar (96px webp, a few KB).
const avatarPath = path.join(DATA, "avatar.webp");
if (!fs.existsSync(avatarPath)) {
  try {
    const info = JSON.parse(ytdlp(["-J", "--flat-playlist", "--playlist-items", "0", channelUrl]));
    const thumb = (info.thumbnails || []).find((t) => t.id === "avatar_uncropped") || (info.thumbnails || [])[0];
    execFileSync("python3", ["-c", "import sys,urllib.request,io\nfrom PIL import Image\nd=urllib.request.urlopen(sys.argv[1]).read()\nImage.open(io.BytesIO(d)).convert('RGB').resize((96,96)).save(sys.argv[2],'WEBP',quality=72,method=6)", thumb.url, avatarPath]);
  } catch { console.log("No avatar downloaded"); }
}
await api("/api/admin/character", {
  slug, name: character.name, channel_id: character.channel_id, langs: character.langs, enabled: character.enabled !== false, sort: character.sort || 0,
  avatar_b64: fs.existsSync(avatarPath) ? fs.readFileSync(avatarPath).toString("base64") : undefined, avatar_type: "image/webp",
});
console.log("Registered", slug);

if (flag("retag")) {
  let after = "", total = 0;
  for (;;) {
    const r = await api("/api/admin/retag", { after, limit: 200 });
    total += r.n;
    if (!r.next) break;
    after = r.next;
  }
  console.log("Retagged", total, "vectors");
  process.exit(0);
}

const subArgs = ["--skip-download", "--write-auto-subs", "--sub-langs", LANG, "--sub-format", "json3", "--ignore-errors", "--sleep-requests", "0.5", "--sleep-subtitles", "1",
  "-o", DATA + "/subs/%(id)s.%(ext)s", "--print-to-file", "%(id)s\t%(upload_date)s\t%(duration)s\t%(title)s", DATA + "/meta_dl.tsv"];

// 2. Optional downloads: whole channel or only the pending ones the Worker found in the RSS.
const { pending, ready } = await api("/api/admin/pending?character=" + slug);
let toFetch = [];
if (flag("download")) {
  for (const tab of ["videos", "streams"]) {
    try { toFetch.push(...ytdlp(["--flat-playlist", "--print", "id", channelUrl + "/" + tab]).split("\n").filter(Boolean)); } catch {}
  }
  toFetch = toFetch.filter((id) => !fs.existsSync(path.join(DATA, "subs", id + "." + LANG + ".json3")));
} else if (flag("fetch-pending")) toFetch = pending;
if (toFetch.length) {
  console.log("Downloading subs for", toFetch.length, "videos");
  try { ytdlp([...subArgs, ...toFetch.map((id) => "https://www.youtube.com/watch?v=" + id)]); } catch {}
}

// 3. Load.
const meta = new Map();
for (const f of fs.readdirSync(DATA).filter((f) => /^meta.*\.tsv$/.test(f))) {
  for (const line of fs.readFileSync(path.join(DATA, f), "utf8").split("\n")) {
    const [id, d, dur, ...title] = line.split("\t");
    if (id && title.length) meta.set(id, { id, date: d && d.length === 8 ? d.slice(0, 4) + "-" + d.slice(4, 6) + "-" + d.slice(6) : null, duration: Number(dur) || null, title: title.join("\t") });
  }
}
const done = new Set(flag("force") ? [] : ready);
let videos = 0, chunksTotal = 0, missing = 0;
const queue = [...meta.values()];
async function worker() {
  for (let v; (v = queue.shift()); ) {
    const file = path.join(DATA, "subs", v.id + "." + LANG + ".json3");
    if (!fs.existsSync(file)) { missing++; continue; }
    if (done.has(v.id)) continue;
    const chunks = chunkLines(parseJson3(JSON.parse(fs.readFileSync(file, "utf8")))).map((c) => ({ ...c, id: chunkId(v.id, c.t) }));
    if (!chunks.length) { missing++; continue; }
    for (let i = 0; i < chunks.length; i += 16) {
      await api("/api/admin/ingest", { character: slug, video: v, chunks: chunks.slice(i, i + 16), done: i + 16 >= chunks.length });
    }
    videos++; chunksTotal += chunks.length;
    if (videos % 25 === 0) console.log(videos, "videos,", chunksTotal, "chunks");
  }
}
await Promise.all(Array.from({ length: Number(process.env.CONCURRENCY || 4) }, worker));
console.log(JSON.stringify({ character: slug, loaded: videos, chunks: chunksTotal, alreadyReady: done.size, withoutSubs: missing }));
