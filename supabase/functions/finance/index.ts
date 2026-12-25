// Finance agent (no AI, no cost). Two jobs:
//  1. Gatekeeper: every purchase idea that arrives on the bus (topic "proposal", payload {title, cost, expected_value, from?, link?})
//     is checked against the cash balance, per-lot cap, monthly cap, reserve and minimum margin. Result goes back to the sender
//     on the bus (topic "verdict") and, if it passes, into the decision queue for you. Anything blocked is parked with reasons;
//     you can still override it from the control panel.
//  2. Analyst: weekly report (body {report:true}) with cash, spend, lot profit, and budget suggestions. Suggestions are
//     rules of thumb, shown as starting points - it never changes your limits by itself.
// A limit you haven't set is never enforced (it's listed as "not set"). Money here is S$.
// Buying rules (janks/buying-rules.md): pay only after the weight check. For a lot with a card count, the decision and the
// owner ping carry the expected weight (1.77 g a card) and the lowest weight that still gets the full price (95%).
// Auth: x-hook-secret or x-run-token.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import { allRows } from "../_shared/text.ts";

const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });

// Owner feed (light split, Dec 2026): detail goes to bot_log, which the owner reads with /log in the bot or on the
// control page. Only "urgent" items also ping the owner's Telegram; everything else is summed up in the daily note.
async function ownerLog(level: "info" | "needs" | "urgent", title: string, body: string) {
  await admin.from("bot_log").insert({ biz: "bulk", agent: "finance", level, title: title.slice(0, 140), body: body.slice(0, 4000) }).then(() => {}, () => {});
  if (level !== "urgent") return true;
  const t = Deno.env.get("TG_BOT_TOKEN"), chat = Deno.env.get("TG_ADMIN_CHAT"); if (!t || !chat) return false;
  const r = await fetch(`https://api.telegram.org/bot${t}/sendMessage`, { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ chat_id: chat, text: title.slice(0, 500), disable_web_page_preview: true }), signal: AbortSignal.timeout(8000) }).catch(() => null);
  return !!r?.ok;
}

const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
async function authed(req: Request) {
  const tok = req.headers.get("x-run-token"), sec = req.headers.get("x-hook-secret");
  if (tok) { const { data } = await admin.rpc("check_run_token", { t: tok }); if (data === true) return true; }
  if (sec) { const { data } = await admin.rpc("agent_hook_ok", { s: sec }); if (data === true) return true; }
  return false;
}
const G_PER_CARD = 1.77;   // grams per card, for the weight check in the buying rules
const money = (n: number) => "S$" + (Math.round(n * 100) / 100).toLocaleString("en-SG", { minimumFractionDigits: 0, maximumFractionDigits: 2 });
const tell = async (text: string, level: "info" | "needs" | "urgent" = "info", title?: string) => { await ownerLog(level, title || text.split("\n")[0], text); };
const mark = (patch: Record<string, unknown>) => admin.from("agents").update({ ...patch, updated_at: new Date().toISOString() }).eq("key", "finance");

async function state() {
  const led = await allRows((a, z) => admin.from("fin_ledger").select("kind,amount,at,lot").order("id").range(a, z));
  const { data: st } = await admin.from("fin_settings").select("key,value");
  const S: Record<string, number> = {}; for (const x of st || []) S[x.key] = +x.value;
  const L = led, balance = L.reduce((n, x) => n + +x.amount, 0);
  const sgt = new Date(Date.now() + 8 * 36e5), monthStart = new Date(Date.UTC(sgt.getUTCFullYear(), sgt.getUTCMonth(), 1) - 8 * 36e5);
  const spent = (f: (x: any) => boolean) => -L.filter(f).reduce((n, x) => n + +x.amount, 0);
  const monthSpend = spent(x => ["buy", "supplies"].includes(x.kind) && new Date(x.at) >= monthStart);
  return { S, L, balance, hasLedger: L.length > 0, monthSpend, monthSupplies: spent(x => x.kind === "supplies" && new Date(x.at) >= monthStart) };
}

