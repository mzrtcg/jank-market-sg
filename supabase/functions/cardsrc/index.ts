// Read-only card-data proxy for the Set completer. Browsers can't read limitlesstcg.com directly (no CORS),
// so this fetches two kinds of public pages, parses them, and caches the result for a week:
//   ?jpindex=1      -> every Japanese set Limitless knows: [{ code, name (English), date, count }]
//   ?jpset=SV2a     -> one Japanese set's card list:       [{ num, name }]
// Nothing else is fetched; responses are small JSON and cached in public.src_cache (RLS on, no policies).
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const TTL_MS = 7 * 24 * 3600e3;
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, apikey, content-type", "Access-Control-Allow-Methods": "GET, OPTIONS" };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json", "Cache-Control": "public, max-age=86400" } });
const unesc = (s: string) => s.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/\s+/g, " ").trim();
const MON: Record<string, string> = { Jan: "01", Feb: "02", Mar: "03", Apr: "04", May: "05", Jun: "06", Jul: "07", Aug: "08", Sep: "09", Oct: "10", Nov: "11", Dec: "12" };

async function page(path: string) {
  const r = await fetch(`https://limitlesstcg.com${path}`, { headers: { "User-Agent": "JankMarketSG set completer (open source; caches weekly)" } });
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
Deno.serve(async req => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  const u = new URL(req.url), set = u.searchParams.get("jpset"), idx = u.searchParams.get("jpindex");
  if (!idx && !(set && /^[A-Za-z0-9.+-]{1,12}$/.test(set))) return json({ error: "bad request" }, 400);
  const key = idx ? "jp:index" : `jp:set:${set}`;
  const { data: hit } = await sb.from("src_cache").select("body, at").eq("key", key).maybeSingle();
  if (hit && Date.now() - new Date(hit.at).getTime() < TTL_MS) return json(hit.body);
  try {
    const body = idx ? parseIndex(await page("/cards/jp")) : parseSet(await page(`/cards/jp/${encodeURIComponent(set!)}?display=list`), set!);
    if (!body.length && hit) return json(hit.body);
    await sb.from("src_cache").upsert({ key, body, at: new Date().toISOString() });
    return json(body);
  } catch (e) {
    if (hit) return json(hit.body);   // stale is better than nothing
    return json({ error: String(e) }, 502);
  }
});
