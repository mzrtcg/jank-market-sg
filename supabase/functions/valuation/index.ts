// Valuation agent (no AI, no cost). Takes a bulk-lot lead from Sourcing and works out:
//   price per 100 cards (a range, from the low/high count) vs what plain bulk sells for locally,
//   the expected resale value, and the break-even: how much the hits you pull out must be worth per 100 cards.
// Then it sends a purchase idea to Finance, which checks the budget. Anything without a price or a count is parked for you
// (set the count in the control room and press "Re-value").
// It turns down by itself a lot that costs val_decline_x (default 3) times plain bulk or more, and every Monday re-values open lots.
// Benchmarks are S$ per 100 cards of plain bulk, from Carousell listings on 18 Dec 2026: Japanese ~0.92 (3,800 cards for S$35),
// English commons/uncommons ~1.90 (S$1.80-2 per 100). "val_hit_per100" in import_settings (default 0) is the extra S$ per 100 cards
// you expect from hits once sorted - set it after your first sorted lots. It stays 0 until you have real numbers.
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
const BENCH: Record<string, number> = { JP: 0.92, EN: 1.9, mixed: 1.4, unknown: 1.4 };
const r2 = (n: number) => Math.round(n * 100) / 100;
const tell = (title: string, body: string) => admin.from("bot_log").insert({ biz: "bulk", agent: "valuation", level: "info", title: title.slice(0, 140), body: body.slice(0, 4000) }).then(() => {}, () => {});
const done = (id: number, result?: unknown) => admin.from("agent_bus").update({ status: "done", result: result ?? null, done_at: new Date().toISOString() }).eq("id", id);

Deno.serve(async (req) => {
  if (!(await authed(req))) return json({ error: "no" }, 401);
  const { data: msgs } = await admin.from("agent_bus").select("*").eq("to_agent", "valuation").eq("status", "new").order("id").limit(20);
  const hit = +((await admin.from("import_settings").select("value").eq("key", "val_hit_per100").maybeSingle()).data?.value || 0);
  // Turns down by itself a lot whose best-case price per 100 cards is val_decline_x (import_settings, default 3) times plain bulk.
  // A Re-value pressed in the control room (from "you") is never turned down. Weekly {revalue:true} rows come from private.revalue_open().
  const declineX = Math.max(1.5, +((await admin.from("import_settings").select("value").eq("key", "val_decline_x").maybeSingle()).data?.value || 3));
  let proposed = 0, parked = 0, declined = 0, refreshed = 0;
  for (const m of msgs || []) {
    const p = m.payload || {};
    if (m.topic === "verdict") {
      if (p.proposal && p.decision) await admin.from("lots").update({ decision_id: p.decision }).eq("valuation->>proposal_bus", String(p.proposal));
      await done(m.id); continue;
    }
    if (m.topic !== "lot") { await done(m.id, { ignored: m.topic }); continue; }
    const { data: lot } = await admin.from("lots").select("*").eq("id", +p.lot).maybeSingle();
    if (!lot) { await admin.from("agent_bus").update({ status: "failed", result: { error: "lot not found" }, done_at: new Date().toISOString() }).eq("id", m.id); continue; }
    const price = +lot.price, lo = +lot.est_low || +lot.est_high, hi = +lot.est_high || +lot.est_low;
    if (["bought", "sold", "skipped"].includes(lot.status)) { await done(m.id, { ignored: lot.status }); continue; }
    if (!(price > 0) || !(hi > 0)) {
      await admin.from("lots").update({ status: "valued", valuation: { needs: !(price > 0) ? "price" : "count" } }).eq("id", lot.id); await done(m.id, { parked: true }); parked++; continue;
    }
    const mid = (lo + hi) / 2, bench = BENCH[lot.lang] ?? BENCH.unknown, expected = mid / 100 * (bench + hit);
    const per100 = { low: r2(price / (hi / 100)), high: r2(price / (lo / 100)) }, breakeven = Math.max(0, r2(price / (mid / 100) - bench));
    const val = { bench, hit_per100: hit, count_mid: Math.round(mid), per100, expected: r2(expected), breakeven_hits_per100: breakeven };
    if (p.revalue && lot.status === "proposed") {   // weekly refresh: new numbers on the pending decision, no second purchase idea
      await admin.from("lots").update({ valuation: { ...(lot.valuation || {}), ...val } }).eq("id", lot.id);
      if (lot.decision_id) {
        const { data: d } = await admin.from("decisions").select("detail,status").eq("id", lot.decision_id).maybeSingle();
        if (d?.status === "pending") await admin.from("decisions").update({ detail: { ...(d.detail || {}), expected_value: r2(expected) } }).eq("id", lot.decision_id);
      }
      await done(m.id, { refreshed: true }); refreshed++; continue;
    }
    const xBulk = Math.round(per100.low / bench * 10) / 10;
    if (m.from_agent !== "you" && per100.low >= bench * declineX) {   // overpriced even at the highest card count
      await admin.from("lots").update({ status: "declined", valuation: { ...val, declined: `S$${per100.low}-${per100.high} per 100 cards, ${xBulk}x plain bulk (S$${bench})` } }).eq("id", lot.id);
      if (lot.status !== "declined") await tell(`Valuation turned down lot #${lot.id}: ${xBulk}x the plain bulk price`,
        `Lot #${lot.id}${lot.seller ? " from @" + lot.seller : ""}: S$${price} for about ${Math.round(mid)} cards, S$${per100.low}-${per100.high} per 100 vs about S$${bench} for plain bulk. Turned down without asking Finance (limit ${declineX}x). Press Re-value in the control room to send it on anyway.`);
      await done(m.id, { declined: true, per100 }); declined++; continue;
    }
    const title = `Bulk lot${lot.seller ? " from @" + lot.seller : ""}: ${String(lot.contents || "").slice(0, 70)}${lot.confidence === "low" ? " (count is a rough guess)" : ""}`;
    const { data: prop } = await admin.from("agent_bus").insert({ from_agent: "valuation", to_agent: "finance", topic: "proposal", payload: { title, cost: price, expected_value: r2(expected), link: lot.link, lot: lot.id } }).select("id").single();
    await admin.from("lots").update({ status: "proposed", valuation: { ...val, proposal_bus: prop?.id } }).eq("id", lot.id);
    await done(m.id, { per100, breakeven }); proposed++;
  }
  await admin.from("agents").update({ status: "idle", current_task: null, last_run: new Date().toISOString(), last_summary: (msgs || []).length ? `Valued ${proposed} lot(s), turned down ${declined}, ${parked} need info${refreshed ? `, refreshed ${refreshed}` : ""}` : "Nothing waiting", updated_at: new Date().toISOString() }).eq("key", "valuation");
  if (proposed) {
    const hdr: Record<string, string> = { "Content-Type": "application/json" }, sec = req.headers.get("x-hook-secret"), tok = req.headers.get("x-run-token");
    if (sec) hdr["x-hook-secret"] = sec; if (tok) hdr["x-run-token"] = tok;
    EdgeRuntime.waitUntil(fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/agenthub`, { method: "POST", headers: hdr, body: "{}", signal: AbortSignal.timeout(60000) }).catch(() => {}));
  }
  return json({ ok: true, proposed, parked, declined, refreshed });
});
