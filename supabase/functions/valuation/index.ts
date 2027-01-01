// Valuation agent (no AI, no cost). Takes a bulk-lot lead from Sourcing and works out:
//   price per 100 cards (a range, from the low/high count) vs what plain bulk sells for locally,
//   the expected resale value, and the break-even: how much the hits you pull out must be worth per 100 cards.
// Then it sends a purchase idea to Finance, which checks the budget. Anything without a price or a count is parked for you
// (set the count in the control room and press "Re-value").
// It turns down by itself a lot that costs val_decline_x (default 3) times plain bulk or more, and every Monday re-values open lots.
// Benchmarks are S$ per 100 cards of plain bulk, from Carousell listings on 18 Dec 2026: Japanese ~0.92 (3,800 cards for S$35),
// English commons/uncommons ~1.90 (S$1.80-2 per 100). "val_hit_per100" in import_settings (default 0) is the extra S$ per 100 cards
// you expect from hits once sorted - set it after your first sorted lots. It stays 0 until you have real numbers.
// Offers (Dec 2026, Amzar: "let valuation know they can suggest an offer price for this so that it would be +EV"):
//   when the asking price is above what the lot is worth to us at our own buy rates (janks/buying-rules.md), Valuation works
//   out a suggested offer: commons at the per-1,000 rate, holos/promos/foils and ex/V/ACE SPEC at their per-card rates, energy,
//   code and tips cards counted as nothing, minus postage unless the post says meetup only, rounded down to 50 cents.
//   If the offer is at least val_offer_min_share (default 0.3) of the asking price, the purchase idea goes to Finance at the
//   offer price, titled "offer S$x (asking S$y)". Otherwise the lot is turned down and the log names the offer.
//   Rates live in import_settings "val_buy_rates" (JSON); keep them in step with buying-rules.md.
//   Valuation only suggests. It never messages a seller or makes an offer itself.
// Auth: x-hook-secret or x-run-token.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import { lotPrice } from "../_shared/price.ts";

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
// Our buy rates (S$): commons per 1,000 cards by language, then per card for hits. Overridden by import_settings val_buy_rates.
const RATES = { EN: 10, JP: 5, mixed: 7.5, unknown: 7.5, holo: 0.03, ex: 0.2, postage: 3.5 };
const YEAR = (n: number) => n >= 1990 && n <= 2035;
// Pulls hit and junk counts out of the seller's own words, e.g. "3 EX, 2 ACE SPEC, 4 McDonalds' 2023 promos, 5 ... tips cards".
function readHits(text: string, cards: number) {
  let t = " " + text.toLowerCase().replace(/&#x27;|&#39;/g, "'") + " ";
  const W = "(?:[a-z'\u2019.&-]+|(?:19|20)\\d\\d)";
  let junk = 0, ex = 0, holo = 0;
  const junkRe = new RegExp(`(?<![\\d.])(\\d{1,4})\\s*x?\\s*(?:${W}\\s+){0,8}?(?:tips?\\s+cards?|energ(?:y|ies)|code\\s*cards?|codes)\\b`, "g");
  t = t.replace(junkRe, (m, n) => { const k = +n; if (!YEAR(k) && k < cards * 0.5) junk += k; return " "; });
  const hitRe = new RegExp(`(?<![\\d.])(\\d{1,4})\\s*x?\\s*(?:${W}\\s+){0,4}?(ex|gx|vmax|vstar|v|ace\\s*specs?|full\\s*arts?|fa|ir|sir|sar|ar|illustration\\s+rares?|reverse(?:\\s+holos?)?|rh|holos?|promos?|foils?|shiny|shinies)\\b`, "g");
  for (const m of t.matchAll(hitRe)) { const k = +m[1]; if (YEAR(k) || k >= cards * 0.5) continue; if (/^(reverse|rh|holo|promo|foil|shin)/.test(m[2])) holo += k; else ex += k; }
  return { junk, ex, holo };
}
function offerFor(lot: any, cards: number, R: typeof RATES) {
  const text = `${lot.post_text || ""} ${lot.contents || ""}`;
  const h = readHits(lot.post_text || lot.contents || "", cards);
  const ex = Math.min(h.ex, cards), holo = Math.min(h.holo, cards - ex), junk = Math.min(h.junk, cards - ex - holo);
  const commons = cards - ex - holo - junk, rate = (R as any)[lot.lang] ?? R.unknown;
  const meetup = /meet\s*-?\s*ups?\s+only|deal\s+in\s+meet\s*-?\s*ups?\s+only|self[\s-]*collect(?:ion)?\s+only|cash\s+on\s+meet/i.test(text);
  const post = !meetup && /\b(mail|postage|ship|shipping|deliver)/i.test(text) ? R.postage : 0;
  const worth = commons / 1000 * rate + ex * R.ex + holo * R.holo;
  const offer = Math.max(0, Math.floor((worth - post) * 2) / 2);
  return { offer, worth: r2(worth), postage: post, commons, ex, holo, junk };
}
const tell = (title: string, body: string) => admin.from("bot_log").insert({ biz: "bulk", agent: "valuation", level: "info", title: title.slice(0, 140), body: body.slice(0, 4000) }).then(() => {}, () => {});
const done = (id: number, result?: unknown) => admin.from("agent_bus").update({ status: "done", result: result ?? null, done_at: new Date().toISOString() }).eq("id", id);

Deno.serve(async (req) => {
  if (!(await authed(req))) return json({ error: "no" }, 401);
  const { data: msgs } = await admin.from("agent_bus").select("*").eq("to_agent", "valuation").eq("status", "new").order("id").limit(20);
  const hit = +((await admin.from("import_settings").select("value").eq("key", "val_hit_per100").maybeSingle()).data?.value || 0);
  // Turns down by itself a lot whose best-case price per 100 cards is val_decline_x (import_settings, default 3) times plain bulk.
  // A Re-value pressed in the control room (from "you") is never turned down. Weekly {revalue:true} rows come from private.revalue_open().
  const declineX = Math.max(1.5, +((await admin.from("import_settings").select("value").eq("key", "val_decline_x").maybeSingle()).data?.value || 3));
  const minShare = +((await admin.from("import_settings").select("value").eq("key", "val_offer_min_share").maybeSingle()).data?.value || 0.3);
  let R = RATES; try { const v = (await admin.from("import_settings").select("value").eq("key", "val_buy_rates").maybeSingle()).data?.value; if (v) R = { ...RATES, ...JSON.parse(v) }; } catch { /* keep defaults */ }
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
    // a S$1 "come offer" lot has no price; one you typed in yourself (Re-value) is kept
    const price = m.from_agent === "you" ? +lot.price : lotPrice(+lot.price, lot.post_text) ?? 0, lo = +lot.est_low || +lot.est_high, hi = +lot.est_high || +lot.est_low;
    if (["bought", "sold", "skipped"].includes(lot.status)) { await done(m.id, { ignored: lot.status }); continue; }
    if (!(price > 0) || !(hi > 0)) {
      await admin.from("lots").update({ status: "valued", price: price > 0 ? price : null, valuation: { needs: !(price > 0) ? "price" : "count" } }).eq("id", lot.id); await done(m.id, { parked: true }); parked++; continue;
    }
    const mid = (lo + hi) / 2, bench = BENCH[lot.lang] ?? BENCH.unknown, expected = mid / 100 * (bench + hit);
    const per100 = { low: r2(price / (hi / 100)), high: r2(price / (lo / 100)) }, breakeven = Math.max(0, r2(price / (mid / 100) - bench));
    const of = offerFor(lot, Math.round(mid), R);
    const offerNeeded = price > of.offer;
    const why = `${of.commons} commons at S$${(R as any)[lot.lang] ?? R.unknown}/1,000${of.ex ? `, ${of.ex} ex/V/ACE SPEC at S$${R.ex}` : ""}${of.holo ? `, ${of.holo} holo/promo/foil at S$${R.holo}` : ""}${of.junk ? `, ${of.junk} energy/code/tips cards at nothing` : ""}${of.postage ? `, less S$${of.postage} postage` : ""}`;
    const offerInfo = { price: of.offer, worth: of.worth, why, needed: offerNeeded };
    const val = { bench, hit_per100: hit, count_mid: Math.round(mid), per100, expected: r2(expected), breakeven_hits_per100: breakeven, offer: offerInfo };
    if (p.revalue && lot.status === "proposed") {   // weekly refresh: new numbers on the pending decision, no second purchase idea
      await admin.from("lots").update({ valuation: { ...(lot.valuation || {}), ...val } }).eq("id", lot.id);
      if (lot.decision_id) {
        const { data: d } = await admin.from("decisions").select("detail,status").eq("id", lot.decision_id).maybeSingle();
        if (d?.status === "pending") await admin.from("decisions").update({ detail: { ...(d.detail || {}), expected_value: r2(expected) } }).eq("id", lot.decision_id);
      }
      await done(m.id, { refreshed: true }); refreshed++; continue;
    }
    const xBulk = Math.round(per100.low / bench * 10) / 10;
    const tooHigh = per100.low >= bench * declineX, offerTooLow = offerNeeded && !(of.offer > 0 && of.offer >= price * minShare);
    if (m.from_agent !== "you" && (tooHigh || offerTooLow)) {   // overpriced, and an offer that would pay would be too far below the ask
      const reason = tooHigh ? `${xBulk}x the plain bulk price` : `worth about S$${of.offer} to us, asking S$${price}`;
      await admin.from("lots").update({ status: "declined", valuation: { ...val, declined: `S$${per100.low}-${per100.high} per 100 cards, ${xBulk}x plain bulk (S$${bench}); offer S$${of.offer} or less to make it pay` } }).eq("id", lot.id);
      if (lot.status !== "declined") await tell(`Valuation turned down lot #${lot.id}: ${reason}`,
        `Lot #${lot.id}${lot.seller ? " from @" + lot.seller : ""}: S$${price} for about ${Math.round(mid)} cards, S$${per100.low}-${per100.high} per 100 vs about S$${bench} for plain bulk. It would pay at S$${of.offer} or less (${why}), which is under ${Math.round(minShare * 100)}% of the ask, so it wasn't sent to Finance. Press Re-value in the control room to send it on anyway.`);
      await done(m.id, { declined: true, per100, offer: of.offer }); declined++; continue;
    }
    // an idea at the offer price when the ask is above what the lot is worth to us (never below S$1: nothing to offer)
    const useOffer = offerNeeded && of.offer >= 1, cost = useOffer ? of.offer : price;
    const title = `${useOffer ? `Offer S$${of.offer} (asking S$${price}) for b` : "B"}ulk lot${lot.seller ? " from @" + lot.seller : ""}: ${String(lot.contents || "").slice(0, 70)}${lot.confidence === "low" ? " (count is a rough guess)" : ""}`;
    const { data: prop } = await admin.from("agent_bus").insert({ from_agent: "valuation", to_agent: "finance", topic: "proposal", payload: { title, cost, expected_value: r2(expected), link: lot.link, lot: lot.id, offer: useOffer ? of.offer : null, asking: price } }).select("id").single();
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
