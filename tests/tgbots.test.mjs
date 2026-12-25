// Run:  node tests/tgbots.test.mjs   (Node 22.18+ reads the .ts files directly)
// Runs both Telegram bots' real code against a made-up database and a made-up Telegram. Nothing leaves this computer:
// every fetch is answered here, and an address that isn't expected fails the test.
import { registerHooks } from "node:module";
import { alertPrice } from "../supabase/functions/_shared/text.ts";

const js = src => ({ url: "data:text/javascript," + encodeURIComponent(src), shortCircuit: true });
registerHooks({ resolve(spec, ctx, next) {
  if (spec.startsWith("jsr:")) return js("");
  if (spec.startsWith("npm:@supabase")) return js("export const createClient = () => globalThis.__db;");
  if (spec.endsWith("raikou_data.ts")) return js("export const RAIKOU = { meta: { updated: '2026-12-01' }, cards: [] };");   // private file, not in the repo
  return next(spec, ctx);
} });

let pass = 0, fail = 0;
const ok = (label, cond, got) => { cond ? pass++ : fail++; if (!cond) console.log(`FAIL ${label}${got === undefined ? "" : `: got ${JSON.stringify(got)}`}`); };

// ---- a small stand-in for the Supabase client
let T, broken, nextId, rpcs;
class Q {
  constructor(t) { this.t = t; this.f = []; this.op = "select"; }
  select(_c, o) { if (this.op === "select") this.o = o || {}; return this; }
  insert(v) { this.op = "insert"; this.v = v; return this; } upsert(v) { this.op = "upsert"; this.v = v; return this; }
  update(v) { this.op = "update"; this.v = v; return this; } delete() { this.op = "delete"; return this; }
  w(fn) { this.f.push(fn); return this; }
  eq(k, v) { return this.w(r => r[k] === v); } gt(k, v) { return this.w(r => r[k] > v); } gte(k, v) { return this.w(r => r[k] >= v); } lt(k, v) { return this.w(r => r[k] < v); }
  neq(k, v) { return this.w(r => r[k] !== v); } is(k, v) { return this.w(r => (r[k] ?? null) === v); } in(k, v) { return this.w(r => v.includes(r[k])); }
  ilike(k, v) { const s = v.replace(/\\(.)/g, "$1").toLowerCase(); return this.w(r => String(r[k] || "").toLowerCase() === s); }
  order() { return this; } limit(n) { this.n = n; return this; } maybeSingle() { this.one = true; return this; }
  run() {
    if (broken === "all" || broken === this.t) return { data: null, count: null, error: { message: "database down" } };
    const all = T[this.t] ||= [], hit = all.filter(r => this.f.every(f => f(r)));
    if (this.op === "insert") { all.push({ id: nextId++, active: true, ...this.v }); return { data: null, error: null }; }
    if (this.op === "upsert") { all.push(this.v); return { data: null, error: null }; }
    if (this.op === "update") hit.forEach(r => Object.assign(r, this.v));
    if (this.op === "delete") T[this.t] = all.filter(r => !hit.includes(r));
    const data = this.n ? hit.slice(0, this.n) : hit;
    return { data: this.one ? data[0] || null : this.o?.head ? null : data, count: this.o?.count ? hit.length : null, error: null };
  }
  then(a, b) { return Promise.resolve().then(() => this.run()).then(a, b); }
}
globalThis.__db = { from: t => new Q(t), functions: { invoke: async () => ({ data: null }) },
  rpc: async (n, a) => { rpcs.push([n, a]); if (n === "tg_offer") { if (broken === "rpc") return { data: null, error: { code: "PGRST202", message: "secret detail" } }; if (refuse) return { data: null, error: { code: "P0001", message: refuse } }; Object.assign(T.offers.find(o => o.id === a.p_offer), { status: a.p_do }, a.p_do === "countered" ? { counter_price: a.p_price } : {}); return { data: null, error: null }; } if (n === "tg_price_guest") return broken === "guest" ? { data: null, error: { message: "no such function" } } : { data: (guest[a.p_tg] = (guest[a.p_tg] || 0) + 1) <= a.p_max, error: null }; return n === "check_run_token" ? { data: a.t === "run", error: null } : n === "agent_hook_ok" ? { data: a.s === "hook", error: null } : broken === "all" ? { data: null, error: { message: "database down" } } : { data: n === "price_cards" ? [{ card_name: "Umbreon VMAX", active_n: 1, lo: 9, hi: 9, med: 9 }] : null, error: null }; } };