Deno.serve(async (req) => {
  if (!(await authed(req))) return json({ error: "no" }, 401);
  const b = await req.json().catch(() => ({}));
  const st = await state(), { S } = st;

  if (b.report) {
    const out: string[] = ["🧾 Finance weekly"];
    out.push(st.hasLedger ? `Cash: ${money(st.balance)}` : "Cash: no float recorded yet");
    out.push(`Spent this month: ${money(st.monthSpend)}${S.monthly_cap != null ? ` of ${money(S.monthly_cap)} cap` : " (no monthly cap set)"}`);
    const lots = new Map<string, { buy: number; sale: number }>();
    for (const x of st.L) if (x.lot) { const o = lots.get(x.lot) || { buy: 0, sale: 0 }; if (x.kind === "buy") o.buy += -x.amount; if (x.kind === "sale") o.sale += +x.amount; lots.set(x.lot, o); }
    const done = [...lots.entries()].filter(([, o]) => o.buy > 0 && o.sale > 0);
    if (done.length) {
      out.push("\nLots with sales so far:");
      for (const [lot, o] of done.slice(-5)) out.push(`• ${lot}: cost ${money(o.buy)}, sold ${money(o.sale)} (${o.sale >= o.buy ? "+" : ""}${money(o.sale - o.buy)}, ${Math.round((o.sale - o.buy) / o.buy * 100)}%)`);
      if (S.min_margin != null) { const bad = done.filter(([, o]) => (o.sale - o.buy) / o.buy * 100 < S.min_margin); if (bad.length) out.push(`⚠️ ${bad.length} lot(s) came in under your ${S.min_margin}% minimum margin.`); }
    }
    const tips: string[] = [];
    if (!st.hasLedger) tips.push("Record your starting float in the control panel so I can check cash on every purchase.");
    const base = st.hasLedger ? Math.max(st.balance, 0) : 0;
    if (S.reserve == null) tips.push(`No reserve set. A starting point is about 20% of cash${base ? ` (${money(base * 0.2)})` : ""} that never gets spent.`);
    if (S.lot_cap == null) tips.push(`No per-lot cap set. About 25% of cash${base ? ` (${money(base * 0.25)})` : ""} stops one bad lot draining the business.`);
    if (S.monthly_cap == null) tips.push(`No monthly cap set. About 60% of cash${base ? ` (${money(base * 0.6)})` : ""} leaves room for supplies and surprises.`);
    if (S.min_margin == null) tips.push("No minimum margin set. 30% is a common starting point once shipping, fees and your time are counted.");
    if (st.monthSpend > 0 && st.monthSupplies / st.monthSpend > 0.2) tips.push(`Supplies are ${Math.round(st.monthSupplies / st.monthSpend * 100)}% of this month's spend. Consider a bulk supplies order.`);
    if (S.monthly_cap != null && st.monthSpend > S.monthly_cap * 0.8) tips.push("You've used over 80% of this month's cap.");
    out.push(tips.length ? "\nSuggestions (starting points, nothing changes unless you set it):\n" + tips.map(t => "• " + t).join("\n") : "\nNo budget changes to suggest.");
    await tell(out.join("\n"));
    await mark({ status: "idle", current_task: null, last_run: new Date().toISOString(), last_summary: "Weekly report sent" });
    return json({ ok: true, report: true });
  }

  const { data: msgs } = await admin.from("agent_bus").select("*").eq("to_agent", "finance").eq("status", "new").order("id").limit(20);
  let ok = 0, blocked = 0, failed = 0;
  for (const m of msgs || []) {
    const p = m.payload || {}, cost = +p.cost, ev = +p.expected_value, title = String(p.title || "Untitled").slice(0, 120);
    if (m.topic !== "proposal" || !(cost > 0) || !(ev >= 0)) {
      await admin.from("agent_bus").update({ status: "failed", result: { error: "Needs topic 'proposal' with cost > 0 and expected_value >= 0" }, done_at: new Date().toISOString() }).eq("id", m.id); failed++; continue;
    }
    const reasons: string[] = [], notes: string[] = [], profit = ev - cost, margin = profit / cost * 100;
    if (profit <= 0) reasons.push("Expected resale is not above the cost");
    if (S.lot_cap != null) { if (cost > S.lot_cap) reasons.push(`Over the per-lot cap (${money(cost)} vs ${money(S.lot_cap)})`); } else notes.push("no per-lot cap set");
    if (S.monthly_cap != null) { if (st.monthSpend + cost > S.monthly_cap) reasons.push(`Would pass the monthly cap (${money(st.monthSpend)} spent + ${money(cost)} vs ${money(S.monthly_cap)})`); } else notes.push("no monthly cap set");
    if (S.min_margin != null) { if (margin < S.min_margin) reasons.push(`Margin ${Math.round(margin)}% is under your ${S.min_margin}% minimum`); } else notes.push("no minimum margin set");
    if (st.hasLedger) { const avail = st.balance - (S.reserve ?? 0); if (cost > avail) reasons.push(`Not enough cash: ${money(Math.max(avail, 0))} available${S.reserve != null ? " after reserve" : ""}`); } else notes.push("no cash balance recorded");
    const verdict = reasons.length ? "blocked" : notes.length === 4 ? "unchecked" : "ok";
    const fin = { verdict, reasons, notes, profit: Math.round(profit * 100) / 100, margin: Math.round(margin), balance: st.hasLedger ? Math.round(st.balance * 100) / 100 : null, month_spend: Math.round(st.monthSpend * 100) / 100 };
    // weight check to do before paying, from the lot's card count
    let weigh: { cards: number; expect_g: number; full_price_min_g: number } | null = null;
    if (p.lot) {
      const { data: lot } = await admin.from("lots").select("est_low,est_high").eq("id", p.lot).maybeSingle();
      const cards = lot?.est_low ? Math.round(((+lot.est_low) + (+(lot.est_high || lot.est_low))) / 2) : 0;
      if (cards > 0) weigh = { cards, expect_g: Math.round(cards * G_PER_CARD), full_price_min_g: Math.round(cards * G_PER_CARD * 0.95) };
    }
    const { data: d } = await admin.from("decisions").insert({ agent: m.from_agent, title, detail: { cost, expected_value: ev, link: p.link || null, bus_id: m.id, lot: p.lot ?? null, weigh }, finance: fin, status: verdict === "blocked" ? "declined" : "pending" }).select("id").single();
    await admin.from("agent_bus").insert({ from_agent: "finance", to_agent: m.from_agent, topic: "verdict", payload: { proposal: m.id, decision: d?.id, title, verdict, reasons, notes } });
    await admin.from("agent_bus").update({ status: "done", result: fin, done_at: new Date().toISOString() }).eq("id", m.id);
    if (verdict === "blocked") blocked++; else {
      ok++;
      await tell(`🛒 Purchase idea waiting for you\n${title}\nCost ${money(cost)} → expected ${money(ev)} (${money(profit)}, ${Math.round(margin)}%)\nFinance: ${verdict === "ok" ? "affordable" : "no budget set yet, so nothing was checked"}${notes.length && verdict === "ok" ? ` (${notes.join(", ")})` : ""}\n${weigh ? `Pay only after weighing: about ${weigh.cards.toLocaleString()} cards is ${(weigh.expect_g / 1000).toFixed(2)} kg. Full price at ${(weigh.full_price_min_g / 1000).toFixed(2)} kg or more, otherwise lower it by the missing weight.` : "Pay only after weighing it (1.77 g a card; full price if no more than 5% short)."}\nApprove or reject: https://janksmarket.sg/control/`, "urgent", `🛒 Bulk lot waiting for your yes: ${title}. Cost ${money(cost)}, expected ${money(ev)}. janksmarket.sg/control/#bulk`);
    }
  }
  const summary = (msgs || []).length ? `Checked ${(msgs || []).length}: ${ok} to you, ${blocked} declined${failed ? `, ${failed} bad` : ""}` : "Nothing waiting";
  await mark({ status: "idle", current_task: null, last_run: new Date().toISOString(), last_summary: summary, last_error: null });
  return json({ ok: true, checked: (msgs || []).length, passed: ok, blocked, failed });
});
