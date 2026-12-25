// Run:  node tests/tgposts.test.mjs   (Node 22.18+ reads the .ts files directly)
// Which Telegram post a copied card came from, and what happens when the seller deletes it. Runs tgphoto's real code against a made-up database.
import { registerHooks } from "node:module";
const js = src => ({ url: "data:text/javascript," + encodeURIComponent(src), shortCircuit: true });
registerHooks({ resolve(spec, ctx, next) {
  if (spec.startsWith("jsr:")) return js("");
  if (spec.startsWith("npm:@supabase")) return js("export const createClient = () => globalThis.__db;");
  if (spec.startsWith("npm:")) return js("export default {};");
  return next(spec, ctx);
} });
let pass = 0, fail = 0;
const ok = (label, cond, got) => { cond ? pass++ : fail++; if (!cond) console.log(`FAIL ${label}${got === undefined ? "" : `: got ${JSON.stringify(got)}`}`); };

let T, broken = "";
class Q {
  constructor(t) { this.t = t; this.f = []; this.op = "select"; }
  select() { return this; } order() { return this; } range(a, b) { this.r = [a, b]; return this; }
  update(v) { this.op = "update"; this.v = v; return this; } insert(v) { this.op = "insert"; this.v = v; return this; }
  eq(k, v) { this.f.push(r => r[k] === v); return this; } in(k, v) { this.f.push(r => v.includes(r[k])); return this; }
  ilike(k, v) { this.f.push(r => String(r[k]).toLowerCase() === v.toLowerCase()); return this; } limit() { return this; } gte() { return this; } not() { return this; }
  maybeSingle() { this.one = true; return this; } upsert(v) { this.op = "insert"; this.v = v; return this; }
  like(k, v) { this.f.push(r => String(r[k]).startsWith(v.replace("%", ""))); return this; }
  then(a, b) {
    if (broken === this.t) return Promise.resolve({ data: null, error: { message: "database down" } }).then(a, b);
    const all = T[this.t] ||= []; if (this.op === "insert") all.push(...[this.v].flat());
    const hit = all.filter(r => this.f.every(f => f(r))); if (this.op === "update") hit.forEach(r => Object.assign(r, this.v));
    return Promise.resolve({ data: (this.r ? hit.slice(this.r[0], this.r[1] + 1) : hit).map(r => ({ ...r })), error: null }).then(r => this.one ? { ...r, data: r.data[0] || null } : r).then(a, b);
  }
}
globalThis.__db = { from: t => new Q(t), rpc: async () => ({ data: true, error: null }),
  storage: { from: () => ({ upload: async () => ({ error: null }), getPublicUrl: p => ({ data: { publicUrl: "https://x/photos/" + p } }) }) } };
let sees = [];   // what the AI "reads" in the next photo
globalThis.fetch = async (u, o) => {
  if (String(u).includes("api.anthropic.com")) { const name = JSON.parse(o.body).tool_choice.name; return Response.json({ content: [{ type: "tool_use", name, input: name === "gate" ? { for_sale: true } : { is_sale: true, cards: sees } }], usage: {} }); }
  throw new Error("unexpected address " + u); };
let handler; globalThis.Deno = { env: { get: () => "x" }, serve: h => { handler = h; } };
await import("../supabase/functions/tgphoto/index.ts");
const call = async body => { const r = await handler(new Request("http://x/", { method: "POST", headers: { "x-run-token": "t", "x-hook-secret": "t" }, body: JSON.stringify(body) })); return [r.status, await r.json()]; };

const C = -1002295769067, url = m => `https://t.me/c/2295769067/${m}`;
const list = (m, user, text) => ({ key: `textlist_text_${C}_${m}`, value: JSON.stringify({ user, text }) });
const card = (id, card_name, m, more = {}) => ({ id, card_name, card_number: null, variant: "Normal", price: 5, source: "tgphoto", source_name: "@Ashy", status: "active", photos: [], post_url: url(m), ...more });
const reset = () => { broken = ""; T = { agent_log: [], tg_seen: [{ chat_id: C, msg_id: 10, at: "2026-12-20" }, { chat_id: C, msg_id: 20, at: "2026-12-20" }],
  listings: [card(1, "Raikou ex", 10), card(2, "Mew", 10), card(3, "Pikachu", 20, { photos: [`https://x/photos/tgphoto/a/${C}-20-0.jpg`] }), card(4, "Mew", 30, { source_name: "@Bo" }),
    card(5, "Eevee", 10, { photos: [`https://x/photos/imports/textlists/text_${C}_10-0.jpg`] })],
  import_settings: [{ key: "tgposter_ashy", value: "s1" }, list(10, "ashy", "WTS Raikou ex $5, Mew $5, Eevee $2")] }; };
const st = id => T.listings.find(l => l.id === id).status, post = id => T.listings.find(l => l.id === id).post_url;
const gone = (...ms) => call({ gone: ms.map(m => ({ c: C, m })) });

reset(); let [, r] = await call({ live: true });
ok("text lists are watched too", r.live.map(x => x.m).sort().join() === "10,20,30", r);
ok("only photo posts are read again when edited", r.live.find(x => x.m === 20).at && !r.live.find(x => x.m === 10).at, r);
[, r] = await gone(10); ok("deleted list: its cards come down, others stay", r.removed === 3 && [1, 2, 5].every(i => st(i) === "sold") && st(3) === "active" && st(4) === "active", r);
reset(); [, r] = await gone(20); ok("deleted photo post, as before", r.removed === 1 && st(3) === "sold" && st(1) === "active", r);

