import { Store } from "./store.js";
import { EMBED_MODEL, CHAT_MODEL, DIMS, LIMITS, OPENROUTER_MODEL, EXEMPT_EMAILS, GOOGLE_CLIENT_ID, buildSources, buildPrompt, retrievalQuery, cleanHistory, keepCharacter, truncateNorm, embedNeurons, parseFeed, dayKey } from "./lib.js";
import { verifyGoogleToken, googleJwks, signSession, readSession, sessionCookie } from "./auth.js";
import page from "./page.html";
import appJs from "./client/app.js";
import bech32Js from "./client/bech32.js";
import og from "./og.png";
import favicon from "./favicon.svg";

export { Store };

const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8", ...headers } });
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

// Vectorize filters by character metadata; the DO join double-checks so a stray vector never leaks across characters.
async function retrieve(env, character, q, topK = 12) {
  const [vec] = await embed(env, { queries: q });
  let res = await env.VECTORS.query(vec, { topK, filter: { c: character } });
  if (!res.matches.length) res = await env.VECTORS.query(vec, { topK: 20 }); // vectors not tagged yet
  const scores = new Map(res.matches.map((m) => [m.id, m.score]));
  const rows = keepCharacter(await store(env).getChunks(res.matches.map((m) => m.id)), character);
  return rows.map((r) => ({ ...r, score: scores.get(r.id) })).sort((a, b) => b.score - a.score);
}

async function characterOf(env, slug) {
  const list = await store(env).characters();
  return list.find((c) => c.slug === slug) || null;
}

async function gate(env, req, kind, ctx, user) {
  const s = store(env);
  const exempt = !!user && EXEMPT_EMAILS.includes(user.email);
  const d = await s.take(kind, await ipHash(req), exempt);
  if (await s.feedDue()) ctx.waitUntil(checkFeed(env));
  return d.ok ? null : json({ error: "quota", reason: d.reason }, 429);
}

function cleanQ(q) {
  q = String(q || "").replace(/\s+/g, " ").trim();
  return q.length >= 2 && q.length <= 500 ? q : null;
}

async function readChat(req, env) {
  const body = await req.json().catch(() => ({}));
  const messages = Array.isArray(body.messages) ? body.messages : [];
  const last = messages.at(-1);
  const q = last && last.role === "user" ? cleanQ(last.content) : cleanQ(body.q);
  const lang = body.lang === "es" ? "es" : "en";
  const character = await characterOf(env, String(body.character || "charles"));
  const history = cleanHistory(messages.slice(0, -1));
  return { q, lang, character, history };
}

async function search(req, env, ctx, user) {
  const url = new URL(req.url);
  const q = cleanQ(url.searchParams.get("q"));
  const character = await characterOf(env, url.searchParams.get("character") || "charles");
  if (!q || !character) return json({ error: "bad_query" }, 400);
  const blocked = await gate(env, req, "search", ctx, user);
  if (blocked) return blocked;
  const rows = await retrieve(env, character.slug, q);
  ctx.waitUntil(store(env).addNeurons(embedNeurons(q.length)));
  return json({ sources: buildSources(rows, { limit: 10, perVideo: 3 }) });
}

// BYOK: retrieval only, counted as a search. The browser sends the prompt to OpenRouter with its own key.
async function retrieveForByok(req, env, ctx, user) {
  const { q, lang, character, history } = await readChat(req, env);
  if (!q || !character) return json({ error: "bad_query" }, 400);
  const blocked = await gate(env, req, "search", ctx, user);
  if (blocked) return blocked;
  const sources = buildSources(await retrieve(env, character.slug, retrievalQuery(history, q)));
  ctx.waitUntil(store(env).addNeurons(embedNeurons(q.length)));
  return json({ sources, messages: buildPrompt(q, sources, lang, character.name, history), model: OPENROUTER_MODEL });
}

