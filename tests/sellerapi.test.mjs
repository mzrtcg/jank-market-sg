// Run:  node tests/sellerapi.test.mjs   (Node 22.18+ reads the .ts files directly)
// The door for sellers' own software (functions/sellerapi), against a made-up database and photo store. No network.
// What the database itself decides (whose card, mutes, prices) lives in supabase/seller_apps.sql.
import { registerHooks } from "node:module";
const js = src => ({ url: "data:text/javascript," + encodeURIComponent(src), shortCircuit: true });
registerHooks({ resolve(spec, ctx, next) { return spec.startsWith("jsr:") ? js("") : spec.startsWith("npm:@supabase") ? js("export const createClient = () => globalThis.__db;") : next(spec, ctx); } });

let pass = 0, fail = 0, asked = [], stored = [], removed = [], fetched = [], reply = {}, broken = false, logged = [], handler;
const ok = (label, c, got) => { c ? pass++ : fail++; if (!c) console.log(`FAIL ${label}`, JSON.stringify(got)); };
const KEY = "jm_" + "k".repeat(43), PIC = "https://shop.example/pics/";
globalThis.__db = {
  rpc: async (n, a) => { asked.push({ n, ...a }); return broken ? { data: null, error: { code: "XX000", message: "down" } } : { data: reply[a.p_do] ?? { ok: true }, error: null }; },
  storage: { from: b => ({ upload: async (path, bytes, o) => { stored.push({ b, path, size: bytes.length, ...o }); return { error: null }; }, remove: async p => { removed.push(...p); return { error: null }; } }) } };
const jpg = n => new Uint8Array([0xff, 0xd8, 0xff, 0xe0, ...new Uint8Array(n)]), DEX = {
  "en/cards/sv03.5-199": { id: "sv03.5-199", localId: "199", name: "Charizard ex", category: "Pokemon", regulationMark: "G", image: "https://assets.tcgdex.net/en/sv/sv03.5/199", set: { name: "151" } },
  "en/cards/sve-001": { id: "sve-001", localId: "001", name: "Grass Energy", category: "Energy", energyType: "Normal", image: "https://assets.tcgdex.net/en/sv/sve/001", set: { name: "Scarlet & Violet Energies" } },
  "ja/cards/S12a-218": { id: "S12a-218", localId: "218", name: "アルセウスVSTAR", category: "Pokemon", regulationMark: "F", image: "https://assets.tcgdex.net/ja/S/S12a/218", set: { name: "VSTARユニバース" } } };
globalThis.fetch = async (u, o) => { u = String(u); fetched.push(u);
  if (u.startsWith("https://api.tcgdex.net/v2/")) { const d = DEX[decodeURIComponent(u.slice(26))]; return d ? Response.json(d) : u.includes("?") ? Response.json([]) : new Response("no", { status: 404 }); }
  if (u.includes("pokemontcg.io")) return Response.json({ data: [] });
  if (u.startsWith(PIC)) { if (u.includes("moved")) { if (o.redirect === "error") throw new TypeError("redirected"); } return u.includes("page") ? new Response("<html>") : new Response(jpg(u.includes("big") ? 1100000 : 500)); }
  throw new Error("unexpected address " + u); };
globalThis.Deno = { env: { get: k => ({ SUPABASE_URL: "https://db.example", SUPABASE_SERVICE_ROLE_KEY: "k", LISTALLNOW_PHOTOS: PIC })[k] }, serve: h => { handler = h; } };
console.error = (...a) => logged.push(a.join(" "));
await import("../supabase/functions/sellerapi/index.ts");
const send = async (body, key = `Bearer ${KEY}`, method = "POST") => { asked = []; stored = []; removed = []; fetched = [];
  const r = await handler(new Request("http://x/", { method, headers: key ? { authorization: key } : {}, ...(method === "POST" && { body: typeof body === "string" ? body : JSON.stringify(body) }) })); return { status: r.status, ...(await r.json()) }; };