reset(); T.import_settings.push(list(12, "Ashy", "bump! RAIKOU EX $5 / Eevee $2"));
[, r] = await gone(10); ok("bumped list: cards still in it stay up", r.moved === 2 && st(1) === "active" && post(1) === url(12) && st(5) === "active", r);
ok("the one no longer in it comes down", r.removed === 1 && st(2) === "sold");
[, r] = await gone(12); ok("then the newer copy is deleted too", r.removed === 2 && st(1) === "sold", r);
reset(); T.import_settings.push(list(12, "Ashy", "Raikou ex Mew Eevee")); [, r] = await gone(10, 12); ok("both copies deleted at once", r.removed === 3 && !r.moved, r);
reset(); T.import_settings.push(list(12, "bo", "Raikou ex Mew Eevee"), list(9, "ashy", "Raikou ex Mew Eevee")); [, r] = await gone(10); ok("someone else's list, or an older one, doesn't count", r.removed === 3, r);
reset(); T.import_settings.push(list(12, "ashy", "Raikou ex $4")); T.listings.push(card(6, "Raikou ex", 12, { price: 4 })); [, r] = await gone(10); ok("already listed again from the newer copy", st(1) === "sold" && st(6) === "active" && r.removed === 3, r);
reset(); T.listings = [card(1, "Mewtwo", 10), card(2, "Umbreon ex", 10, { card_number: "217/187" })]; T.import_settings = [list(10, "ashy", "Mewtwo, Umbreon 217"), list(12, "ashy", "Umbreon #217, mew")]; [, r] = await gone(10); ok("whole names, or name and number", st(1) === "sold" && st(2) === "active", r);
reset(); T.listings = [card(1, "Hisuian Zoroark", 10)]; T.import_settings = [list(10, "ashy", "H-Zoro $3"), list(12, "ashy", "H-Zoro $3")]; [, r] = await gone(10); ok("a card written some other way stays while a newer copy is up", st(1) === "active" && r.moved === 1, r);
reset(); broken = "import_settings"; [st0, r] = await gone(10); ok("can't read the lists: nothing comes down", st0 === 500 && st(1) === "active", r);
reset(); T.listings = [card(1, "Mew", 10, { post_url: null })]; [, r] = await call({ live: true }); ok("no known post: left alone", !r.live.length, r);
// photo posts posted again
const see = (card_name, more = {}) => ({ photo: 1, card_name, price: 5, confidence: 0.9, where: card_name + Math.random(), slab: "no", crossed_out: false, ...more });
const pic = m => [`https://x/photos/tgphoto/ashy/${C}-${m}-0.jpg`], photoCards = () => { reset(); T.listings = [card(1, "Raikou ex", 20, { seller_id: "s1", photos: pic(20) }), card(2, "Mew", 20, { seller_id: "s1", photos: pic(20) }), card(3, "Umbreon ex", 20, { seller_id: "s1", card_number: "217/187", photos: pic(20) }), card(4, "Raikou ex", 21, { source_name: "@Bo", photos: pic(21) })]; };
const read = (m, cards, more = {}) => { sees = cards; return call({ post: { chat_id: C, msg_id: m, username: "Ashy", chat_title: "g", images: ["A".repeat(1200)], ...more } }); };
photoCards(); [, r] = await read(25, [see("Raikou ex"), see("Mew", { crossed_out: true }), see("Umbreon", { number: "217", confidence: 0.5 })]);
ok("posted again: the cards follow the new post", r.verdict === "0 new (already listed)" && post(1) === url(25) && post(3) === url(25), r);
ok("not the crossed-out one, or someone else's", post(2) === url(20) && post(4) === url(21));
[, r] = await call({ live: true }); ok("the new post is watched", r.live.map(x => x.m).sort().join() === "20,21,25" && r.live.find(x => x.m === 25).at, r);
[, r] = await gone(20); ok("old copy deleted: only the crossed-out card comes down", r.removed === 1 && st(1) === "active" && st(2) === "sold" && st(3) === "active", r);
[, r] = await gone(25); ok("new copy deleted too", r.removed === 2 && st(1) === "sold", r);
photoCards(); await read(15, [see("Raikou ex")]); ok("an older post read later changes nothing", post(1) === url(20));
photoCards(); await read(25, [see("Raikou ex")], { chat_id: -1001 }); ok("nor does another group", post(1) === url(20));
photoCards(); await read(25, [see("Raikou ex", { price: 6 }), see("Umbreon ex", { number: "161" })]); ok("another price or number is another card", post(1) === url(20) && post(3) === url(20), [post(1), post(3)]);
photoCards(); [, r] = await read(25, [see("Raikou ex", { confidence: 0.4 })]); ok("nothing sure enough to list: still follows", /^0 listed/.test(r.verdict) && post(1) === url(25), r);
photoCards(); await read(25, [see("Raikou ex")], { dry: true }); ok("a dry run changes nothing", post(1) === url(20));
photoCards(); await read(25, [see("Raikou ex")]); await read(25, [see("Raikou ex", { crossed_out: true })], { recheck: true }); ok("crossed out in the new copy", st(1) === "sold" && st(4) === "active");
var st0;
console.log(`${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
