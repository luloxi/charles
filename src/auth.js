// Google ID token verification and signed session cookies. WebCrypto only, runs in Workers and Node.

const b64urlToBytes = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4)), (c) => c.charCodeAt(0));
const bytesToB64url = (b) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const enc = new TextEncoder();
const parse = (s) => JSON.parse(new TextDecoder().decode(b64urlToBytes(s)));

export async function verifyGoogleToken(token, { clientId, jwks, now = Date.now() }) {
  const parts = String(token || "").split(".");
  if (parts.length !== 3) throw new Error("malformed");
  const header = parse(parts[0]);
  const payload = parse(parts[1]);
  if (header.alg !== "RS256") throw new Error("alg");
  const jwk = (jwks.keys || []).find((k) => k.kid === header.kid);
  if (!jwk) throw new Error("kid");
  const key = await crypto.subtle.importKey("jwk", { kty: jwk.kty, n: jwk.n, e: jwk.e, alg: "RS256", ext: true }, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  const ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, b64urlToBytes(parts[2]), enc.encode(parts[0] + "." + parts[1]));
  if (!ok) throw new Error("signature");
  if (!["accounts.google.com", "https://accounts.google.com"].includes(payload.iss)) throw new Error("iss");
  if (payload.aud !== clientId) throw new Error("aud");
  if (!payload.exp || payload.exp * 1000 < now) throw new Error("expired");
  if (!payload.email || payload.email_verified !== true) throw new Error("email");
  return { email: payload.email.toLowerCase(), name: payload.name || "", picture: payload.picture || "" };
}

let jwksCache = null;
export async function googleJwks(fetcher = fetch) {
  if (jwksCache && jwksCache.until > Date.now()) return jwksCache.jwks;
  const r = await fetcher("https://www.googleapis.com/oauth2/v3/certs");
  if (!r.ok) throw new Error("jwks");
  jwksCache = { jwks: await r.json(), until: Date.now() + 3600e3 };
  return jwksCache.jwks;
}

async function hmac(secret, data) {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return bytesToB64url(await crypto.subtle.sign("HMAC", key, enc.encode(data)));
}

export const SESSION_DAYS = 30;

export async function signSession(user, secret, now = Date.now()) {
  const body = bytesToB64url(enc.encode(JSON.stringify({ e: user.email, n: user.name, p: user.picture, x: now + SESSION_DAYS * 864e5 })));
  return body + "." + (await hmac(secret, body));
}

export async function readSession(cookieHeader, secret, now = Date.now()) {
  if (!secret) return null;
  const m = /(?:^|;\s*)cs=([^;]+)/.exec(cookieHeader || "");
  if (!m) return null;
  const [body, sig] = m[1].split(".");
  if (!body || !sig || (await hmac(secret, body)) !== sig) return null;
  const s = parse(body);
  return s.x > now ? { email: s.e, name: s.n, picture: s.p } : null;
}

export const sessionCookie = (value, maxAge = SESSION_DAYS * 86400) => "cs=" + value + "; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=" + maxAge;
