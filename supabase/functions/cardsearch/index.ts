// Card catalogue search + price lookup for the price checker, backed by TCGdex (free, no key, many languages).
//  {q, lang?}    -> up to 80 cards by name: id, name, number, image (when the catalogue has one)
//  {price, lang?} or {ext}  -> one card's TCGplayer (USD) and Cardmarket (EUR) prices, cached for 12 hours.
//     ext is our own card id: "me06-136" (English), "jp/M6-108" (Japanese), "cn/..." (Chinese).
// Public (the price checker page calls it). Reads only; stores nothing about the visitor.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-hook-secret", "Content-Type": "application/json" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: CORS });
const LANGS = new Set(["en", "ja", "zh-tw", "zh-cn"]);
const API = "https://api.tcgdex.net/v2";
const get = async (path: string) => { const r = await fetch(API + path, { signal: AbortSignal.timeout(15000) }); if (r.status === 404) throw new Error("404"); if (!r.ok) throw new Error(`TCGdex ${r.status}`); return r.json(); };
const round = (n: unknown) => typeof n === "number" ? Math.round(n * 100) / 100 : null;

// Our English ids come from pokemontcg.io (me2pt5-136, sv3pt5-25, zsv10pt5-34); TCGdex spells the same sets me02.5, sv03.5, sv10.5b.
function enCandidates(id: string): string[] {
  const m = id.match(/^(.+)-([^-]+)$/); if (!m) return [id];
  let s = m[1]; const num = m[2];
  if (/^zsv10pt5$/.test(s)) s = "sv10.5b"; else if (/^rsv10pt5$/.test(s)) s = "sv10.5w";
  else { s = s.replace(/pt5$/, ".5").replace(/^(sv|me)(\d)(?=\D|$)/, "$10$2"); }
  const pad = /^\d+$/.test(num) ? num.padStart(3, "0") : num;
  return [...new Set([`${s}-${num}`, `${s}-${pad}`, id])];
}

// Set names, so a search like "raikou shining legends" works and each result can say which set it is from.
const SETS = new Map<string, { at: number; m: Map<string, string> }>();
async function setNames(lang: string) {
  const c = SETS.get(lang); if (c && Date.now() - c.at < 864e5) return c.m;
  const l = await get(`/${lang}/sets`).catch(() => null);
  if (!Array.isArray(l)) return c?.m || new Map<string, string>();
  const m = new Map<string, string>(l.map((x: any) => [String(x.id), String(x.name)])); SETS.set(lang, { at: Date.now(), m }); return m;
}
const setOf = (id: string) => id.replace(/-[^-]+$/, "");
const EXTRA = new Set(["holo", "rare", "reverse", "card", "sir", "sar", "ar", "sr", "ur"]);   // rarity words are never part of a set name
// TCGdex has no picture for some older English sets; pokemontcg.io usually does (Sun & Moon sets drop the dot: sm3.5 -> sm35).
const fallbackImage = (lang: string, id: string, num: string) => lang === "en" && /^sm\d+(\.5)?$/.test(setOf(id)) && /^\d+$/.test(num) ? `https://images.pokemontcg.io/${setOf(id).replace(".", "")}/${Number(num)}.png` : null;

// TCGdex card -> the small shape the page uses.
function shape(c: any) {
  const t = c.pricing?.tcgplayer, cm = c.pricing?.cardmarket, tcg: Record<string, unknown> = {};
  let pid: number | null = null;
  if (t) for (const [k, v] of Object.entries(t) as [string, any][]) if (v && typeof v === "object" && v.marketPrice != null) { tcg[k] = { market: round(v.marketPrice), low: round(v.lowPrice), mid: round(v.midPrice), high: round(v.highPrice) }; pid = pid ?? v.productId ?? null; }
  return { id: c.id, name: c.name, num: c.localId, rarity: c.rarity ?? null, set: c.set?.name ?? null, image: c.image ? c.image + "/high.webp" : null,
    tcg: Object.keys(tcg).length ? tcg : null, cm: cm && (cm.trend != null || cm.avg != null) ? { trend: round(cm.trend), avg: round(cm.avg), low: round(cm.low), avg30: round(cm.avg30) } : null,
    url: pid ? `https://www.tcgplayer.com/product/${pid}` : null };
}