async function chat(req, env, ctx, user) {
  const { q, lang, character, history } = await readChat(req, env);
  if (!q || !character) return json({ error: "bad_query" }, 400);
  const blocked = await gate(env, req, "ask", ctx, user);
  if (blocked) return blocked;
  const sources = buildSources(await retrieve(env, character.slug, retrievalQuery(history, q)));
  const enc = new TextEncoder();
  const { readable, writable } = new TransformStream();
  const w = writable.getWriter();
  const send = (event, data) => w.write(enc.encode((event ? "event: " + event + "\n" : "") + "data: " + JSON.stringify(data) + "\n\n"));

  const run = async () => {
    let neurons = embedNeurons(q.length);
    try {
      await send("sources", sources);
      const stream = await env.AI.run(CHAT_MODEL, {
        messages: buildPrompt(q, sources, lang, character.name, history),
        stream: true,
        max_tokens: 450,
        temperature: 0.2,
        chat_template_kwargs: { enable_thinking: false },
      });
      const reader = stream.pipeThrough(new TextDecoderStream()).getReader();
      let buf = "";
      let usage = 0;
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
          if (j.usage?.neurons) usage = j.usage.neurons;
          if (d) await send(null, { d });
        }
      }
      neurons += usage || 45;
      await send("done", {});
    } catch {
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

async function login(req, env) {
  const { credential } = await req.json().catch(() => ({}));
  try {
    const user = await verifyGoogleToken(credential, { clientId: GOOGLE_CLIENT_ID, jwks: await googleJwks() });
    const cookie = sessionCookie(await signSession(user, env.SESSION_SECRET));
    return json({ user: { ...user, exempt: EXEMPT_EMAILS.includes(user.email) } }, 200, { "set-cookie": cookie });
  } catch {
    return json({ error: "invalid_token" }, 401);
  }
}

async function pool(env) {
  const s = await store(env).stats();
  return { left: Math.max(0, LIMITS.askPerDay - s.ask), perIp: LIMITS.askPerIp, brake: s.neurons >= LIMITS.neuronBudget };
}

function authed(req, env) {
  const h = req.headers.get("authorization") || "";
  return env.INGEST_KEY && h === "Bearer " + env.INGEST_KEY;
}

async function ingest(req, env) {
  const s = store(env);
  if (!(await s.canIngest())) return json({ error: "budget" }, 429);
  const { video, chunks, done, character = "charles" } = await req.json();
  if (!video?.id || !Array.isArray(chunks) || chunks.length > 32) return json({ error: "bad" }, 400);
  if (chunks.length) {
    const vecs = await embed(env, { documents: chunks.map((c) => video.title + "\n" + c.text) });
    await env.VECTORS.upsert(chunks.map((c, i) => ({ id: c.id, values: vecs[i], metadata: { v: video.id, t: c.t, c: character } })));
    await s.addNeurons(embedNeurons(chunks.reduce((n, c) => n + c.text.length + video.title.length, 0)));
  }
  await s.ingest(video, chunks, !!done, character);
  return json({ ok: true, n: chunks.length });
}

// One-off cheap backfill: copy existing vectors with the character tag. No embeddings, no neurons.
async function retag(req, env) {
  const { after = "", limit = 200 } = await req.json().catch(() => ({}));
  const rows = await store(env).chunkIds(after, Math.min(limit, 200));
  const out = [];
  for (let i = 0; i < rows.length; i += 20) {
    const part = rows.slice(i, i + 20);
    const vecs = await env.VECTORS.getByIds(part.map((r) => r.id));
    const tag = new Map(part.map((r) => [r.id, r.character]));
    for (const v of vecs) out.push({ id: v.id, values: Array.from(v.values), metadata: { ...(v.metadata || {}), c: tag.get(v.id) } });
  }
  if (out.length) await env.VECTORS.upsert(out);
  return json({ n: out.length, next: rows.length ? rows.at(-1).id : null });
}

async function putCharacter(req, env) {
  const c = await req.json();
  if (!c.slug || !c.name || !c.channel_id) return json({ error: "bad" }, 400);
  const avatar = c.avatar_b64 ? Uint8Array.from(atob(c.avatar_b64), (x) => x.charCodeAt(0)) : null;
  await store(env).upsertCharacter({ ...c, avatar, avatar_type: avatar ? c.avatar_type || "image/webp" : null });
  return json({ ok: true });
}

async function checkFeed(env) {
  const s = store(env);
  let added = 0;
  for (const c of await s.characters()) {
    const r = await fetch("https://www.youtube.com/feeds/videos.xml?channel_id=" + c.channel_id);
    if (r.ok) added += await s.markPending(parseFeed(await r.text()), c.slug);
  }
  await s.cleanup();
  return added;
}

const cache = (type, maxAge = 300) => ({ "content-type": type, "cache-control": "public, max-age=" + maxAge });
const STATIC = {
  "/": () => new Response(page, { headers: cache("text/html; charset=utf-8") }),
  "/app.js": () => new Response(appJs, { headers: cache("text/javascript; charset=utf-8") }),
  "/bech32.js": () => new Response(bech32Js, { headers: cache("text/javascript; charset=utf-8", 86400) }),
  "/og.png": () => new Response(og, { headers: cache("image/png", 86400) }),
  "/favicon.svg": () => new Response(favicon, { headers: cache("image/svg+xml", 86400) }),
};

async function route(req, env, ctx) {
  const url = new URL(req.url);
  const p = url.pathname;
  const get = req.method === "GET", post = req.method === "POST";
  if (get && STATIC[p]) return STATIC[p]();
  if (get && p.startsWith("/avatars/")) {
    const a = await store(env).avatar(p.slice(9));
    return a ? new Response(a.bytes, { headers: cache(a.type, 86400) }) : new Response("Not found", { status: 404 });
  }
  const user = await readSession(req.headers.get("cookie"), env.SESSION_SECRET);
  if (get && p === "/api/characters") return json({ characters: (await store(env).characters()).map(({ slug, name, langs, videos }) => ({ slug, name, langs, videos, avatar: "/avatars/" + slug })), pool: await pool(env) });
  if (get && p === "/api/me") return json({ user: user ? { ...user, exempt: EXEMPT_EMAILS.includes(user.email) } : null });
  if (post && p === "/api/auth/google") return login(req, env);
  if (post && p === "/api/logout") return json({ ok: true }, 200, { "set-cookie": sessionCookie("", 0) });
  if (get && p === "/api/search") return search(req, env, ctx, user);
  if (post && (p === "/api/chat" || p === "/api/ask")) return chat(req, env, ctx, user);
  if (post && p === "/api/retrieve") return retrieveForByok(req, env, ctx, user);
  if (get && p === "/api/stats") return json(await store(env).stats());
  if (p.startsWith("/api/admin/")) {
    if (!authed(req, env)) return json({ error: "unauthorized" }, 401);
    if (post && p === "/api/admin/ingest") return ingest(req, env);
    if (post && p === "/api/admin/character") return putCharacter(req, env);
    if (post && p === "/api/admin/retag") return retag(req, env);
    if (post && p === "/api/admin/feed") return json({ added: await checkFeed(env) });
    if (get && p === "/api/admin/pending") {
      const c = url.searchParams.get("character");
      return json({ pending: await store(env).list("pending", c), ready: await store(env).list("ready", c) });
    }
  }
  return new Response("Not found", { status: 404 });
}

export default {
  async fetch(req, env, ctx) {
    if (req.method === "HEAD") {
      const res = await this.fetch(new Request(req, { method: "GET" }), env, ctx);
      return new Response(null, { status: res.status, statusText: res.statusText, headers: res.headers });
    }
    try {
      return await route(req, env, ctx);
    } catch {
      return json({ error: "server" }, 500);
    }
  },
  async scheduled(_e, env, ctx) {
    ctx.waitUntil(checkFeed(env));
  },
};
