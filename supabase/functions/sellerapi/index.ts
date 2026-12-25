// A door for sellers' own stock software (ListAllNow first): put cards up, keep price and count right, take them down, and see and answer offers.
// One address, POST only. The key the seller made under My profile goes in "Authorization: Bearer jm_...", and says who they are.
//   { do: "hello" }                                   who this key belongs to, and whether they can list right now
//   { do: "put", cards: [{ ref, name, set, set_code, number, lang, condition, finish, cents, qty, notes, catalogue, photos: [{ id, url }] }] }   1 to 20
//   { do: "drop", cards: [{ ref, why: "sold" | "held" | "off", cents }] }                                                                     1 to 200
//                                                    "sold" only for a card sold through this site, with what it really went for: it goes into the price history
//   { do: "news", since }                             what the seller or a moderator did here, and offers
//   { do: "prices", cards: [{ ref, name, set, number, lang, condition, finish, catalogue }] }                                                 1 to 100
//                                                    what others ask for the same card now, and what it sold for here in the last half year
//   { do: "answer", offer, say: "accepted" | "declined" | "countered", cents }
//   { do: "forget", refs }   { do: "bye", hide }
// ref is the app's own id for a card. catalogue is the card in TCGdex, like "en/sv03.5/199", so nothing has to be guessed.
// Everything is decided in the database (supabase/seller_apps.sql), acting as the seller, so mutes, limits and the content checks still apply.
// Deploy with JWT verification off: the key is the login. No browser needs this, so there are no CORS headers.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import { matchCard } from "../_shared/cardmatch.ts";

const URL_ = Deno.env.get("SUPABASE_URL")!, SITE = "https://janksmarket.sg";
const admin = createClient(URL_, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
// The only place photos are ever fetched from: where ListAllNow keeps its shops' own pictures.
const PHOTOS = Deno.env.get("LISTALLNOW_PHOTOS") || "https://hpsnutunyfkheansbzib.supabase.co/storage/v1/object/sign/card-photos/";
const DEX = "https://api.tcgdex.net/v2", STANDARD = ["H", "I", "J"], SUP: Record<string, string> = { Pokemon: "Pokémon", Trainer: "Trainer", Energy: "Energy" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
const no = (why: string, message: string, status = 400) => json({ ok: false, why, message }, status);

type Photo = { id: string; url: string };
type Card = { ref: string; name: string; set: string; set_code: string; number: string; lang: string; condition: string; finish: string; cents: number; qty: number; notes: string; catalogue: string; photos: Photo[] };
const text = (v: unknown, most: number) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, most) : "");
const tidy = (c: Record<string, unknown>): Card => ({
  ref: text(c?.ref, 64), name: text(c?.name, 120), set: text(c?.set, 80), set_code: text(c?.set_code, 12), number: text(c?.number, 16), lang: ["EN", "JP", "CN", "KR"].includes(c?.lang as string) ? c.lang as string : "OTHER",
  condition: text(c?.condition, 4), finish: text(c?.finish, 30), cents: Number.isInteger(c?.cents) ? c.cents as number : 0, qty: Number.isInteger(c?.qty) ? c.qty as number : 0, notes: text(c?.notes, 300), catalogue: text(c?.catalogue, 60),
  photos: (Array.isArray(c?.photos) ? c.photos : []).slice(0, 4).map((p: Record<string, unknown>) => ({ id: text(p?.id, 80), url: typeof p?.url === "string" ? p.url : "" })).filter((p: Photo) => p.id && p.url) });
const bare = (n: unknown) => String(n ?? "").split("/")[0].trim().replace(/^0+(?=\d)/, "");
const plain = (s: string) => s.toLowerCase().normalize("NFD").replace(/[^a-z0-9]/g, "");

