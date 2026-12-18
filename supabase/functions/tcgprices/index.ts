// TCGplayer / Cardmarket price copier (no AI, no cost). Nightly: takes the pokemontcg.io card ids of every live listing, asks
// pokemontcg.io for their prices in batches, and stores them in tcg_prices so the price checker page loads instantly and
// doesn't depend on that site being up. Only refreshes prices older than 20 hours; each run does up to 120 cards (call again to continue).
// Auth: x-hook-secret or x-run-token.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
async function authed(req: Request) {
  const tok = req.headers.get("x-run-token"), sec = req.headers.get("x-hook-secret");
  if (tok) { const { data } = await admin.rpc("check_run_token", { t: tok }); if (data === true) return true; }
  if (sec) { const { data } = await admin.rpc("agent_hook_ok", { s: sec }); if (data === true) return true; }
  return false;
}
const KEY = Deno.env.get("POKEMONTCG_API_KEY") || "";

async function fetchBatch(ids: string[]) {
  const q = ids.map(i => `id:"${i}"`).join(" OR ");
  const url = "https://api.pokemontcg.io/v2/cards?pageSize=250&select=id,tcgplayer,cardmarket&q=" + encodeURIComponent(q);
  for (let t = 0; t < 1; t++) {
    try {
      const r = await fetch(url, { headers: KEY ? { "X-Api-Key": KEY } : {}, signal: AbortSignal.timeout(20000) });
      if (r.ok) return (await r.json()).data || [];
    } catch (_) { /* retry once */ }
  }
  return null;
}

Deno.serve(async (req) => {
  if (!(await authed(req))) return json({ error: "no" }, 401);
  await admin.from("agents").update({ status: "working", current_task: "Copying prices" }).eq("key", "tcg_prices");
  const ids = new Set<string>();
  for (let from = 0; from < 5000; from += 1000) {
    const { data } = await admin.from("listings").select("ext_card_id").eq("status", "active").not("ext_card_id", "is", null).range(from, from + 999);
    for (const x of data || []) ids.add(x.ext_card_id);
    if (!data || data.length < 1000) break;
  }
  const { data: have } = await admin.from("tcg_prices").select("ext_card_id,updated_at").gte("updated_at", new Date(Date.now() - 20 * 36e5).toISOString()).limit(10000);
  const fresh = new Set((have || []).map(x => x.ext_card_id));
  const todo = [...ids].filter(i => !fresh.has(i) && /^[A-Za-z0-9._-]+$/.test(i)).slice(0, 120);
  let saved = 0, failed = 0;
  for (let i = 0; i < todo.length; i += 12) {
    const chunk = todo.slice(i, i + 12), got = await fetchBatch(chunk);
    if (!got) { failed += chunk.length; continue; }
    const seen = new Set<string>();
    const rows = got.map((c: any) => { seen.add(c.id); return { ext_card_id: c.id, prices: c.tcgplayer?.prices ?? null, url: c.tcgplayer?.url ?? null, cm: c.cardmarket?.prices ?? null, updated_at: new Date().toISOString() }; });
    for (const id of chunk) if (!seen.has(id)) rows.push({ ext_card_id: id, prices: null, url: null, cm: null, updated_at: new Date().toISOString() });
    const { error } = await admin.from("tcg_prices").upsert(rows); if (error) failed += rows.length; else saved += rows.length;
  }
  const left = Math.max(0, [...ids].filter(i => !fresh.has(i)).length - saved);
  const summary = `${saved} prices copied, ${failed} failed, ${left} still to do`;
  await admin.from("agents").update({ status: failed && !saved ? "error" : "idle", current_task: null, last_run: new Date().toISOString(), last_summary: summary, last_error: failed && !saved ? "pokemontcg.io did not answer" : null }).eq("key", "tcg_prices");
  return json({ ok: true, saved, failed, left });
});
