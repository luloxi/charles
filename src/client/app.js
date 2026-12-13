import { cardanoAddress } from "./bech32.js";

const GOOGLE_CLIENT_ID = "106402432160-i1q0lfebt170j48q29gtdn3irlk82j3u.apps.googleusercontent.com";
const ES = (navigator.language || "en").toLowerCase().startsWith("es");
const LANG = ES ? "es" : "en";
const T = ES ? {
  brand: "Charlas <span>con IA</span>", chars: "Personajes", profile: "Perfil", guest: "Invitado",
  pool: "Pozo comunitario", byok: "Tu clave de OpenRouter", left: (n) => n + " respuestas libres hoy",
  disc: (n) => "Proyecto de fans, no oficial. Sin afiliación con " + n + " ni con IOG. Las respuestas salen de sus videos con IA y pueden fallar: mirá el minuto citado.",
  hello: (n) => "¿Dónde lo dijo " + n + "?", sub: "Preguntá lo que quieras. Te respondo con sus videos y el minuto exacto.",
  ph: "Escribí tu pregunta", newChat: "Nuevo chat", watch: "Ver en", thinking: "Buscando en las charlas",
  none: "No encontré nada sobre eso en las charlas.", quota: "Por hoy se terminó el pozo comunitario. Volvé mañana o cargá tu clave de OpenRouter en Perfil.",
  ip: "Llegaste al límite de hoy desde tu conexión. Volvé mañana o cargá tu clave de OpenRouter en Perfil.", err: "Algo falló. Probá de nuevo en un rato.",
  orBad: "OpenRouter rechazó tu clave. Revisala en Perfil.", orBusy: "OpenRouter está saturado. Probá en un rato.",
  settings: "Perfil", account: "Cuenta", credits: "Créditos", wallet: "Wallet de Cardano",
  logout: "Salir", exempt: "Sin límite por conexión", loginFail: "No se pudo iniciar sesión.",
  usingPool: "Usás el pozo comunitario: respuestas gratis por día para todos.", usingByok: (m) => "Usás tu clave de OpenRouter con " + m + ". La clave queda solo en este navegador.",
  orLabel: "Clave de OpenRouter (opcional). Se guarda solo en este navegador.", save: "Guardar", clear: "Usar el pozo", saved: "Guardada.", cleared: "Volviste al pozo.",
  connect: "Conectar", noWallet: "No encontré wallets. Instalá Lace, Eternl u otra compatible con CIP-30.", disconnect: "Desconectar", walletNote: "Solo mostramos tu dirección. No firmamos nada.",
  chips: { charles: ["¿Qué es Midnight?", "¿Qué opina de Bitcoin?", "¿Cómo ve la gobernanza de Cardano?"] },
} : {
  brand: "Talks <span>with AI</span>", chars: "Characters", profile: "Profile", guest: "Guest",
  pool: "Community pool", byok: "Your OpenRouter key", left: (n) => n + " free answers left today",
  disc: (n) => "Fan project, not official. Not affiliated with " + n + " or IOG. Answers come from their videos with AI and can be wrong: check the cited minute.",
  hello: (n) => "Where did " + n + " say that?", sub: "Ask anything. Answers come from the videos, with the exact minute.",
  ph: "Type your question", newChat: "New chat", watch: "Watch at", thinking: "Searching the talks",
  none: "Nothing about that in the talks.", quota: "The community pool is empty for today. Come back tomorrow or add your OpenRouter key in Profile.",
  ip: "You hit today's limit from your connection. Come back tomorrow or add your OpenRouter key in Profile.", err: "Something broke. Try again in a bit.",
  orBad: "OpenRouter rejected your key. Check it in Profile.", orBusy: "OpenRouter is busy. Try again in a bit.",
  settings: "Profile", account: "Account", credits: "Credits", wallet: "Cardano wallet",
  logout: "Log out", exempt: "No per connection limit", loginFail: "Could not log in.",
  usingPool: "You use the community pool: free daily answers for everyone.", usingByok: (m) => "You use your OpenRouter key with " + m + ". The key stays in this browser only.",
  orLabel: "OpenRouter key (optional). Stored only in this browser.", save: "Save", clear: "Use the pool", saved: "Saved.", cleared: "Back to the pool.",
  connect: "Connect", noWallet: "No wallet found. Install Lace, Eternl or another CIP-30 wallet.", disconnect: "Disconnect", walletNote: "We only show your address. Nothing gets signed.",
  chips: { charles: ["What is Midnight?", "What does he think of Bitcoin?", "How does he see Cardano governance?"] },
};

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const ls = {
  get: (k, d = null) => { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set: (k, v) => localStorage.setItem(k, JSON.stringify(v)),
  del: (k) => localStorage.removeItem(k),
};
const fmtDate = (d) => d ? new Date(d + "T12:00:00Z").toLocaleDateString(ES ? "es-AR" : "en-US", { year: "numeric", month: "short", day: "numeric" }) : "";
const firstName = (n) => n.split(" ")[0];

const state = { chars: [], pool: null, slug: ls.get("char", "charles"), user: null, busy: false, model: "google/gemma-4-31b-it:free" };
const orKey = () => ls.get("or:key", "");
const history = () => ls.get("chat:" + state.slug, []);
const saveHistory = (h) => ls.set("chat:" + state.slug, h.slice(-40));
const current = () => state.chars.find((c) => c.slug === state.slug) || state.chars[0];

document.documentElement.lang = LANG;
$("brand").innerHTML = T.brand;
$("lblChars").textContent = T.chars;
$("q").placeholder = T.ph;
$("newChat").textContent = T.newChat;
$("sTitle").textContent = T.settings; $("sAccount").textContent = T.account; $("sCredits").textContent = T.credits; $("sWallet").textContent = T.wallet;
$("orLabel").textContent = T.orLabel; $("orSave").textContent = T.save; $("orClear").textContent = T.clear;

function modeText() {
  if (orKey()) return "<b>" + T.byok + "</b>";
  const left = state.pool ? " · " + T.left(state.pool.left) : "";
  return "<b>" + T.pool + "</b>" + left;
}

function renderMe() {
  const u = state.user;
  $("meDot").innerHTML = u && u.picture ? '<img src="' + esc(u.picture) + '" alt="" referrerpolicy="no-referrer">' : esc((u ? u.name || u.email : "?").slice(0, 1).toUpperCase());
  $("meName").textContent = u ? u.name || u.email : T.profile;
  $("meMode").innerHTML = orKey() ? T.byok : T.pool;
  $("hMode").innerHTML = modeText();
}

function renderChars() {
  $("chars").innerHTML = state.chars.map((c) =>
    '<button class="char" type="button" data-slug="' + esc(c.slug) + '" aria-current="' + (c.slug === state.slug) + '"><img src="' + esc(c.avatar) + '" alt="" width="34" height="34"><span>' + esc(c.name) + "<small>" + c.videos + " videos</small></span></button>").join("");
}

function renderHeader() {
  const c = current();
  if (!c) return;
  $("hAv").src = c.avatar;
  $("hName").textContent = c.name;
  $("disc").textContent = T.disc(c.name);
  if (ES) document.title = "¿Dónde lo dijo " + firstName(c.name) + "?";
}

function citeHtml(text, sources) {
  let h = esc(text).replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
  return h.replace(/\[(\d+(?:\s*,\s*\d+)*)\]/g, (_, list) => list.split(/\s*,\s*/).map((n) => {
    const s = sources[Number(n) - 1];
    return s ? '<a class="cite" href="' + s.url + '" target="_blank" rel="noopener" title="' + esc(s.title) + " · " + s.time + '">' + n + "</a>" : "";
  }).join(""));
}

function sourcesHtml(sources) {
  if (!sources || !sources.length) return "";
  return '<div class="srcs">' + sources.map((s) =>
    '<article class="src"><a href="' + s.url + '" target="_blank" rel="noopener"><img loading="lazy" alt="" src="https://i.ytimg.com/vi/' + esc(s.id) + '/mqdefault.jpg"></a><div>' +
    '<h3><span class="num">' + s.n + "</span>" + esc(s.title) + '</h3><div class="meta">' + fmtDate(s.date) + "</div>" +
    '<a class="watch" href="' + s.url + '" target="_blank" rel="noopener">' + T.watch + " " + s.time + "</a></div></article>").join("") + "</div>";
}

function botHtml(m) {
  return '<div class="text">' + citeHtml(m.content || "", m.sources || []) + '</div><div class="note">' + (m.note ? esc(m.note) : "") + "</div>" + sourcesHtml(m.sources);
}

function renderLog() {
  const c = current();
  const h = history();
  if (!h.length) {
    const chips = (T.chips[state.slug] || []).map((x) => '<button class="chip" type="button">' + esc(x) + "</button>").join("");
    $("msgs").innerHTML = '<div class="empty">' + (c ? '<img src="' + esc(c.avatar) + '" alt="">' : "") + "<h2>" + esc(T.hello(c ? firstName(c.name) : "")) + "</h2><p>" + T.sub + '</p><div class="chips">' + chips + "</div></div>";
    return;
  }
  $("msgs").innerHTML = h.map((m) => m.role === "user"
    ? '<div class="msg user"><div class="bubble">' + esc(m.content) + "</div></div>"
    : '<div class="msg bot">' + botHtml(m) + "</div>").join("");
  toBottom();
}

const toBottom = () => requestAnimationFrame(() => { $("log").scrollTop = $("log").scrollHeight; });

function setBusy(b) {
  state.busy = b;
  $("send").disabled = b;
  $("q").disabled = false;
  document.querySelectorAll(".chip").forEach((x) => (x.disabled = b));
}

async function readSSE(body, onEvent) {
  const reader = body.pipeThrough(new TextDecoderStream()).getReader();
  let buf = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += value;
    let i;
    while ((i = buf.indexOf("\n\n")) >= 0) {
      const block = buf.slice(0, i);
      buf = buf.slice(i + 2);
      const ev = (block.match(/^event: (.+)$/m) || [])[1] || null;
      for (const line of block.split("\n")) if (line.startsWith("data:")) onEvent(ev, line.slice(5).trim());
    }
  }
}

