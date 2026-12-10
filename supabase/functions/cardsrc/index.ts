// Read-only card-data proxy for the Set completer. Browsers can't read limitlesstcg.com directly (no CORS),
// so this fetches a few kinds of public pages (limitlesstcg.com, the official TW card search, tcgcollector.com), parses them, and caches the result for a week:
//   ?jpindex=1      -> every Japanese set Limitless knows: [{ code, name (English), date, count }]
//   ?jpset=SV2a     -> one Japanese set's card list:       [{ num, name }]
//   ?twindex=1      -> every Traditional Chinese set on the official asia.pokemon-card.com/tw card search: [{ code, name, era }]
//   ?twset=M6a      -> that set's card pictures from the official site, in card-number order: [{ img }]
//   ?cnindex=1      -> every mainland (Simplified Chinese) set on tcgcollector.com: [{ tid, slug, name (English), code, date }]
//   ?cnset=11824&slug=30th-celebration -> that set's cards: [{ num, name (English), img }]
//   ?envar=sv08     -> English printings per card from TCGdex: [{ n: "1", v: ["normal","reverseHolofoil"] }]
// Nothing else is fetched; responses are small JSON and cached in public.src_cache (RLS on, no policies).
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const TTL_MS = 7 * 24 * 3600e3;
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, apikey, content-type", "Access-Control-Allow-Methods": "GET, OPTIONS" };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json", "Cache-Control": "public, max-age=86400" } });
const unesc = (s: string) => s.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/\s+/g, " ").trim();
const MON: Record<string, string> = { Jan: "01", Feb: "02", Mar: "03", Apr: "04", May: "05", Jun: "06", Jul: "07", Aug: "08", Sep: "09", Oct: "10", Nov: "11", Dec: "12" };

