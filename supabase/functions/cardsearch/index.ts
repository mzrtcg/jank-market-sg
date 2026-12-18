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
      const list = await get(`/${lang}/cards?name=${encodeURIComponent(q)}`).catch(() => []);
      const all = (Array.isArray(list) ? list : []).map((c: any) => ({ id: c.id, name: c.name, num: c.localId, image: c.image ? c.image + "/high.webp" : null }));
      // cards with a picture first, then the rest; the page fills in a missing picture when a card is opened
      return json({ cards: [...all.filter((c: any) => c.image), ...all.filter((c: any) => !c.image)].slice(0, 80), total: all.length });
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