// What a new card is, from the card databases, so it gets the right picture, set and links to the price checker like any other listing.
async function facts(c: Card): Promise<Record<string, unknown>> {
  const typed = { name: c.name, set_name: c.set, set_code: c.set_code, number: bare(c.number), lang: c.lang };
  const m = /^(en|ja)\/([A-Za-z0-9.-]{1,16})\/([A-Za-z0-9]{1,8})$/.exec(c.catalogue);
  if (m) try {
    const r = await fetch(`${DEX}/${m[1]}/cards/${encodeURIComponent(`${m[2]}-${m[3]}`)}`, { signal: AbortSignal.timeout(8000) });
    const b = r.ok ? await r.json() : null;
    if (b?.id && b.name) {
      const mark = /^[A-Z]$/.test(b.regulationMark || "") ? b.regulationMark : null, supertype = SUP[b.category] || null, number = bare(b.localId);
      const more = { number, image: b.image ? `${b.image}/low.webp` : null, supertype, mark, playable: STANDARD.includes(mark) || (supertype === "Energy" && b.energyType === "Normal") };
      // Japanese cards keep the English name the seller uses, because that's what buyers here search for.
      if (m[1] === "ja") return { ...typed, ...more, set_code: m[2], ext: `jp/${m[2]}-${number}`, lang: "JP" };
      // "Charizard ex (jumbo)" says more than "Charizard ex", so a longer name of the same card is kept.
      return { ...typed, ...more, name: plain(c.name).startsWith(plain(b.name)) ? c.name : b.name, set_name: b.set?.name || c.set, ext: b.id, lang: "EN" };
    }
  } catch { /* look it up by name instead */ }
  const out: Record<string, any> = { card_name: c.name, number: c.number, set_hint: c.set, set_code: c.set_code, lang: c.lang };
  if (c.number && ["EN", "JP", "CN"].includes(c.lang)) await matchCard(out);
  const b = out.match;
  // Nothing sure: it goes up as typed, and the site's usual check looks at it.
  return b ? { ...typed, name: c.lang === "EN" && !plain(c.name).startsWith(plain(b.name)) ? b.name : c.name, set_name: b.set_name || c.set, set_code: b.set_code || c.set_code, number: b.number, image: b.image || null, ext: b.id,
    supertype: b.supertype || null, mark: b.regulationMark || null, playable: STANDARD.includes(b.regulationMark) } : typed;
}

