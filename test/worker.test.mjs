import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

// Tests the real bundle: wrangler dry-run build, text modules inlined, Workers bindings faked.
const root = new URL("..", import.meta.url).pathname;
const dist = path.join(root, "dist");
execFileSync("npx", ["-y", "wrangler@4.173.1", "deploy", "--dry-run", "--outdir", "dist"], { cwd: root, stdio: "ignore" });
const bundle = fs.readFileSync(path.join(dist, "worker.js"), "utf8");
const htmlName = bundle.match(/[\w-]+-page\.html/)[0];
const html = fs.readFileSync(path.join(dist, htmlName), "utf8");

let worker;
async function loadWorker() {
  if (worker) return worker;
  fs.mkdirSync(path.join(root, ".wrangler"), { recursive: true });
  const tmp = fs.mkdtempSync(path.join(root, ".wrangler", "test-"));
  const src = bundle
    .replace(/from\s+"cloudflare:workers"/, 'from "./cfw.mjs"')
    .replace(/import (\w+) from "\.\/([^"]+\.(?:html|svg|js))";/g, (_, n, f) => "const " + n + " = " + JSON.stringify(fs.readFileSync(path.join(dist, f), "utf8")) + ";")
    .replace(/import (\w+) from "\.\/([^"]+\.png)";/g, (_, n) => "const " + n + " = new Uint8Array();");
  fs.writeFileSync(path.join(tmp, "cfw.mjs"), "export class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }\n");
  fs.writeFileSync(path.join(tmp, "worker.mjs"), src);
  worker = (await import(path.join(tmp, "worker.mjs"))).default;
  return worker;
}

function fakeEnv() {
  const calls = { take: [], query: [], ai: [] };
  const rows = {
    "a:10": { id: "a:10", video_id: "a", t: 10, e: 100, text: "charles text", title: "A", date: "2025-01-01", character: "charles" },
    "b:20": { id: "b:20", video_id: "b", t: 20, e: 100, text: "other text", title: "B", date: "2025-01-01", character: "other" },
  };
  const obj = {
    stats: async () => ({ ask: 3, search: 0, neurons: 0 }),
    characters: async () => [{ slug: "charles", name: "Charles Hoskinson", channel_id: "UCi", langs: ["en"], videos: 1 }, { slug: "other", name: "Other Person", channel_id: "UCo", langs: ["en"], videos: 1 }],
    take: async (kind, ip, exempt) => { calls.take.push({ kind, exempt }); return { ok: true }; },
    feedDue: async () => false,
    getChunks: async (ids) => ids.map((id) => rows[id]).filter(Boolean),
    addNeurons: async () => {},
  };
  const env = {
    STORE: { idFromName: () => "main", get: () => obj },
    AI: { run: async (model, input) => { calls.ai.push(model); return { data: [Array(1024).fill(0.1)] }; } },
    VECTORS: { query: async (vec, opts) => { calls.query.push(opts); return { matches: [{ id: "a:10", score: 0.9 }, { id: "b:20", score: 0.8 }] }; } },
  };
  return { env, calls };
}
const ctx = { waitUntil() {} };
const post = (p, body) => new Request("https://charles.lulox.com.ar" + p, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

test("built HTML closes the script tag", () => {
  assert.ok(html.trimEnd().includes("<\/script>\n</body>"));
  assert.ok(!html.includes("<\\/script>"));
});

test("GET / serves the page, HEAD / is 200 without body", async () => {
  const w = await loadWorker();
  const { env } = fakeEnv();
  const get = await w.fetch(new Request("https://charles.lulox.com.ar/"), env, ctx);
  assert.equal(get.status, 200);
  assert.ok((await get.text()).includes("<\/script>"));
  const head = await w.fetch(new Request("https://charles.lulox.com.ar/", { method: "HEAD" }), env, ctx);
  assert.equal(head.status, 200);
  assert.equal(head.headers.get("content-type"), get.headers.get("content-type"));
  assert.equal(await head.text(), "");
  const app = await w.fetch(new Request("https://charles.lulox.com.ar/app.js"), env, ctx);
  assert.match(app.headers.get("content-type"), /javascript/);
  assert.equal((await w.fetch(new Request("https://charles.lulox.com.ar/nope", { method: "HEAD" }), env, ctx)).status, 404);
});

test("retrieval filters by character in Vectorize and drops rows of other characters", async () => {
  const w = await loadWorker();
  const { env, calls } = fakeEnv();
  const r = await w.fetch(new Request("https://charles.lulox.com.ar/api/search?character=charles&q=hello%20world"), env, ctx);
  const j = await r.json();
  assert.deepEqual(calls.query[0].filter, { c: "charles" });
  assert.deepEqual(j.sources.map((s) => s.id), ["a"]);
  assert.equal(j.sources[0].url, "https://www.youtube.com/watch?v=a&t=10s");
  const r2 = await w.fetch(new Request("https://charles.lulox.com.ar/api/search?character=other&q=hello%20world"), env, ctx);
  assert.deepEqual((await r2.json()).sources.map((s) => s.id), ["b"]);
  const r3 = await w.fetch(new Request("https://charles.lulox.com.ar/api/search?character=nobody&q=hello"), env, ctx);
  assert.equal(r3.status, 400);
});

test("BYOK retrieve counts as a search, never as an answer, and runs no chat model", async () => {
  const w = await loadWorker();
  const { env, calls } = fakeEnv();
  const r = await w.fetch(post("/api/retrieve", { character: "charles", lang: "es", messages: [{ role: "user", content: "¿Qué es Midnight?" }] }), env, ctx);
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.deepEqual(calls.take.map((t) => t.kind), ["search"]);
  assert.ok(calls.ai.every((m) => m.includes("embedding")));
  assert.match(j.model, /:free$/);
  assert.equal(j.messages[0].role, "system");
  assert.match(j.messages.at(-1).content, /\[1\] A/);
});

test("pool chat counts as an answer", async () => {
  const w = await loadWorker();
  const { env, calls } = fakeEnv();
  env.AI.run = async (model, input) => {
    calls.ai.push(model);
    if (model.includes("embedding")) return { data: [Array(1024).fill(0.1)] };
    return new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('data: {"response":"Hi [1]"}\n\n')); c.close(); } });
  };
  let pending;
  const r = await w.fetch(post("/api/chat", { character: "charles", lang: "en", messages: [{ role: "user", content: "What is Midnight?" }] }), env, { waitUntil: (p) => (pending = p) });
  const body = await r.text();
  await pending;
  assert.deepEqual(calls.take.map((t) => t.kind), ["ask"]);
  assert.match(body, /event: sources/);
  assert.match(body, /Hi \[1\]/);
});

test("logged-out requests are not exempt from per IP limits", async () => {
  const w = await loadWorker();
  const { env, calls } = fakeEnv();
  await w.fetch(new Request("https://charles.lulox.com.ar/api/search?character=charles&q=hello"), env, ctx);
  assert.equal(calls.take[0].exempt, false);
});