async function ask(text) {
  text = text.trim();
  if (text.length < 2 || state.busy) return;
  setBusy(true);
  const h = history();
  h.push({ role: "user", content: text });
  saveHistory(h);
  const bot = { role: "assistant", content: "", sources: [] };
  renderLog();
  const node = document.createElement("div");
  node.className = "msg bot";
  node.innerHTML = '<div class="text"></div><div class="note"><span class="dots">' + T.thinking + "</span></div>";
  $("msgs").append(node);
  toBottom();
  const paint = () => { node.innerHTML = botHtml(bot); toBottom(); };
  const payload = { character: state.slug, lang: LANG, messages: h.slice(-9).map(({ role, content }) => ({ role, content })) };
  try {
    if (orKey()) await viaOpenRouter(payload, bot, paint);
    else await viaPool(payload, bot, paint);
    if (!bot.content && !bot.note) bot.note = bot.sources.length ? T.err : T.none;
  } catch (e) {
    bot.note = e && e.userMsg ? e.userMsg : T.err;
  } finally {
    paint();
    const hh = history();
    hh.push(bot);
    saveHistory(hh);
    setBusy(false);
    loadPool();
  }
}

function fail(msg) { const e = new Error(msg); e.userMsg = msg; return e; }

async function viaPool(payload, bot, paint) {
  const r = await fetch("/api/chat", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
  if (r.status === 429) throw fail((await r.json()).reason === "ip" ? T.ip : T.quota);
  if (!r.ok || !r.body) throw fail(T.err);
  await readSSE(r.body, (ev, raw) => {
    const data = JSON.parse(raw);
    if (ev === "sources") { bot.sources = data; paint(); }
    else if (ev === "error") throw fail(T.err);
    else if (data && data.d) { bot.content += data.d; paint(); }
  });
}

// BYOK: our server only retrieves (counts as a search). The key goes straight from this browser to OpenRouter.
async function viaOpenRouter(payload, bot, paint) {
  const r = await fetch("/api/retrieve", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
  if (r.status === 429) throw fail((await r.json()).reason === "ip" ? T.ip : T.quota);
  if (!r.ok) throw fail(T.err);
  const { sources, messages, model } = await r.json();
  bot.sources = sources;
  paint();
  if (!sources.length) return;
  const o = await fetch("https://openrouter.ai/api/v1/chat/completions", {
    method: "POST",
    headers: { authorization: "Bearer " + orKey(), "content-type": "application/json", "HTTP-Referer": location.origin, "X-Title": "Charlas con IA" },
    body: JSON.stringify({ model: model || state.model, messages, stream: true, max_tokens: 450, temperature: 0.2 }),
  });
  if (o.status === 401 || o.status === 403) throw fail(T.orBad);
  if (o.status === 429 || o.status === 402) throw fail(T.orBusy);
  if (!o.ok || !o.body) throw fail(T.err);
  await readSSE(o.body, (_ev, raw) => {
    if (raw === "[DONE]") return;
    let j;
    try { j = JSON.parse(raw); } catch { return; }
    const d = j.choices && j.choices[0] && j.choices[0].delta && j.choices[0].delta.content;
    if (d) { bot.content += d; paint(); }
  });
}

// Settings
function renderCredits() {
  $("creditsMode").textContent = orKey() ? T.usingByok(state.model) : T.usingPool;
  $("orKey").value = orKey() ? "••••••••" + orKey().slice(-4) : "";
  $("orClear").hidden = !orKey();
  renderMe();
}

function renderAccount() {
  const u = state.user;
  $("account").innerHTML = u
    ? '<div class="row"><span class="dot">' + esc(u.email) + "</span>" + (u.exempt ? '<span class="note">· ' + T.exempt + "</span>" : "") + '<button class="btn" id="logout" type="button">' + T.logout + "</button></div>"
    : "";
  $("gbtn").hidden = !!u;
  if (u) $("logout").onclick = async () => { await fetch("/api/logout", { method: "POST" }); state.user = null; renderAccount(); renderMe(); };
  else loadGis();
}

let gisLoaded = false;
function loadGis() {
  if (gisLoaded) return renderGisButton();
  gisLoaded = true;
  const s = document.createElement("script");
  s.src = "https://accounts.google.com/gsi/client";
  s.async = true;
  s.onload = () => {
    google.accounts.id.initialize({ client_id: GOOGLE_CLIENT_ID, callback: onCredential, ux_mode: "popup", auto_select: false });
    renderGisButton();
  };
  document.head.append(s);
}
function renderGisButton() {
  if (!window.google || !google.accounts) return;
  google.accounts.id.renderButton($("gbtn"), { theme: "filled_black", size: "large", shape: "pill", text: "signin_with", locale: LANG });
}
async function onCredential(resp) {
  $("loginErr").textContent = "";
  const r = await fetch("/api/auth/google", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ credential: resp.credential }) });
  if (!r.ok) { $("loginErr").textContent = T.loginFail; return; }
  state.user = (await r.json()).user;
  renderAccount();
  renderMe();
}