// Copies one of the seller's own photos into our storage, so the listing keeps its picture whatever happens over there.
async function keep(user: string, ref: string, p: Photo): Promise<Photo | null> {
  try {
    if (!new URL(p.url).href.startsWith(PHOTOS)) return null;
    const r = await fetch(p.url, { redirect: "error", signal: AbortSignal.timeout(15000) });
    if (!r.ok || Number(r.headers.get("content-length") || 0) > 1048576) return null;
    const b = new Uint8Array(await r.arrayBuffer()), is = (at: number, ...x: number[]) => x.every((v, i) => b[at + i] === v);
    const kind = is(0, 0xff, 0xd8, 0xff) ? "jpg" : is(0, 0x89, 0x50, 0x4e, 0x47) ? "png" : is(0, 0x52, 0x49, 0x46, 0x46) && is(8, 0x57, 0x45, 0x42, 0x50) ? "webp" : null;
    if (!kind || b.length > 1048576) return null;   // the photo store takes up to 1 MB
    const name = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${ref}|${p.id}`)))].slice(0, 12).map(x => x.toString(16).padStart(2, "0")).join("");
    const path = `${user}/app-${name}.${kind}`, { error } = await admin.storage.from("photos").upload(path, b, { contentType: kind === "jpg" ? "image/jpeg" : `image/${kind}`, upsert: true });
    return error ? null : { id: p.id, url: `${URL_}/storage/v1/object/public/photos/${path}` };
  } catch { return null; }
}
async function pool<T>(xs: T[], n: number, f: (x: T) => Promise<void>) { let i = 0; await Promise.all(Array.from({ length: n }, async () => { while (i < xs.length) await f(xs[i++]); })); }

type Reply = { ok: boolean; why?: string; message?: string; [k: string]: unknown };
Deno.serve(async (req) => {
  if (req.method !== "POST") return no("method", "This address is for sellers' own software. See My profile on janksmarket.sg.", 405);
  const key = /^Bearer (jm_[A-Za-z0-9_-]{43})$/.exec(req.headers.get("authorization") || "")?.[1];
  if (!key) return no("key", "That isn't a Janks Market key. Make one on janksmarket.sg, under My profile.", 401);
  let b: Record<string, any>;
  try { const t = await req.text(); if (t.length > 300_000) return no("size", "That's too much at once.", 413); b = JSON.parse(t); if (!b || typeof b !== "object") throw 0; } catch { return no("body", "That message couldn't be read."); }
  const ask = async (what: string, data: unknown = {}): Promise<Reply> => {
    const { data: r, error } = await admin.rpc("seller_app", { p_key: key, p_do: what, p_data: data });
    if (error) throw new Error(`${what}: ${error.code || ""} ${error.message}`);
    return r;
  };
  const say = (r: Reply) => json(r, r.ok ? 200 : r.why === "key" ? 401 : r.why === "slow" ? 429 : 400);
  try {
    switch (b.do) {
      case "hello": { const r = await ask("hello"); if (r.ok) r.page = SITE + r.page; return say(r); }
      case "put": {
        const cards = (Array.isArray(b.cards) ? b.cards : []).map(tidy);
        if (!cards.length || cards.length > 20) return no("count", "Send 1 to 20 cards at a time.");
        const named = cards.map((c: Card) => ({ ...c, what: [c.lang, c.name, c.set, c.number, c.catalogue].join("|") }));
        const look = await ask("look", { cards: named.map((c: any) => ({ ref: c.ref, what: c.what, photos: c.photos.map((p: Photo) => p.id) })) });
        if (!look.ok) return say(look);
        const fresh = new Set(look.fresh as string[]), pics = new Set(look.photos as string[]), short = new Set<string>();
        const ready: Record<string, unknown>[] = named.map((c: any) => ({ ref: c.ref, what: c.what, condition: c.condition, finish: c.finish, cents: c.cents, qty: c.qty, notes: c.notes }));
        await pool(named.map((c: any, i: number) => ({ c, to: ready[i] })), 5, async ({ c, to }) => {
          await Promise.all([
            fresh.has(c.ref) && c.name ? facts(c).then(f => { to.facts = f; }) : null,
            pics.has(c.ref) ? Promise.all(c.photos.map((p: Photo) => keep(look.user as string, c.ref, p))).then(got => { const kept = got.filter(Boolean); if (kept.length < c.photos.length) short.add(c.ref); if (kept.length || !c.photos.length) to.photos = kept; }) : null]);
        });
        const r = await ask("put", { cards: ready });
        if (!r.ok) return say(r);
        // Photos the app has replaced aren't needed any more.
        const mark = "/storage/v1/object/public/photos/", old = (r.old as string[]).filter(u => u.includes(mark)).map(u => u.slice(u.indexOf(mark) + mark.length));
        if (old.length) await admin.storage.from("photos").remove(old).then(() => {}, () => {});
        delete r.old;
        r.cards = (r.cards as any[]).map(c => ({ ...c, ...(c.id && { url: `${SITE}/?l=${c.id}` }), ...(short.has(c.ref) && c.state !== "refused" && { photo: "missing" }) }));
        return say(r);
      }
      case "drop": {
        const cards = (Array.isArray(b.cards) ? b.cards : []).map((c: any) => ({ ref: text(c?.ref, 64), why: c?.why === "sold" ? "sold" : "held", cents: Number.isInteger(c?.cents) ? c.cents : null }));
        return cards.length && cards.length <= 200 ? say(await ask("drop", { cards })) : no("count", "Send 1 to 200 cards at a time.");
      }
      case "news": { const at = typeof b.since === "string" ? Date.parse(b.since) : NaN; return say(await ask("news", Number.isNaN(at) ? {} : { since: new Date(at).toISOString() })); }
      case "prices": {
        const cards = (Array.isArray(b.cards) ? b.cards : []).map(tidy).map((c: Card) => { const m = /^(en|ja)\/([A-Za-z0-9.-]{1,16})\/([A-Za-z0-9]{1,8})$/.exec(c.catalogue); return { ref: c.ref, name: c.name, set: c.set, number: bare(c.number), lang: c.lang, condition: c.condition, finish: c.finish || "Normal", ext: m ? `${m[1] === "ja" ? "jp/" : ""}${m[2]}-${m[3]}` : null }; });
        return cards.length && cards.length <= 100 ? say(await ask("prices", { cards })) : no("count", "Ask about 1 to 100 cards at a time.");
      }
      case "answer": return Number.isSafeInteger(b.offer) && (b.cents == null || Number.isInteger(b.cents)) ? say(await ask("answer", { offer: b.offer, say: text(b.say, 20), cents: b.cents ?? null })) : no("offer", "Which offer?");
      case "forget": return say(await ask("forget", { refs: (Array.isArray(b.refs) ? b.refs : []).slice(0, 500).map((r: unknown) => text(r, 64)) }));
      case "bye": return say(await ask("bye", { hide: b.hide === true }));
      default: return no("do", "That isn't something an app can do here.");
    }
  } catch (e) {
    console.error("sellerapi", String((e as Error).message || e).slice(0, 300));   // never the key
    return no("down", "Janks Market couldn't do that just now. Try again in a minute.", 503);
  }
});
