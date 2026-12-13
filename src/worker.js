import { Store } from "./store.js";
import { EMBED_MODEL, CHAT_MODEL, DIMS, buildSources, buildPrompt, truncateNorm, embedNeurons, parseFeed } from "./lib.js";
import page from "./page.html";
import og from "./og.png";
import favicon from "./favicon.svg";

export { Store };

const CHANNEL = "UCiJiqEvUZxT6isIaXK7RXTg";
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8" } });
const store = (env) => env.STORE.get(env.STORE.idFromName("main"));

async function ipHash(req) {
  const ip = req.headers.get("cf-connecting-ip") || "local";
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("charles:" + ip));
  return [...new Uint8Array(d).slice(0, 8)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function embed(env, payload) {
  const r = await env.AI.run(EMBED_MODEL, payload);
  return r.data.map((v) => truncateNorm(v, DIMS));
}

async function retrieve(env, q, topK) {
  const [vec] = await embed(env, { queries: q });
  const res = await env.VECTORS.query(vec, { topK });
  const scores = new Map(res.matches.map((m) => [m.id, m.score]));
  const rows = await store(env).getChunks(res.matches.map((m) => m.id));
  return rows.map((r) => ({ ...r, score: scores.get(r.id) })).sort((a, b) => b.score - a.score);
}

function cleanQ(q) {
  q = String(q || "").replace(/\s+/g, " ").trim();
  return q.length >= 2 && q.length <= 300 ? q : null;
}

async function gate(env, req, kind, ctx) {
  const s = store(env);
  const d = await s.take(kind, await ipHash(req));
  // Free plan has no cron slots left: check the channel RSS at most once a day, on real traffic.
  if (await s.feedDue()) ctx.waitUntil(checkFeed(env));
  return d.ok ? null : json({ error: "quota", reason: d.reason }, 429);
}

async function search(req, env, ctx) {
  const q = cleanQ(new URL(req.url).searchParams.get("q"));
  if (!q) return json({ error: "bad_query" }, 400);
  const blocked = await gate(env, req, "search", ctx);
  if (blocked) return blocked;
  const rows = await retrieve(env, q, 12);
  ctx.waitUntil(store(env).addNeurons(embedNeurons(q.length)));
  return json({ sources: buildSources(rows, { limit: 10, perVideo: 3 }) });
}

async function ask(req, env, ctx) {
  const body = await req.json().catch(() => ({}));
  const q = cleanQ(body.q);
  const lang = body.lang === "es" ? "es" : "en";
  if (!q) return json({ error: "bad_query" }, 400);
  const blocked = await gate(env, req, "ask", ctx);
  if (blocked) return blocked;
  const sources = buildSources(await retrieve(env, q, 12));
  const enc = new TextEncoder();
  const { readable, writable } = new TransformStream();
  const w = writable.getWriter();
  const send = (event, data) => w.write(enc.encode((event ? "event: " + event + "\n" : "") + "data: " + JSON.stringify(data) + "\n\n"));

  const run = async () => {
    let neurons = embedNeurons(q.length);
    try {
      await send("sources", sources);
      const stream = await env.AI.run(CHAT_MODEL, {
        messages: buildPrompt(q, sources, lang),
        stream: true,
        max_tokens: 450,
        temperature: 0.2,
        chat_template_kwargs: { enable_thinking: false },
      });
      const reader = stream.pipeThrough(new TextDecoderStream()).getReader();
      let buf = "", out = 0;
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += value;
        let i;
        while ((i = buf.indexOf("\n")) >= 0) {
          const line = buf.slice(0, i).trim();
          buf = buf.slice(i + 1);
          if (!line.startsWith("data:")) continue;
          const raw = line.slice(5).trim();
          if (raw === "[DONE]") continue;
          let j;
          try { j = JSON.parse(raw); } catch { continue; }
          const d = j.choices?.[0]?.delta?.content ?? j.response ?? "";
          if (j.usage?.neurons) neurons += j.usage.neurons;
          if (d) { out += d.length; await send(null, { d }); }
        }
      }
      if (neurons < 1) neurons += 45; // usage missing: assume a typical answer
      await send("done", {});
    } catch (e) {
      neurons += 45;
      await send("error", { error: "model" });
    } finally {
      await store(env).addNeurons(neurons);
      await w.close();
    }
  };
  ctx.waitUntil(run());
  return new Response(readable, { headers: { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache" } });
}

function authed(req, env) {
  const h = req.headers.get("authorization") || "";
  return env.INGEST_KEY && h === "Bearer " + env.INGEST_KEY;
}

async function ingest(req, env) {
  const s = store(env);
  if (!(await s.canIngest())) return json({ error: "budget" }, 429);
  const { video, chunks, done } = await req.json();
  if (!video?.id || !Array.isArray(chunks) || chunks.length > 32) return json({ error: "bad" }, 400);
  if (chunks.length) {
    const vecs = await embed(env, { documents: chunks.map((c) => video.title + "\n" + c.text) });
    await env.VECTORS.upsert(chunks.map((c, i) => ({ id: c.id, values: vecs[i], metadata: { v: video.id, t: c.t } })));
    await s.addNeurons(embedNeurons(chunks.reduce((n, c) => n + c.text.length + video.title.length, 0)));
  }
  await s.ingest(video, chunks, !!done);
  return json({ ok: true, n: chunks.length });
}

async function checkFeed(env) {
  const r = await fetch("https://www.youtube.com/feeds/videos.xml?channel_id=" + CHANNEL);
  if (!r.ok) return 0;
  const s = store(env);
  const added = await s.markPending(parseFeed(await r.text()));
  await s.cleanup();
  return added;
}

const STATIC = {
  "/og.png": () => new Response(og, { headers: { "content-type": "image/png", "cache-control": "public, max-age=86400" } }),
  "/favicon.svg": () => new Response(favicon, { headers: { "content-type": "image/svg+xml", "cache-control": "public, max-age=86400" } }),
};

export default {
  async fetch(req, env, ctx) {
    if (req.method === "HEAD") {
      const res = await this.fetch(new Request(req, { method: "GET" }), env, ctx);
      return new Response(null, { status: res.status, statusText: res.statusText, headers: res.headers });
    }
    const url = new URL(req.url);
    const p = url.pathname;
    try {
      if (p === "/" && req.method === "GET") return new Response(page, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "public, max-age=300" } });
      if (STATIC[p]) return STATIC[p]();
      if (p === "/api/search" && req.method === "GET") return await search(req, env, ctx);
      if (p === "/api/ask" && req.method === "POST") return await ask(req, env, ctx);
      if (p === "/api/stats") return json(await store(env).stats());
      if (p.startsWith("/api/admin/")) {
        if (!authed(req, env)) return json({ error: "unauthorized" }, 401);
        if (p === "/api/admin/ingest" && req.method === "POST") return await ingest(req, env);
        if (p === "/api/admin/pending") return json({ pending: await store(env).list("pending"), ready: await store(env).list("ready") });
        if (p === "/api/admin/feed" && req.method === "POST") return json({ added: await checkFeed(env) });
      }
      return new Response("Not found", { status: 404 });
    } catch (e) {
      return json({ error: "server" }, 500);
    }
  },
  async scheduled(_e, env, ctx) {
    ctx.waitUntil(checkFeed(env));
  },
};
