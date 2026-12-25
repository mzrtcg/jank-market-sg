// TCGplayer / Cardmarket price copier (no AI, no cost). Takes the card id of every live listing, asks TCGdex (free) for its
// prices, and stores them in tcg_prices so the price checker's cards load instantly. Covers English, Japanese and Chinese ids
// ("jp/M6-108", "cn/..."). Only refreshes prices older than 20 hours; each run does up to 250 cards and cron calls it every
// 30 minutes, so it catches up and then idles.
// Auth: x-hook-secret or x-run-token.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import { allRows } from "../_shared/text.ts";

const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
async function authed(req: Request) {
  const tok = req.headers.get("x-run-token"), sec = req.headers.get("x-hook-secret");
  if (tok) { const { data } = await admin.rpc("check_run_token", { t: tok }); if (data === true) return true; }
  if (sec) { const { data } = await admin.rpc("agent_hook_ok", { s: sec }); if (data === true) return true; }
  return false;
}
const API = "https://api.tcgdex.net/v2";
const round = (n: unknown) => typeof n === "number" ? Math.round(n * 100) / 100 : null;

// Our English ids come from pokemontcg.io (me2pt5-136, sv3pt5-25, zsv10pt5-34); TCGdex spells the same sets me02.5, sv03.5, sv10.5b.
function enCandidates(id: string): string[] {
  const m = id.match(/^(.+)-([^-]+)$/); if (!m) return [id];
  let s = m[1]; const num = m[2];
  if (s === "zsv10pt5") s = "sv10.5b"; else if (s === "rsv10pt5") s = "sv10.5w";
  else s = s.replace(/pt5$/, ".5").replace(/^(sv|me)(\d)(?=\D|$)/, "$10$2");
  const pad = /^\d+$/.test(num) ? num.padStart(3, "0") : num;
  return [...new Set([`${s}-${num}`, `${s}-${pad}`, id])];
}
async function fetchCard(ext: string) {
  let lang = "en", id = ext;
  if (ext.startsWith("jp/")) { lang = "ja"; id = ext.slice(3); } else if (ext.startsWith("cn/")) { lang = "zh-cn"; id = ext.slice(3); }
  const ids = lang === "en" ? enCandidates(id) : [id];
  for (const l of lang === "zh-cn" ? ["zh-cn", "zh-tw"] : [lang]) for (const i of ids) {
    try {
      const r = await fetch(`${API}/${l}/cards/${encodeURIComponent(i)}`, { signal: AbortSignal.timeout(15000) });
      if (r.status === 404) continue;
      if (r.ok) return await r.json();
      return undefined;   // server trouble: try again next run
    } catch (_) { return undefined; }
  }
  return null;   // not in the catalogue
}

Deno.serve(async (req) => {
  if (!(await authed(req))) return json({ error: "no" }, 401);
  const ids = new Set<string>();
  for (let from = 0; from < 5000; from += 1000) {
    const { data } = await admin.from("listings").select("ext_card_id").eq("status", "active").not("ext_card_id", "is", null).range(from, from + 999);
    for (const x of data || []) ids.add(x.ext_card_id);
    if (!data || data.length < 1000) break;
  }
  const have = await allRows((a, z) => admin.from("tcg_prices").select("ext_card_id").gte("updated_at", new Date(Date.now() - 20 * 36e5).toISOString()).order("ext_card_id").range(a, z));
  const fresh = new Set(have.map(x => x.ext_card_id));
  const pending = [...ids].filter(i => !fresh.has(i) && /^[A-Za-z0-9._\/-]+$/.test(i));
  if (!pending.length) return json({ ok: true, saved: 0, failed: 0, left: 0 });
  await admin.from("agents").update({ status: "working", current_task: "Copying prices" }).eq("key", "tcg_prices");
  const todo = pending.slice(0, 250);
  let saved = 0, failed = 0;
  for (let i = 0; i < todo.length; i += 10) {
    const chunk = todo.slice(i, i + 10);
    const got = await Promise.all(chunk.map(fetchCard));
    const rows: Record<string, unknown>[] = [];
    chunk.forEach((ext, k) => {
      const c: any = got[k]; if (c === undefined) { failed++; return; }
      const tcg: Record<string, unknown> = {}; let pid: number | null = null;
      const t = c?.pricing?.tcgplayer, cm = c?.pricing?.cardmarket;
      if (t) for (const [key, v] of Object.entries(t) as [string, any][]) if (v && typeof v === "object" && v.marketPrice != null) { tcg[key] = { market: round(v.marketPrice), low: round(v.lowPrice), high: round(v.highPrice) }; pid = pid ?? v.productId ?? null; }
      rows.push({ ext_card_id: ext, prices: Object.keys(tcg).length ? tcg : null, url: pid ? `https://www.tcgplayer.com/product/${pid}` : null,
        image: c?.image ? `${c.image}/high.webp` : null,
        cm: cm && (cm.trend != null || cm.avg != null) ? { trendPrice: round(cm.trend), averageSellPrice: round(cm.avg) } : null, updated_at: new Date().toISOString() });
    });
    if (rows.length) { const { error } = await admin.from("tcg_prices").upsert(rows); if (error) failed += rows.length; else saved += rows.length; }
  }
  const left = Math.max(0, pending.length - saved);
  const summary = `${saved} prices copied, ${failed} failed, ${left} still to do`;
  await admin.from("agents").update({ status: failed && !saved ? "error" : "idle", current_task: null, last_run: new Date().toISOString(), last_summary: summary, last_error: failed && !saved ? "TCGdex did not answer" : null }).eq("key", "tcg_prices");
  return json({ ok: true, saved, failed, left });
});
