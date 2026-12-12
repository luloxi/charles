import test from "node:test";
import assert from "node:assert/strict";
import { parseJson3, chunkLines, chunkId, fmtTime, watchUrl, buildSources, quotaDecision, truncateNorm, parseFeed, LIMITS } from "../src/lib.js";

test("parseJson3 drops empty and [Music] events", () => {
  const lines = parseJson3({ events: [{ tStartMs: 0 }, { tStartMs: 1500, segs: [{ utf8: "hello" }, { utf8: " world" }] }, { tStartMs: 3000, segs: [{ utf8: "\n" }] }, { tStartMs: 4000, segs: [{ utf8: "[Music]" }] }] });
  assert.deepEqual(lines, [{ t: 1, text: "hello world" }]);
});

test("chunkLines makes ~2 minute windows with exact starts", () => {
  const lines = Array.from({ length: 200 }, (_, i) => ({ t: i * 3, text: "line " + i + "." }));
  const chunks = chunkLines(lines);
  assert.equal(chunks[0].t, 0);
  for (const c of chunks.slice(0, -1)) assert.ok(c.e - c.t <= 150 && c.e - c.t >= 110, JSON.stringify([c.t, c.e]));
  assert.equal(chunks.map((c) => c.text).join(" ").split(" ").length, 400);
  assert.deepEqual(chunks.slice(1).map((c) => c.t), chunks.slice(0, -1).map((c, i) => lines.find((l) => l.t > c.e).t));
});

test("chunkLines merges a tiny tail and is deterministic", () => {
  const lines = [{ t: 0, text: "a." }, { t: 125, text: "b." }, { t: 130, text: "c." }];
  const a = chunkLines(lines), b = chunkLines(lines);
  assert.deepEqual(a, b);
  assert.equal(a.length, 1);
  assert.equal(chunkId("abc", 125), "abc:125");
});

test("fmtTime and watchUrl point to the exact second", () => {
  assert.equal(fmtTime(83), "1:23");
  assert.equal(fmtTime(5025), "1:23:45");
  assert.equal(watchUrl("ID", 5025.7), "https://www.youtube.com/watch?v=ID&t=5025s");
});

test("buildSources numbers in rank order, caps per video", () => {
  const m = (v, t, score) => ({ video_id: v, t, title: v, date: "2025-01-01", text: "x", score });
  const s = buildSources([m("a", 10, 0.9), m("a", 20, 0.8), m("a", 30, 0.7), m("b", 5, 0.6)], { limit: 6, perVideo: 2 });
  assert.deepEqual(s.map((x) => [x.n, x.id, x.t]), [[1, "a", 10], [2, "a", 20], [3, "b", 5]]);
  assert.equal(s[0].url, "https://www.youtube.com/watch?v=a&t=10s");
  assert.equal(s[0].time, "0:10");
});

test("quota: global, per ip and neuron budget", () => {
  assert.deepEqual(quotaDecision("ask", { count: 0, ipCount: 0, neurons: 0 }), { ok: true });
  assert.equal(quotaDecision("ask", { count: LIMITS.askPerDay, ipCount: 0, neurons: 0 }).reason, "global");
  assert.equal(quotaDecision("ask", { count: 1, ipCount: LIMITS.askPerIp, neurons: 0 }).reason, "ip");
  assert.equal(quotaDecision("ask", { count: 1, ipCount: 0, neurons: LIMITS.neuronBudget }).reason, "global");
  assert.equal(quotaDecision("search", { count: 1, ipCount: 0, neurons: LIMITS.neuronBudget }).ok, true);
  assert.equal(quotaDecision("search", { count: 1, ipCount: LIMITS.searchPerIp, neurons: 0 }).reason, "ip");
});

test("truncateNorm keeps unit length", () => {
  const v = truncateNorm([3, 4, 9, 9], 2);
  assert.deepEqual(v, [0.6, 0.8]);
});

test("parseFeed reads ids", () => {
  const xml = "<feed><entry><id>x</id><yt:videoId>abc123</yt:videoId><title>A &amp; B</title><published>2026-12-01T10:00:00+00:00</published></entry></feed>";
  assert.deepEqual(parseFeed(xml), [{ id: "abc123", title: "A & B", date: "2026-12-01" }]);
});