function renderWallet() {
  const addr = ls.get("wallet:addr");
  if (addr) {
    $("wallet").innerHTML = '<div class="addr">' + esc(addr.address) + '</div><div class="row"><span class="note">' + esc(addr.wallet) + '</span><button class="btn" id="wDis" type="button">' + T.disconnect + "</button></div>";
    $("wDis").onclick = () => { ls.del("wallet:addr"); renderWallet(); };
    return;
  }
  const c = window.cardano || {};
  const list = Object.keys(c).filter((k) => c[k] && typeof c[k].enable === "function");
  $("wallet").innerHTML = list.length
    ? '<div class="wallets">' + list.map((k) => '<button class="btn" type="button" data-w="' + esc(k) + '">' + (c[k].icon ? '<img src="' + esc(c[k].icon) + '" alt="">' : "") + esc(c[k].name || k) + "</button>").join("") + '</div><p>' + T.walletNote + "</p>"
    : "<p>" + T.noWallet + "</p>";
  document.querySelectorAll("[data-w]").forEach((b) => (b.onclick = () => connectWallet(b.dataset.w)));
}
async function connectWallet(k) {
  try {
    const api = await window.cardano[k].enable();
    const used = (await api.getUsedAddresses().catch(() => [])) || [];
    const hex = used[0] || (await api.getChangeAddress());
    ls.set("wallet:addr", { wallet: window.cardano[k].name || k, address: cardanoAddress(hex) });
  } catch {}
  renderWallet();
}