const last = what => asked.findLast(a => a.p_do === what)?.p_data;
let r;

// who gets in
r = await send(undefined, `Bearer ${KEY}`, "GET"); ok("only POST", r.status === 405, r);
for (const k of [null, "Bearer x", KEY, `Bearer ${KEY}x`, "Bearer eyJhbGciOi.x.y"]) { r = await send({ do: "hello" }, k); ok(`"${k}" isn't a key`, r.status === 401 && !asked.length, r); }
r = await send("{oops"); ok("junk", r.status === 400 && !asked.length, r); r = await send({ do: "delete everything" }); ok("unknown job", r.status === 400 && !asked.length, r);
r = await send("{\"do\":\"put\",\"cards\":\"" + "x".repeat(300001) + "\"}"); ok("far too much", r.status === 413, r);
reply = { hello: { ok: true, name: "Kai", page: "/seller/?id=1" } }; r = await send({ do: "hello" }); ok("hello, with a whole link", r.ok && r.page === "https://janksmarket.sg/seller/?id=1" && asked[0].p_key === KEY, r);
reply = { hello: { ok: false, why: "key", message: "old" } }; r = await send({ do: "hello" }); ok("an old key is a 401", r.status === 401, r);
reply = { hello: { ok: false, why: "slow", message: "wait" } }; r = await send({ do: "hello" }); ok("too fast is a 429", r.status === 429, r);

// putting cards up
const card = more => ({ ref: "a", name: "Charizard ex", set: "151", number: "199/165", lang: "EN", condition: "NM", finish: "Holo", cents: 11800, qty: 1, notes: "", catalogue: "en/sv03.5/199", photos: [], ...more });
const put = async (c, look = {}) => { reply = { look: { ok: true, user: "u1", fresh: [c.ref], photos: c.photos?.length ? [c.ref] : [], ...look }, put: { ok: true, old: [], cards: [{ ref: c.ref, id: 7, state: "up" }] } }; const got = await send({ do: "put", cards: [c] }); return { got, sent: last("put")?.cards[0] }; };
let p = await put(card()); ok("the exact card, from its catalogue number", p.sent.facts.ext === "sv03.5-199" && p.sent.facts.number === "199" && p.sent.facts.image.endsWith("/199/low.webp") && p.sent.facts.supertype === "Pokémon" && p.sent.facts.playable === false, p);
ok("a link to the listing", p.got.cards[0].url === "https://janksmarket.sg/?l=7" && !("old" in p.got), p.got);
p = await put(card({ name: "Charizard ex (jumbo)" })); ok("a name that says more is kept", p.sent.facts.name === "Charizard ex (jumbo)", p.sent); p = await put(card({ name: "Lizard" })); ok("a name that doesn't fit gives way to the real one", p.sent.facts.name === "Charizard ex", p.sent);
p = await put(card({ name: "Arceus VSTAR", set: "VSTAR Universe", lang: "JP", catalogue: "ja/S12a/218" })); ok("Japanese cards keep the English name", p.sent.facts.name === "Arceus VSTAR" && p.sent.facts.ext === "jp/S12a-218" && p.sent.facts.set_code === "S12a", p.sent);
p = await put(card({ name: "Grass Energy", catalogue: "en/sve/001" })); ok("basic Energy is playable", p.sent.facts.playable === true, p.sent);
p = await put(card({ name: "Odd thing", catalogue: "../../x", number: "" })); ok("no such card: as typed, for the usual check", p.sent.facts.name === "Odd thing" && !p.sent.facts.ext && !fetched.length, p.sent);
p = await put(card(), { fresh: [] }); ok("a card that's already up isn't looked up again", !p.sent.facts && !fetched.length, p.sent);
p = await put(card({ cents: "11800", qty: 1.5, condition: "<b>", photos: "x" })); ok("odd values don't get through", p.sent.cents === 0 && p.sent.qty === 0 && p.sent.photos.length === 0, p.sent);
r = await send({ do: "put", cards: [] }); ok("nothing to put", r.status === 400 && !asked.length, r); r = await send({ do: "put", cards: Array(21).fill(card()) }); ok("too many", r.status === 400 && !asked.length, r);

