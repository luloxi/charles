// Pure logic: chunking, citations, quota. No Workers APIs here so it runs in node --test.

export const EMBED_MODEL = "@cf/qwen/qwen3-embedding-0.6b";
export const CHAT_MODEL = "@cf/google/gemma-4-26b-a4b-it";
export const DIMS = 256;

export const LIMITS = {
  askPerDay: 150,
  searchPerDay: 1500,
  askPerIp: 10,
  searchPerIp: 100,
  neuronBudget: 8500,
};

// json3 auto-subs -> [{t, text}] with t in seconds.
export function parseJson3(json) {
  const out = [];
  for (const ev of json.events || []) {
    if (!ev.segs) continue;
    const text = ev.segs.map((s) => s.utf8 || "").join("").replace(/\[[^\]]{1,20}\]/g, " ").replace(/\s+/g, " ").trim();
    if (!text || /^\[[^\]]+\]$/.test(text)) continue;
    out.push({ t: Math.floor((ev.tStartMs || 0) / 1000), text });
  }
  return out;
}

// Windows of ~target seconds, cut at line boundaries, never over max.
export function chunkLines(lines, { target = 120, max = 150, minTail = 30 } = {}) {
  const chunks = [];
  let cur = null;
  for (const l of lines) {
    if (cur && (l.t - cur.t >= max || (l.t - cur.t >= target && /[.?!]$/.test(cur.parts.at(-1))))) {
      chunks.push(cur);
      cur = null;
    }
    if (!cur) cur = { t: l.t, parts: [] };
    cur.parts.push(l.text);
    cur.e = l.t;
  }
  if (cur) {
    const prev = chunks.at(-1);
    if (prev && cur.e - cur.t < minTail) { prev.parts.push(...cur.parts); prev.e = cur.e; }
    else chunks.push(cur);
  }
  return chunks.map((c) => ({ t: c.t, e: c.e, text: c.parts.join(" ").replace(/\s+/g, " ").trim() })).filter((c) => c.text);
}

export const chunkId = (videoId, t) => videoId + ":" + t;

export function fmtTime(sec) {
  sec = Math.max(0, Math.floor(sec));
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  const pad = (n) => String(n).padStart(2, "0");
  return h ? h + ":" + pad(m) + ":" + pad(s) : m + ":" + pad(s);
}

export const watchUrl = (videoId, t) => "https://www.youtube.com/watch?v=" + videoId + "&t=" + Math.max(0, Math.floor(t)) + "s";

// Ranked matches -> numbered sources, at most perVideo per video, keeping rank order.
export function buildSources(matches, { limit = 6, perVideo = 2 } = {}) {
  const seen = new Map();
  const out = [];
  for (const m of matches) {
    const n = seen.get(m.video_id) || 0;
    if (n >= perVideo) continue;
    seen.set(m.video_id, n + 1);
    out.push({
      n: out.length + 1,
      id: m.video_id,
      title: m.title,
      date: m.date,
      t: m.t,
      time: fmtTime(m.t),
      url: watchUrl(m.video_id, m.t),
      text: m.text,
      score: m.score,
    });
    if (out.length >= limit) break;
  }
  return out;
}

export function buildPrompt(question, sources, lang) {
  const ctx = sources.map((s) => "[" + s.n + "] " + s.title + " (" + (s.date || "") + ", " + s.time + ")\n" + s.text).join("\n\n");
  const language = lang === "es" ? "Spanish (Argentina, neutral)" : "English";
  return [
    {
      role: "system",
      content:
        "You are a search assistant over transcripts of Charles Hoskinson's public videos. You are not Charles and never speak as him. " +
        "Answer ONLY with what the numbered excerpts say. Cite every claim with [n]. " +
        "If the excerpts do not answer the question, say plainly that the transcripts don't cover it and stop. " +
        "Be brief: 2 to 5 sentences. Answer in " + language + ". Excerpts are auto-captions and may have typos.",
    },
    { role: "user", content: "Excerpts:\n\n" + ctx + "\n\nQuestion: " + question },
  ];
}

export const dayKey = (now = Date.now()) => new Date(now).toISOString().slice(0, 10);

// Decide one quota take. state: {count, ipCount, neurons}
export function quotaDecision(kind, state, limits = LIMITS) {
  const ask = kind === "ask";
  if (state.neurons >= limits.neuronBudget && ask) return { ok: false, reason: "global" };
  if (state.count >= (ask ? limits.askPerDay : limits.searchPerDay)) return { ok: false, reason: "global" };
  if (state.ipCount >= (ask ? limits.askPerIp : limits.searchPerIp)) return { ok: false, reason: "ip" };
  return { ok: true };
}

// Embedding cost estimate: ~4 chars/token, 1073 neurons per M tokens.
export const embedNeurons = (chars) => (chars / 4) * 1073 / 1e6;

export function truncateNorm(vec, dims = DIMS) {
  const v = vec.slice(0, dims);
  let n = 0;
  for (const x of v) n += x * x;
  n = Math.sqrt(n) || 1;
  return v.map((x) => x / n);
}

export function parseFeed(xml) {
  const out = [];
  const re = /<entry>[\s\S]*?<yt:videoId>([^<]+)<\/yt:videoId>[\s\S]*?<title>([^<]*)<\/title>[\s\S]*?<published>([^<]+)<\/published>/g;
  let m;
  while ((m = re.exec(xml))) out.push({ id: m[1], title: decode(m[2]), date: m[3].slice(0, 10) });
  return out;
}

const decode = (s) => s.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'");
