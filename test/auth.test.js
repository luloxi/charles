import test from "node:test";
import assert from "node:assert/strict";
import { verifyGoogleToken, signSession, readSession } from "../src/auth.js";
import { encode, toWords, cardanoAddress } from "../src/client/bech32.js";
import { quotaDecision, LIMITS, cleanHistory, retrievalQuery, buildPrompt, keepCharacter } from "../src/lib.js";

const b64url = (b) => Buffer.from(b).toString("base64url");
const CLIENT = "client-123.apps.googleusercontent.com";

async function setup() {
  const kp = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
  const jwk = { ...(await crypto.subtle.exportKey("jwk", kp.publicKey)), kid: "k1" };
  const sign = async (payload, header = { alg: "RS256", kid: "k1" }) => {
    const data = b64url(JSON.stringify(header)) + "." + b64url(JSON.stringify(payload));
    const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", kp.privateKey, new TextEncoder().encode(data));
    return data + "." + b64url(new Uint8Array(sig));
  };
  return { jwks: { keys: [jwk] }, sign };
}
const good = () => ({ iss: "https://accounts.google.com", aud: CLIENT, exp: Math.floor(Date.now() / 1000) + 600, email: "Test@Example.com", email_verified: true, name: "Test" });

test("verifyGoogleToken accepts a valid token and rejects bad ones", async () => {
  const { jwks, sign } = await setup();
  const user = await verifyGoogleToken(await sign(good()), { clientId: CLIENT, jwks });
  assert.equal(user.email, "test@example.com");
  await assert.rejects(verifyGoogleToken(await sign({ ...good(), aud: "other" }), { clientId: CLIENT, jwks }), /aud/);
  await assert.rejects(verifyGoogleToken(await sign({ ...good(), exp: 1 }), { clientId: CLIENT, jwks }), /expired/);
  await assert.rejects(verifyGoogleToken(await sign({ ...good(), iss: "evil" }), { clientId: CLIENT, jwks }), /iss/);
  await assert.rejects(verifyGoogleToken(await sign({ ...good(), email_verified: false }), { clientId: CLIENT, jwks }), /email/);
  await assert.rejects(verifyGoogleToken(await sign(good(), { alg: "RS256", kid: "nope" }), { clientId: CLIENT, jwks }), /kid/);
  const t = await sign(good());
  const [h, , s] = t.split(".");
  const forged = h + "." + b64url(JSON.stringify({ ...good(), email: "lucianoolivabianco@gmail.com" })) + "." + s;
  await assert.rejects(verifyGoogleToken(forged, { clientId: CLIENT, jwks }), /signature/);
  await assert.rejects(verifyGoogleToken("garbage", { clientId: CLIENT, jwks }), /malformed/);
});

test("session cookie round trips and rejects tampering or expiry", async () => {
  const v = await signSession({ email: "a@b.c", name: "A", picture: "" }, "secret");
  assert.equal((await readSession("x=1; cs=" + v, "secret")).email, "a@b.c");
  assert.equal(await readSession("cs=" + v, "other"), null);
  assert.equal(await readSession("cs=" + v.replace(/^./, "X"), "secret"), null);
  assert.equal(await readSession("cs=" + v, "secret", Date.now() + 31 * 864e5), null);
  assert.equal(await readSession("", "secret"), null);
});

test("bech32 matches BIP-173 and CIP-19 vectors", () => {
  assert.equal(encode("abcdef", Array.from({ length: 32 }, (_, i) => i)), "abcdef1qpzry9x8gf2tvdw0s3jn54khce6mua7lmqqqxw");
  const hex = "01" + "9493315cd92eb5d8c4304e67b7e16ae36d61d34502694657811a2c8e" + "337b62cfff6403a06a3acbc34f8c46003c69fe79a3628cefa9c47251";
  assert.equal(cardanoAddress(hex), "addr1qx2fxv2umyhttkxyxp8x0dlpdt3k6cwng5pxj3jhsydzer3n0d3vllmyqwsx5wktcd8cc3sq835lu7drv2xwl2wywfgse35a3x");
  assert.match(cardanoAddress("00" + "00".repeat(56)), /^addr_test1/);
});

test("exempt users skip the per IP limit but not the global one", () => {
  assert.equal(quotaDecision("ask", { count: 1, ipCount: LIMITS.askPerIp, neurons: 0 }, LIMITS, true).ok, true);
  assert.equal(quotaDecision("ask", { count: LIMITS.askPerDay, ipCount: 0, neurons: 0 }, LIMITS, true).reason, "global");
});

test("chat context: short window, citations stripped, follow-ups keep the topic", () => {
  const h = Array.from({ length: 10 }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: "turn " + i + " [1] " + "x".repeat(900) }));
  const c = cleanHistory(h);
  assert.equal(c.length, 4);
  assert.ok(c.every((m) => m.content.length <= 500 && !/\[\d/.test(m.content)));
  assert.equal(retrievalQuery([{ role: "user", content: "What does he think of Bitcoin?" }], "and Ethereum?"), "What does he think of Bitcoin? and Ethereum?");
  assert.equal(retrievalQuery([], "What is Midnight?"), "What is Midnight?");
  const p = buildPrompt("q", [], "en", "Other Person", [{ role: "user", content: "hi" }]);
  assert.match(p[0].content, /Other Person/);
  assert.equal(p.length, 3);
  assert.deepEqual(keepCharacter([{ character: "a" }, { character: "b" }, {}], "charles"), [{}]);
});