// Layout
function closeDrawer() { $("app").classList.remove("open"); }
$("burger").onclick = () => $("app").classList.add("open");
$("scrim").onclick = closeDrawer;
$("chars").onclick = (e) => {
  const b = e.target.closest(".char");
  if (!b) return;
  state.slug = b.dataset.slug;
  ls.set("char", state.slug);
  renderChars(); renderHeader(); renderLog(); closeDrawer();
};
$("meBtn").onclick = () => { closeDrawer(); renderAccount(); renderCredits(); renderWallet(); $("settings").showModal(); };
$("sClose").onclick = () => $("settings").close();
$("settings").addEventListener("click", (e) => { if (e.target === $("settings")) $("settings").close(); });
$("orSave").onclick = () => {
  const v = $("orKey").value.trim();
  if (!v || v.startsWith("••")) return;
  ls.set("or:key", v);
  $("orMsg").textContent = T.saved;
  renderCredits();
};
$("orClear").onclick = () => { ls.del("or:key"); $("orMsg").textContent = T.cleared; renderCredits(); };
$("newChat").onclick = () => { ls.del("chat:" + state.slug); renderLog(); $("q").focus(); };
$("msgs").addEventListener("click", (e) => { const c = e.target.closest(".chip"); if (c && !state.busy) ask(c.textContent); });