async function lookup(lang: string, ids: string[]) {
  for (const id of ids) {
    const key = `${lang}/${id}`;
    const { data: hit } = await admin.from("tcgdex_cache").select("data,updated_at").eq("id", key).maybeSingle();
    if (hit && Date.now() - new Date(hit.updated_at).getTime() < 12 * 36e5) return hit.data;
    try {
      const out = shape(await get(`/${lang}/cards/${encodeURIComponent(id)}`));
      await admin.from("tcgdex_cache").upsert({ id: key, data: out, updated_at: new Date().toISOString() });
      return out;
    } catch (e) { if ((e as Error).message !== "404") throw e; }
  }
  return { error: "not found" };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  const b = await req.json().catch(() => ({}));
  let lang = LANGS.has(b.lang) ? b.lang : "en";
  try {
    if (b.raw) {   // debugging aid for the owner: needs the hook secret
      const { data } = await admin.rpc("agent_hook_ok", { s: req.headers.get("x-hook-secret") || "" });
      if (data !== true) return json({ error: "no" }, 401);
      const r = await fetch(API + String(b.raw), { signal: AbortSignal.timeout(15000) });
      return json({ status: r.status, body: (await r.text()).slice(0, 3000) });
    }
    if (b.q) {
      const q = String(b.q).trim().slice(0, 60); if (q.length < 2) return json({ cards: [] });
      // Words like "mega evo" or "scarlet violet" name a series, not part of the card name: use them to rank, never to exclude.
      const SERIES: [string, RegExp][] = [["mega", /^me\d/i], ["evolution", /^me\d/i], ["scarlet", /^(z|r)?sv/i], ["violet", /^(z|r)?sv/i], ["sv", /^(z|r)?sv/i],
        ["sword", /^(swsh|cel25)/i], ["shield", /^(swsh|cel25)/i], ["swsh", /^(swsh|cel25)/i], ["sun", /^sm/i], ["moon", /^sm/i], ["sm", /^sm/i], ["xy", /^xy/i],
        ["black", /^(bw|sv11b)/i], ["white", /^(bw|sv11w)/i], ["bw", /^bw/i], ["diamond", /^(dp|pl)/i], ["pearl", /^(dp|pl)/i], ["dp", /^dp/i], ["neo", /^neo/i]];
      const words = q.toLowerCase().split(/\s+/).filter(Boolean); let ser: RegExp | null = null; const nameWords: string[] = [];
      for (const w of words) { const hit = SERIES.find(([k]) => w === k || (w.length >= 3 && k.startsWith(w) && k !== "sv")); if (hit && words.length > 1) ser = ser || hit[1]; else nameWords.push(w); }
      if (!nameWords.length) nameWords.push(...words);
      const norm = (x: string) => x.toLowerCase().replace(/[^a-z0-9\u3040-\u30ff\u4e00-\u9fff]+/g, " ");
      const POCKET = /^(?:[AB]\d+[a-z]?|P-[AB])-/i;   // Pokémon TCG Pocket (phone game) cards cannot be bought, so leave them out
      const sets = await setNames(lang);
      const fetchName = async (k: string) => { const l = await get(`/${lang}/cards?name=${encodeURIComponent(k)}`).catch(() => []); return (Array.isArray(l) ? l : []).filter((c: any) => !POCKET.test(String(c.id)) && !String(c.image || "").includes("/tcgp/")); };
      const inName = (c: any, w: string) => norm(String(c.name)).includes(norm(w).trim());
      // first the whole query as a card name; only if that finds nothing, let the other words name the set or the number
      const byLength = [...nameWords].sort((x, y) => y.length - x.length);
      let found = (await fetchName(byLength[0])).filter((c: any) => nameWords.every(w => inName(c, w)));
      if (!found.length && nameWords.length > 1) {
        const rest = nameWords.filter(w => !EXTRA.has(w));
        const fits = (c: any, w: string) => { const sn = " " + norm(sets.get(setOf(String(c.id))) || ""); return inName(c, w) || String(c.num ?? c.localId).replace(/^0+/, "").toLowerCase() === w.replace(/^0+/, "") || (w.length >= 3 && sn.includes(" " + w)) || (w.length >= 5 && sn.includes(" " + w.slice(0, 4))); };   // first four letters: "shinning" still finds Shining
        for (const k of byLength.filter(w => !/^\d+$/.test(w) && !EXTRA.has(w)).slice(0, 4)) {
          found = (await fetchName(k)).map((c: any) => ({ ...c, num: c.localId })).filter((c: any) => rest.every(w => fits(c, w)));
          if (found.length) break;
        }
      }
      const all = found.map((c: any) => ({ id: c.id, name: c.name, num: c.localId, set: sets.get(setOf(String(c.id))) || null,
        image: c.image ? c.image + "/high.webp" : fallbackImage(lang, String(c.id), String(c.localId)), ser: ser ? ser.test(String(c.id)) : false }));
      // series matches first, then cards with a picture, then the rest; the page fills in a missing picture when a card is opened
      const rank = (c: any) => (c.ser ? 0 : 2) + (c.image ? 0 : 1);
      all.sort((x: any, y: any) => rank(x) - rank(y));
      return json({ cards: all.slice(0, 80).map(({ ser: _s, ...c }: any) => c), total: all.length, series: !!ser });
    }
    let id = b.price ? String(b.price) : "", ids: string[] = [];
    if (b.ext) {
      id = String(b.ext);
      if (id.startsWith("jp/")) { lang = "ja"; id = id.slice(3); } else if (id.startsWith("cn/")) { lang = "zh-cn"; id = id.slice(3); }
    }
    if (id) {
      id = id.slice(0, 40); if (!/^[A-Za-z0-9._-]+$/.test(id)) return json({ error: "bad id" }, 400);
      ids = b.ext && lang === "en" ? enCandidates(id) : [id];
      let out = await lookup(lang, ids);
      if (out.error && lang === "zh-cn") out = await lookup("zh-tw", ids);
      return json(out);
    }
    return json({ error: "need q, price or ext" }, 400);
  } catch (e) { return json({ error: String((e as Error).message).slice(0, 120) }, 502); }
});