// ---- a small stand-in for Telegram (and GoatCounter)
let sent, blocked, gcDelay = 0, guest = {}, refuse = "";
globalThis.fetch = async (url, o = {}) => {
  const m = /^https:\/\/api\.telegram\.org\/bot(PUB|BACK)\/(\w+)/.exec(url);
  if (m) { const b = JSON.parse(o.body || "{}"); sent.push({ bot: m[1], m: m[2], ...b }); return Response.json(blocked ? { ok: false, error_code: 403, description: "bot was blocked by the user" } : { ok: true, result: {} }); }
  if (url.includes("goatcounter")) { await new Promise(r => setTimeout(r, gcDelay)); return new Response("no", { status: 500 }); }
  if (/tcgdex|er-api/.test(url)) return Response.json([]);
  throw new Error("unexpected address " + url);
};
const handlers = [];
globalThis.Deno = { env: { get: k => ({ SUPABASE_URL: "http://db", SUPABASE_SERVICE_ROLE_KEY: "k", TG_PUBLIC_BOT_TOKEN: "PUB", TG_BOT_TOKEN: "BACK", TG_ADMIN_CHAT: "-5", TG_OWNER_CHAT: "9", GOATCOUNTER_TOKEN: "g" })[k] }, serve: h => { handlers.push(h); } };
console.error = () => {};
await import("../supabase/functions/tgpublic/index.ts"); await import("../supabase/functions/tgbot/index.ts");
const [pub, back] = handlers;
const secret = async t => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${t}|jank-market-webhook`)))].map(b => b.toString(16).padStart(2, "0")).join("").slice(0, 48);
const SEC = { pub: await secret("PUB"), back: await secret("BACK") };

const soon = new Date(Date.now() + 9e8).toISOString(), past = new Date(Date.now() - 9e8).toISOString(), now = new Date().toISOString();
const reset = () => { sent = []; rpcs = []; blocked = false; broken = ""; nextId = 100; T = {
  tg_identities: [{ tg_id: 1, user_id: "u1", muted: false, digest: true }, { tg_id: 4, user_id: "u4", muted: false, digest: true }],
  alerts: [{ id: 7, user_id: "u1", label: "raikou", words: ["raikou"], lang: null, max_price: null, active: true }], tg_optout: [], agent_log: [], notifications: [],
  tg_link_codes: [{ code: "JM123456", user_id: "u2", used_at: null, expires_at: soon }],
  listings: [{ id: 1, seller_id: "u1", card_name: "A", price: 1, condition: "NM", status: "active", mod_hold: false, expires_at: soon, created_at: now },
    { id: 2, seller_id: "u1", card_name: "B", price: 2, condition: "NM", status: "active", mod_hold: false, expires_at: past, created_at: past },
    { id: 3, seller_id: "u1", card_name: "C", price: 3, condition: "NM", status: "active", mod_hold: true, expires_at: soon, created_at: now },
    { id: 4, source: "tgphoto", source_name: "@ab_cd", status: "active", mod_hold: false, expires_at: soon, created_at: now }, { id: 5, source: "tgphoto", source_name: "@abxcd", status: "active", mod_hold: false, expires_at: soon, created_at: now }] }; };
const post = (h, sec, body) => h(new Request("http://x/", { method: "POST", headers: { "x-telegram-bot-api-secret-token": sec }, body: JSON.stringify(body) }));
const say = async (text, id = 1, username = "ab_cd", more = {}) => { sent = []; const r = await post(pub, SEC.pub, { message: { message_id: 5, text, chat: { id, type: "private" }, from: { id, username }, ...more } }); ok(`"${text}" answers 200`, r.status === 200, r.status); return texts(); };
const tap = async (data, shown = "", id = 1, username = "ab_cd") => { sent = []; await post(pub, SEC.pub, { callback_query: { id: "q", data, from: { id, username }, message: { message_id: 50, text: shown, chat: { id, type: "private" } } } }); return texts(); };
const texts = () => sent.filter(x => /sendMessage|editMessageText|sendPhoto/.test(x.m)).map(x => x.text ?? x.caption).join("\n---\n");
const buttons = () => sent.flatMap(x => x.reply_markup?.inline_keyboard?.flat() || []).map(b => b.callback_data || b.url || b.web_app?.url);
const toast = () => sent.find(x => x.m === "answerCallbackQuery")?.text || "";
const edits = () => sent.filter(x => x.m === "editMessageText").length, news = () => sent.filter(x => x.m === "sendMessage").length;
const status = id => T.listings.find(l => l.id === id).status;
let t;

// alert prices
for (const [q, max, rest] of [["charizard ex under 50", 50, "charizard ex"], ["charizard under $1,200", 1200, "charizard"], ["umbreon <50", 50, "umbreon"], ["mew less than s$4.50", 4.5, "mew"], ["umbreon vmax 95", null, "umbreon vmax 95"], ["pikachu 025/165", null, "pikachu 025/165"]]) {
  const r = alertPrice(q); ok(`top price "${q}"`, r.max === max && r.rest.trim() === rest, r); }

// taking listings down: the site's links open the right screen, one Yes is needed, similar usernames are left alone
reset(); t = await say("/start remove", 3); ok("remove link asks first", /Take down everything/.test(t) && status(4) === "active" && buttons().includes("g:removeyes"), t);
t = await tap("x", "", 3); ok("cancel says so", /nothing changed/.test(t) && !T.tg_optout.length, t);
t = await say("/remove", 3); ok("/remove asks first", !T.tg_optout.length && status(4) === "active");
t = await tap("g:removeyes", "", 3); ok("yes removes", /took down 1 listing /.test(t) && status(4) === "hidden" && status(5) === "active" && T.tg_optout[0].username === "ab_cd" && T.agent_log.length === 1, t);
t = await say("/pause", 3); ok("pause after removal doesn't claim listings are up", /asked to be removed/.test(t), t);
t = await say("/remove", 3); ok("removed twice", /already removed|Take down/.test(t), t);
reset(); broken = "listings"; t = await tap("g:removeyes", "", 3); ok("a failed removal is never reported as done", /didn't work/.test(t) && !/Done/.test(t), t);
reset(); t = await say("/stop", 1); ok("/stop mentions /mute and asks", /\/mute/.test(t) && /Take down/.test(t) && status(4) === "active", t);
reset(); t = await say("/start manage", 3); ok("manage link", /1 live listing /.test(t) && buttons().includes("g:pause"), t);
t = await tap("g:pause", "", 3); ok("pause button", /Paused/.test(t) && edits() === 1 && T.tg_optout[0].note.startsWith("paused"), t);
t = await tap("g:resume", "", 3); ok("resume button", T.tg_optout.length === 0, t);
t = await say("/manage", 3, ""); ok("no username", /need your Telegram username/.test(t), t);

// linking
for (const how of ["/start JM123456", "/link jm123456", "JM123456"]) { reset(); t = await say(how, 2); ok(`links with "${how}"`, /Linked/.test(t) && T.tg_identities.some(i => i.tg_id === 2 && i.user_id === "u2"), t); }
reset(); t = await say("/link JM999999", 2); ok("wrong code", /didn't work/.test(t) && T.tg_identities.length === 2, t);
t = await say("/alerts", 3); ok("not linked", /linked first/.test(t) && buttons().some(b => b.endsWith("/profile/")), t);
t = await say("/start", 3); ok("welcome points group sellers the right way", buttons().includes("g:manage"), buttons());

// alerts
reset(); await say("/alert charizard ex jp under $1,200"); let a = T.alerts.at(-1); ok("alert saved", a.max_price === 1200 && a.lang === "JP" && a.words.join() === "charizard,ex", a);
t = await say("/alert ex charizard japanese under 1200"); ok("same alert isn't saved twice", /already have/.test(t) && T.alerts.length === 2, t);
t = await say("/alerts"); ok("numbers shown for /alert delete", /#7/.test(t), t);
t = await tap("am:raikou"); ok("alert button: duplicate", /already have/.test(toast()) && T.alerts.length === 2, toast());
t = await tap("ap:7", "🔔 Your alerts\nraikou"); ok("pausing in the list edits it", edits() === 1 && news() === 0 && T.alerts[0].active === false);
t = await tap("an:7", "🔔 Raikou listed"); ok("pause under a ping only pauses, and leaves the ping", T.alerts[0].active === false && !edits() && !news() && /paused/.test(toast()), toast());
t = await tap("mn", "🔔 Raikou listed"); t = await tap("mn", "🔔 Raikou listed"); ok("mute under a ping only mutes", T.tg_identities[0].muted === true);
t = await tap("ad:7", "📕", 4); ok("someone else's alert is safe", T.alerts.some(x => x.id === 7) && /Not found/.test(toast()));
t = await say("What should I", 1, "ab_cd", { text: "gengar", reply_to_message: { from: { is_bot: true }, text: "What should I watch for? Reply with a card or Pokémon, and a top price if you like (e.g. charizard ex under 50)." } }); ok("reply to the alert question", T.alerts.at(-1).label === "gengar");
reset(); broken = "all"; t = await say("/alerts"); ok("a database problem isn't 'empty'", /didn't work/.test(t) && !/empty/.test(t), t);

// a bare card name
reset(); t = await say("Umbreon VMAX under $1,200"); ok("card name offers price and alert", buttons().join() === "pq:umbreon_vmax,am:umbreon_vmax_under_1200", buttons());
await tap("am:umbreon_vmax_under_1200"); ok("its alert button keeps the price", T.alerts.at(-1).max_price === 1200, T.alerts.at(-1));
t = await tap("pq:umbreon_vmax"); ok("its price button", /Umbreon VMAX/.test(t) && rpcs.at(-1)[1].q === "umbreon vmax" && sent.some(x => x.m === "sendChatAction"), t);
ok("button data fits Telegram's 64 bytes", (await say("x".repeat(50)), buttons().every(b => Buffer.byteLength(b) <= 64)));
for (const w of ["hi", "thanks", "ライコウ", "/nope", "/help"]) { t = await say(w); ok(`"${w}" gets help`, /What I can do/.test(t), t); }
sent = []; await post(pub, SEC.pub, { message: { text: "/remove", chat: { id: -8, type: "supergroup" }, from: { id: 3, username: "ab_cd" } } }); ok("silent in groups", !sent.length);

// prices without an account: a few a day, nothing else opens up
reset(); t = await say("/price umbreon vmax", 3); ok("price without an account", /Umbreon VMAX/.test(t) && !/linked first/.test(t), t);
t = await tap("m:price", "", 3); ok("price button without an account", /Which card should I price-check/.test(t) && guest[3] === 1, t);
t = await tap("pq:umbreon_vmax", "", 3); ok("its button without an account", /Umbreon VMAX/.test(t) && guest[3] === 2, t);
for (let i = 0; i < 8; i++) t = await say("/price umbreon vmax", 3); ok("the 10th still works", /Umbreon VMAX/.test(t), t);
t = await say("/price umbreon vmax", 3); ok("then it says so", /10 free price checks/.test(t) && !/Umbreon VMAX/.test(t), t);
for (let i = 0; i < 12; i++) t = await say("/price umbreon vmax"); ok("no limit with an account", /Umbreon VMAX/.test(t) && !guest[1], t);
guest = {}; broken = "guest"; t = await say("/price umbreon vmax", 3); ok("no count, no guest prices", /linked first/.test(t), t); broken = "";
t = await tap("am:raikou", "", 3); ok("alerts still need an account", /linked first/.test(t) && T.alerts.length === 1, t);
t = await tap("m:list", "", 3); ok("listings still need an account", /linked first/.test(t), t);
await say("/menu"); ok("plain menu names", ["🔔 Alerts", "🔍 Prices", "🎒 My listings", "⚙️ Settings"].every(n => sent.some(x => x.reply_markup?.inline_keyboard.flat().some(b => b.text === n))));
t = await tap("tm", "⚙️ Settings\n"); ok("settings refresh in place", edits() === 1 && /Settings/.test(t), t);

// my listings
reset(); t = await say("/mylistings"); ok("counts what buyers can see", /1 live listing,? ?.*2 not showing/.test(t) && /⌛ expired/.test(t) && /being checked/.test(t), t);
await tap("s:1"); ok("sold asks first", status(1) === "active" && buttons().includes("sy:1")); await tap("sy:1", "Mark A"); ok("sold", status(1) === "sold" && edits() === 1);
await tap("sy:3", "", 4); ok("someone else's listing is safe", status(3) === "active");

// offers (what each side may do is decided by the database: tg_offers.sql)
const offers = () => { reset(); refuse = ""; const L = (id, card_name) => ({ id, card_name, price: 50, status: "active" }), at = now;
  T.profiles = [{ id: "u4", display_name: "Bo <b>", telegram: "bo_sg" }, { id: "u1", display_name: "Ash", telegram: "ash_sg" }];
  T.offers = [{ id: 11, seller_id: "u1", buyer_id: "u4", price: 40, counter_price: null, qty: 2, message: "hi <there>", status: "open", updated_at: at, listings: L(1, "Raikou") },
    { id: 12, seller_id: "u4", buyer_id: "u1", price: 20, counter_price: 25, qty: 1, status: "countered", updated_at: at, listings: L(9, "Mew") },
    { id: 13, seller_id: "u4", buyer_id: "u1", price: 5, counter_price: null, qty: 1, status: "open", updated_at: at, listings: null },
    { id: 14, seller_id: "u4", buyer_id: "u9", price: 7, counter_price: null, qty: 1, status: "open", updated_at: at, listings: L(8, "Private") }]; };
const offer = id => T.offers.find(o => o.id === id), acts = () => rpcs.filter(r => r[0] === "tg_offer").map(r => r[1]);
offers(); t = await say("/offers"); ok("offers list", /Raikou/.test(t) && /Bo &lt;b&gt; offers <b>S\$40<\/b> each × 2/.test(t) && /hi &lt;there&gt;/.test(t) && /asks for <b>S\$25/.test(t) && /no longer listed/.test(t) && !/Private/.test(t) && !/t\.me\/bo_sg/.test(t), t);
ok("offer buttons", ["oa:11:40", "oc:11", "od:11", "oa:12:25", "od:12", "ow:13"].every(b => buttons().includes(b)) && !buttons().includes("oc:12"), buttons());
t = await tap("oa:11:40"); ok("accept asks first", /Accept S\$40 each for 2 for Raikou\?/.test(t) && !acts().length && buttons().includes("oy:accepted:11:40"), t);
t = await tap("oy:accepted:11:40", "Accept"); ok("accept", /Accepted/.test(t) && edits() === 1 && JSON.stringify(acts()) === JSON.stringify([{ p_user: "u1", p_offer: 11, p_do: "accepted", p_price: 40 }]), acts());
t = await tap("o:list"); ok("contact shown once agreed, and mark sold", /t\.me\/bo_sg/.test(t) && buttons().includes("s:1"), t);
t = await tap("od:11"); ok("a closed offer says so", /closed now/.test(t), t);
await tap("od:12"); await tap("oy:declined:12"); await tap("ow:13"); await tap("oy:withdrawn:13"); ok("decline and withdraw", offer(12).status === "declined" && offer(13).status === "withdrawn");
offers(); t = await tap("oc:11"); ok("counter asks for a price", /^Counter offer #11 for Raikou/.test(t) && sent.some(x => x.reply_markup?.force_reply), t);
const counter = (text, id = 1, ask = t) => say("x", id, "ab_cd", { text, reply_to_message: { from: { is_bot: true }, text: ask } }), ask11 = t;
t = await counter("about fifty", 1, ask11); ok("a counter that isn't a price asks again", /couldn't read a price/.test(t) && /Counter offer #11/.test(t) && !acts().length, t);
t = await counter("S$1,045.50", 1, ask11); ok("counter sent", offer(11).counter_price === 1045.5 && /asked for S\$1045.50/.test(t), t);
offers(); for (const d of ["oa:14:7", "oc:14", "od:14", "ow:14"]) { t = await tap(d); ok(`someone else's offer is safe (${d})`, /closed now/.test(t) && !/Private/.test(t), t); }
t = await counter("9", 1, "Counter offer #14 for Private. They"); ok("nor by reply", /couldn't find/.test(t) && !acts().length, t);
refuse = "The price on that offer has changed. Have another look first."; t = await tap("oy:accepted:12:25"); ok("a rule's answer is passed on", /price on that offer has changed/.test(t) && offer(12).status === "countered", t);
refuse = ""; broken = "rpc"; t = await tap("oy:accepted:12:25"); ok("another failure isn't 'accepted', and gives nothing away", /didn't work/.test(t) && !/Accepted|secret/.test(t), t);
offers(); T.offers = []; t = await say("/offers"); ok("no offers", /No open offers/.test(t), t);
t = await tap("o:list", "", 3); ok("offers need an account", /linked first/.test(t), t);
T.notifications = [{ id: 1, user_id: "u1", kind: "offer", title: "💬 New offer", link: "#offers", tg_sent_at: null }]; sent = [];
await pub(new Request("http://x/?notify=1", { method: "POST", headers: { "x-hook-secret": "hook" } })); ok("an offer message can be answered here", buttons().includes("o:list") && buttons().some(b => b.endsWith("/offers/")), buttons());

// alert pings
reset(); T.notifications = [{ id: 1, user_id: "u1", kind: "alert", title: "🔔 Raikou", body: 'Matches your alert "raikou" · NM', link: "#seller-abc&l=12", tg_sent_at: null }];
const ping = () => pub(new Request("http://x/?notify=1", { method: "POST", headers: { "x-hook-secret": "hook" } })).then(r => r.text());
blocked = true; ok("blocked: not marked as sent", /^failed 403/.test(await ping()) && !T.notifications[0].tg_sent_at);
blocked = false; sent = []; ok("ping sent", await ping() === "sent" && !!T.notifications[0].tg_sent_at && buttons().join().includes("/seller/?id=abc&l=12") && buttons().includes("an:7"), buttons());
ok("no hook secret, no ping", (await pub(new Request("http://x/?notify=1", { method: "POST" }))).status === 403);
ok("no Telegram secret, no answer", (await post(pub, "x", { message: {} })).status === 403);

// Mini App: site buttons open inside Telegram; the button beside the message box only changes when asked
reset(); await say("/start"); ok("the site button is a Mini App button", sent.some(x => x.reply_markup?.inline_keyboard.flat().some(b => b.web_app?.url === "https://janksmarket.sg/")));
const menus = q => { sent = []; return pub(new Request("http://x/?menus=1" + q, { headers: { "x-run-token": "run" } })); };
await menus(""); ok("menu button left alone", !sent.some(x => x.m === "setChatMenuButton"));
await menus("&app=1"); ok("menu button opens the site", sent.find(x => x.m === "setChatMenuButton")?.menu_button.web_app?.url === "https://janksmarket.sg/");
await menus("&app=0"); ok("and back", sent.find(x => x.m === "setChatMenuButton")?.menu_button.type === "commands");

// the owner's bot
const own = async (text, id = 9) => { sent = []; const r = await post(back, SEC.back, { message: { text, chat: { id: 9, type: "private" }, from: { id } } }); return [r.status, texts()]; };
reset(); let [st, o] = await own("/stats"); ok("/stats counts live listings only", st === 200 && /live now: 3/.test(o), o);
[, o] = await own("/stats", 3); ok("only the owner is answered", !sent.length);
broken = "all"; [st, o] = await own("/log"); ok("a database problem is said, and Telegram isn't left retrying", st === 200 && /didn't work/.test(o), [st, o]);
broken = ""; gcDelay = 200; const bg = []; globalThis.EdgeRuntime = { waitUntil: p => bg.push(p) };
const t0 = Date.now(); [st, o] = await own("/stats"); ok("Telegram is answered before the slow work", st === 200 && Date.now() - t0 < 150 && !o, o); await Promise.all(bg); ok("then the report arrives", /Today so far/.test(texts()));

console.log(`${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