const q = $("q");
const grow = () => { q.style.height = "auto"; q.style.height = Math.min(q.scrollHeight, 160) + "px"; };
q.addEventListener("input", grow);
q.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); $("composer").requestSubmit(); } });
$("composer").onsubmit = (e) => { e.preventDefault(); const v = q.value; if (state.busy || v.trim().length < 2) return; q.value = ""; grow(); ask(v); };
// Keep the composer and the latest answer above the mobile keyboard.
const vv = window.visualViewport;
const fit = () => { document.documentElement.style.setProperty("--h", (vv ? vv.height : innerHeight) + "px"); window.scrollTo(0, 0); toBottom(); };
if (vv) vv.addEventListener("resize", fit);
q.addEventListener("focus", () => setTimeout(fit, 250));

async function loadPool() {
  try { const r = await fetch("/api/characters"); const j = await r.json(); state.pool = j.pool; renderMe(); } catch {}
}

async function boot() {
  const [c, me] = await Promise.all([fetch("/api/characters").then((r) => r.json()), fetch("/api/me").then((r) => r.json()).catch(() => ({ user: null }))]);
  state.chars = c.characters;
  state.pool = c.pool;
  state.user = me.user;
  if (!current()) state.slug = state.chars[0] && state.chars[0].slug;
  renderChars(); renderHeader(); renderMe(); renderLog();
}
boot();