// photos
p = await put(card({ photos: [{ id: "f", url: PIC + "f.jpg" }] })); ok("the seller's photo is copied to our own store", stored.length === 1 && /^u1\/app-[0-9a-f]{24}\.jpg$/.test(stored[0].path) && stored[0].upsert && p.sent.photos[0].url.startsWith("https://db.example/storage/v1/object/public/photos/u1/app-") && p.sent.photos[0].id === "f", { stored, p });
for (const [what, url] of [["another site", "https://evil.example/pics/f.jpg"], ["a look-alike", "https://shop.example.evil.example/pics/f.jpg"], ["another folder", PIC + "../secret.jpg"], ["a moved one", PIC + "moved.jpg"], ["a web page", PIC + "page.jpg"], ["one that's too big", PIC + "big.jpg"], ["a file on the server", "file:///etc/passwd"]]) {
  p = await put(card({ photos: [{ id: "f", url }] })); ok(`${what} isn't copied, and we say so`, !stored.length && p.sent.photos === undefined && p.got.cards[0].photo === "missing", { stored, p }); }
ok("and other sites are never even asked", !fetched.some(u => u.includes("evil")), fetched);
reply.put = { ok: true, old: ["https://db.example/storage/v1/object/public/photos/u1/app-old.jpg"], cards: [{ ref: "a", id: 7, state: "up" }] }; r = await send({ do: "put", cards: [card()] }); ok("replaced photos are cleared out", removed[0] === "u1/app-old.jpg" && !("old" in r), { removed, r });

// the rest
reply = {}; await send({ do: "drop", cards: [{ ref: "a", why: "sold", cents: 1100 }, { ref: "b", why: "gone fishing", cents: "1" }] }); ok("taking down", last("drop").cards[0].why === "sold" && last("drop").cards[0].cents === 1100 && last("drop").cards[1].why === "held" && last("drop").cards[1].cents === null, last("drop"));
await send({ do: "prices", cards: [{ ref: "a", name: "Mew", number: "193/165", lang: "EN", condition: "NM", catalogue: "en/sv03.5/193" }, { ref: "b", name: "Mew", number: "201", lang: "JP", condition: "NM", finish: "Reverse Holo", catalogue: "ja/SV2a/201" }, { ref: "c", name: "Mew", catalogue: "../x" }] });
ok("asking for prices", last("prices").cards[0].ext === "sv03.5-193" && last("prices").cards[0].number === "193" && last("prices").cards[0].finish === "Normal" && last("prices").cards[1].ext === "jp/SV2a-201" && last("prices").cards[2].ext === null, last("prices")); r = await send({ do: "prices", cards: [] }); ok("prices of nothing", r.status === 400, r);
await send({ do: "news", since: "2026-12-26T00:00:00Z" }); ok("news since", last("news").since === "2026-12-26T00:00:00.000Z"); await send({ do: "news", since: "yesterday'; drop table" }); ok("a date that isn't one is left out", !("since" in last("news")), last("news"));
await send({ do: "answer", offer: 5, say: "accepted", cents: 100 }); ok("answering", last("answer").offer === 5 && last("answer").cents === 100); r = await send({ do: "answer", offer: "5 or 1=1", say: "accepted" }); ok("only by number", r.status === 400 && !asked.length, r);
await send({ do: "bye" }); ok("leaving keeps the cards up unless told otherwise", last("bye").hide === false);
broken = true; r = await send({ do: "news" }); ok("when the database is down it says so, and keeps the reason to itself", r.status === 503 && !/XX000/.test(JSON.stringify(r)), r); ok("the key is never written to the log", logged.length > 0 && !logged.some(l => l.includes(KEY)), logged);
console.log(`${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
