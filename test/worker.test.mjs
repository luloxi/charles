import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

const root = new URL("..", import.meta.url).pathname;
const dist = path.join(root, "dist");
if (!fs.existsSync(path.join(dist, "worker.js"))) execFileSync("npx", ["-y", "wrangler@4.173.1", "deploy", "--dry-run", "--outdir", "dist"], { cwd: root, stdio: "ignore" });

const bundle = fs.readFileSync(path.join(dist, "worker.js"), "utf8");
const htmlName = bundle.match(/[\w-]+-page\.html/)[0];
const html = fs.readFileSync(path.join(dist, htmlName), "utf8");

test("built HTML closes the script tag", () => {
  assert.ok(html.trimEnd().includes("<\/script>\n</body>"));
  assert.ok(!html.includes("<\\/script>"));
});

async function loadWorker() {
  const tmp = fs.mkdtempSync(path.join(root, ".wrangler", "test-"));
  const src = bundle
    .replace(/from\s+"cloudflare:workers"/, 'from "./cfw.mjs"')
    .replace(/import (\w+) from "\.\/([^"]+\.html)";/, (_, n, f) => 'const ' + n + ' = ' + JSON.stringify(fs.readFileSync(path.join(dist, f), "utf8")) + ";")
    .replace(/import (\w+) from "\.\/([^"]+\.svg)";/, (_, n, f) => 'const ' + n + ' = ' + JSON.stringify(fs.readFileSync(path.join(dist, f), "utf8")) + ";")
    .replace(/import (\w+) from "\.\/([^"]+\.png)";/, (_, n) => "const " + n + " = new Uint8Array();");
  fs.writeFileSync(path.join(tmp, "cfw.mjs"), "export class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }\n");
  fs.writeFileSync(path.join(tmp, "worker.mjs"), src);
  fs.copyFileSync(path.join(dist, htmlName), path.join(tmp, htmlName));
  for (const f of fs.readdirSync(dist)) if (/\.(png|svg)$/.test(f)) fs.copyFileSync(path.join(dist, f), path.join(tmp, f));
  return (await import(path.join(tmp, "worker.mjs"))).default;
}

function fakeEnv() {
  const sql = { exec: () => ({ toArray: () => [] }) };
  const obj = { stats: async () => ({ ok: true }) };
  return { STORE: { idFromName: () => "main", get: () => obj }, sql };
}

test("GET / serves HTML ending with a real script close, HEAD / is 200 without body", async () => {
  const w = await loadWorker();
  const ctx = { waitUntil() {} };
  const get = await w.fetch(new Request("https://charles.lulox.com.ar/"), fakeEnv(), ctx);
  assert.equal(get.status, 200);
  const body = await get.text();
  assert.ok(body.includes("<\/script>"));
  assert.ok(!body.includes("<\\/script>"));
  const head = await w.fetch(new Request("https://charles.lulox.com.ar/", { method: "HEAD" }), fakeEnv(), ctx);
  assert.equal(head.status, 200);
  assert.equal(head.headers.get("content-type"), get.headers.get("content-type"));
  assert.equal(await head.text(), "");
  const headMissing = await w.fetch(new Request("https://charles.lulox.com.ar/nope", { method: "HEAD" }), fakeEnv(), ctx);
  assert.equal(headMissing.status, 404);
});