async function page(path: string, host = "https://limitlesstcg.com") {
  const r = await fetch(`${host}${path}`, { headers: { "User-Agent": "JankMarketSG set completer (open source; caches weekly)" } });
  if (!r.ok) throw new Error(`source ${r.status}`);
  return r.text();
}
function parseIndex(html: string) {
  const out: { code: string; name: string; date: string; count: number }[] = [];
  const rows = html.split("<tr>").slice(1);
  for (const row of rows) {
    const m = row.match(/href="\/cards\/jp\/([^"?\/]+)"><img[^>]*>\s*([^<]+?)\s*<span class="code annotation">/);
    if (!m) continue;
    const d = row.match(/>(\d{2}) (\w{3}) (\d{2})<\/a>/), c = row.match(/>(\d+) <span class="playability"/);
    out.push({ code: m[1], name: unesc(m[2]), date: d ? `20${d[3]}-${MON[d[2]] ?? "01"}-${d[1]}` : "", count: c ? +c[1] : 0 });
  }
  return out;
}
function parseSet(html: string, code: string) {
  const out: { num: string; name: string }[] = [], seen = new Set<string>();
  const re = new RegExp(`<a href="/cards/jp/${code.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/([^"]+)">([^<]+)</a></td>\\s*<td><a href="/cards/jp/[^"]+">([^<]+)</a>`, "g");
  for (const m of html.matchAll(re)) { if (seen.has(m[1])) continue; seen.add(m[1]); out.push({ num: m[1], name: unesc(m[3]) }); }
  return out;
}
const TW = "https://asia.pokemon-card.com";
const ERA: Record<string, string> = { "超級進化": "MEGA", "朱＆紫": "Scarlet & Violet", "劍＆盾": "Sword & Shield", "太陽＆月亮": "Sun & Moon" };
function parseTwIndex(html: string) {
  const out: { code: string; name: string; era: string }[] = [], seen = new Set<string>();
  for (const row of html.split('class="conditionRow"').slice(1)) {
    const lab = row.match(/class="conditionLabel">\s*([^<]+?)\s*</); const era = lab ? (ERA[lab[1].trim()] ?? lab[1].trim()) : "";
    for (const m of row.matchAll(/class="expansionCode" value="([^"]+)"[^>]*>\s*<label[^>]*>([^<]+)<\/label>/g)) {
      if (seen.has(m[1])) continue; seen.add(m[1]); out.push({ code: m[1], name: unesc(m[2]), era });
    }
  }
  return out;
}
async function twSet(code: string) {
  const path = (n: number) => `/tw/card-search/list/?pageNo=${n}&expansionCodes=${encodeURIComponent(code)}`;
  const imgs = (h: string) => [...h.matchAll(/data-original="(https:\/\/asia\.pokemon-card\.com\/tw\/card-img\/[^"]+)"/g)].map(m => ({ img: m[1] }));
  const out: { img: string }[] = [];
  // the pager only links a few pages ahead, so read 4 pages at a time until one comes back short (20 cards per page)
  for (let n = 1; n <= 40; n += 4) {
    const pages = await Promise.all([n, n + 1, n + 2, n + 3].map(k => page(path(k), TW).then(imgs).catch(() => [])));
    for (const pg of pages) { const fresh = pg.filter(c => !out.some(o => o.img === c.img)); out.push(...fresh); if (pg.length < 20 || !fresh.length) return out; }
  }
  return out;
}
const TC = "https://www.tcgcollector.com";
const MONS: Record<string, string> = { Jan: "01", Feb: "02", Mar: "03", Apr: "04", May: "05", Jun: "06", Jul: "07", Aug: "08", Sep: "09", Oct: "10", Nov: "11", Dec: "12" };
function parseCnIndex(html: string) {
  const out: { tid: string; slug: string; name: string; code: string; date: string }[] = [];
  for (const it of html.split('class="set-list-item set-search-result-item"').slice(1)) {
    const a = it.match(/href="\/sets\/(\d+)\/([a-z0-9-]+)[^"]*"\s*title="([^"]+)"/); if (!a) continue;
    const code = it.match(/class="set-list-item-code">\s*([^<\s]+)/), d = it.match(/release-date-entry">\s*(\w{3}) (\d{1,2}), (\d{4})/);
    out.push({ tid: a[1], slug: a[2], name: unesc(a[3]), code: code ? code[1] : "", date: d ? `${d[3]}-${MONS[d[1]] ?? "01"}-${d[2].padStart(2, "0")}` : "" });
  }
  return out;
}
function parseCnSet(html: string) {
  const out: { num: string; name: string; img: string }[] = [], seen = new Set<string>();
  for (const it of html.split('data-card-id="').slice(1)) {
    const t = it.match(/title="([^"]+)"/), img = it.match(/<img\s+src="(https:\/\/static\.tcgcollector\.com\/content\/images\/[^"]+\.(?:webp|png|jpg))"/);
    if (!t || !img) continue; const title = unesc(t[1]), m = title.match(/^(.*) \((.*?) ([A-Za-z]*\d+[A-Za-z]*)(?:\/[^)]*)?\)$/);
    if (!m || seen.has(m[3] + "|" + m[1])) continue; seen.add(m[3] + "|" + m[1]);   // card tiles only (each card's buttons repeat its id)
    out.push({ num: m[3], name: m[1], img: img[1] });
  }
  return out;
}
// English printings per card from TCGdex (normal / holo / reverse), for when pokemontcg.io is down.
// The set list has no variants, so each card's page is read (24 at a time) and the result cached like everything else.
const VKEY: Record<string, string> = { normal: "normal", holo: "holofoil", reverse: "reverseHolofoil" };
async function enVariants(dexSet: string) {
  const r = await fetch(`https://api.tcgdex.net/v2/en/sets/${encodeURIComponent(dexSet)}`); if (!r.ok) throw new Error(`tcgdex ${r.status}`);
  const ids: string[] = ((await r.json()).cards || []).map((c: { id: string }) => c.id), out: { n: string; v: string[] }[] = [];
  for (let i = 0; i < ids.length; i += 24) await Promise.all(ids.slice(i, i + 24).map(async id => {
    try { const c = await (await fetch(`https://api.tcgdex.net/v2/en/cards/${encodeURIComponent(id)}`)).json(), v = c.variants || {};
      const keys = v.firstEdition ? [v.holo ? "1stEditionHolofoil" : "1stEditionNormal"] : [];
      for (const k of ["normal", "holo", "reverse"]) if (v[k]) keys.push(VKEY[k]);
      out.push({ n: String(c.localId).replace(/^0+(?=\d)/, ""), v: keys }); } catch { /* skip */ } }));
  return out;
}
Deno.serve(async req => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  const u = new URL(req.url), set = u.searchParams.get("jpset"), idx = u.searchParams.get("jpindex"), twi = u.searchParams.get("twindex"), tws = u.searchParams.get("twset");
  const cni = u.searchParams.get("cnindex"), cns = u.searchParams.get("cnset"), slug = u.searchParams.get("slug") || "";
  const okCode = (c: string | null) => !!c && /^[A-Za-z0-9.+-]{1,12}$/.test(c);
  const env = u.searchParams.get("envar");
  const okCn = !!cns && /^\d{1,8}$/.test(cns) && /^[a-z0-9-]{1,120}$/.test(slug);
  if (!idx && !twi && !cni && !okCn && !okCode(set) && !okCode(tws) && !okCode(env)) return json({ error: "bad request" }, 400);
  const key = okCode(env) ? `en:var:${env}` : idx ? "jp:index" : twi ? "tw:index" : cni ? "cn:index" : okCn ? `cn:set:${cns}` : tws ? `tw:set:${tws}` : `jp:set:${set}`;
  const { data: hit } = await sb.from("src_cache").select("body, at").eq("key", key).maybeSingle();
  if (hit && Date.now() - new Date(hit.at).getTime() < TTL_MS) return json(hit.body);
  try {
    const body = okCode(env) ? await enVariants(env!) : idx ? parseIndex(await page("/cards/jp")) : twi ? parseTwIndex(await page("/tw/card-search/", TW))
      : cni ? parseCnIndex(await page("/sets/cn?cardCountMode=anyCardVariant&releaseDateOrder=newToOld&displayAs=list", TC))
      : okCn ? parseCnSet(await page(`/sets/${cns}/${slug}?setCardCountMode=anyCardVariant&displayAs=images`, TC)) : tws ? await twSet(tws)
      : parseSet(await page(`/cards/jp/${encodeURIComponent(set!)}?display=list`), set!);
    if (!body.length && hit) return json(hit.body);
    await sb.from("src_cache").upsert({ key, body, at: new Date().toISOString() });
    return json(body);
  } catch (e) {
    if (hit) return json(hit.body);   // stale is better than nothing
    return json({ error: String(e) }, 502);
  }
});
