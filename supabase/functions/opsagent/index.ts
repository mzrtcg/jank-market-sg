// Weekly ops agents in one message (no AI, no cost). Sent to the admin on the Telegram bot. Nothing here ever contacts anyone.
//  - Volume monitor: new / sold / active listings this week vs last week, by source.
//  - Sourcing scout: sellers holding the most cheap cards (S$2 or less) = likely bulk/jank sources.
//  - Outreach drafter: a ready-to-send message for the top leads (you send it yourself).
//  - Cost analyst: Haiku spend from tg_seen token counts + auto-listing, projected for the month.
//  - Supplies: a starter shopping checklist, sent once.
// Auth: x-hook-secret or x-run-token. Called weekly by pg_cron.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import { allRows } from "../_shared/text.ts";

const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });

// Owner feed (light split, Dec 2026): detail goes to bot_log, which the owner reads with /log in the bot or on the
// control page. Only "urgent" items also ping the owner's Telegram; everything else is summed up in the daily note.
async function ownerLog(level: "info" | "needs" | "urgent", title: string, body: string) {
  await admin.from("bot_log").insert({ biz: "shared", agent: "ops", level, title: title.slice(0, 140), body: body.slice(0, 4000) }).then(() => {}, () => {});
  if (level !== "urgent") return true;
  const t = Deno.env.get("TG_BOT_TOKEN"), chat = Deno.env.get("TG_ADMIN_CHAT"); if (!t || !chat) return false;
  const r = await fetch(`https://api.telegram.org/bot${t}/sendMessage`, { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ chat_id: chat, text: title.slice(0, 500), disable_web_page_preview: true }), signal: AbortSignal.timeout(8000) }).catch(() => null);
  return !!r?.ok;
}

const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
const days = (n: number) => new Date(Date.now() - n * 864e5).toISOString();
async function authed(req: Request) {
  const tok = req.headers.get("x-run-token"), sec = req.headers.get("x-hook-secret");
  if (tok) { const { data } = await admin.rpc("check_run_token", { t: tok }); if (data === true) return true; }
  if (sec) { const { data } = await admin.rpc("agent_hook_ok", { s: sec }); if (data === true) return true; }
  return false;
}
const cnt = async (q: PromiseLike<{ count: number | null }>) => (await q).count ?? 0;
const L = () => admin.from("listings").select("id", { count: "exact", head: true });
const IN_RATE = 0.10 / 1e6, OUT_RATE = 0.50 / 1e6, BUDGET = 5;

Deno.serve(async (req) => {
  if (!(await authed(req))) return json({ error: "no" }, 401);
  const out: string[] = [];

  // 1. Volume monitor
  const now = new Date().toISOString();
  const [newW, newP, soldW, soldP, active, tg] = await Promise.all([
    cnt(L().gte("created_at", days(7))),
    cnt(L().gte("created_at", days(14)).lt("created_at", days(7))),
    cnt(L().eq("status", "sold").gte("updated_at", days(7))),
    cnt(L().eq("status", "sold").gte("updated_at", days(14)).lt("updated_at", days(7))),
    cnt(L().eq("status", "active").eq("mod_hold", false).gt("expires_at", now)),
    cnt(L().eq("status", "active").eq("mod_hold", false).gt("expires_at", now).eq("source", "tgphoto")),
  ]);
  const arrow = (a: number, b: number) => (a > b ? "▲" : a < b ? "▼" : "=") + ` (was ${b})`;
  out.push("📈 Volume (7 days)");
  out.push(`New listings ${newW} ${arrow(newW, newP)} · sold ${soldW} ${arrow(soldW, soldP)}`);
  out.push(`Live now: ${active} (${tg} from Telegram posts)`);

  // 2. Sourcing scout: sellers with the most cheap active cards
  const cheap = await allRows((a, z) => admin.from("listings").select("seller_id,price").eq("status", "active").eq("mod_hold", false).gt("expires_at", now).lte("price", 2).order("id").range(a, z));
  const by = new Map<string, number>(); for (const x of cheap || []) by.set(x.seller_id, (by.get(x.seller_id) || 0) + 1);
  const top = [...by.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5);
  const { data: profs } = top.length ? await admin.from("profiles").select("id,display_name,telegram,carousell").in("id", top.map(t => t[0])) : { data: [] as any[] };
  const P = new Map((profs || []).map((p: any) => [p.id, p]));
  out.push("\n🔎 Bulk/jank sources (most cards at S$2 or less)");
  if (!top.length) out.push("None yet.");
  const leads: { name: string; tg: string | null; n: number }[] = [];
  for (const [id, n] of top) {
    const p: any = P.get(id) || {}, name = p.display_name || "seller", handle = p.telegram ? "@" + String(p.telegram).replace(/^@/, "") : null;
    out.push(`• ${name}${handle ? " " + handle : ""}: ${n} cheap cards`);
    leads.push({ name, tg: handle, n });
  }

  // 3. Outreach drafter (never sent)
  if (leads.length) {
    out.push("\n✉️ Draft to send yourself (not sent)");
    out.push(`Hi ${leads[0].tg || leads[0].name}! I buy bulk commons/uncommons/jank in Singapore and saw your listings on Janks Market. Do you have bulk lots you'd sell by weight or per 100? Happy to meet up or pay for shipping. What's your best price?`);
  }

  // 4. Cost analyst
  const seen = await allRows((a, z) => admin.from("tg_seen").select("in_tok,out_tok").gte("at", days(7)).order("chat_id").order("msg_id").range(a, z));
  let inT = 0, outT = 0; for (const s of seen || []) { inT += s.in_tok || 0; outT += s.out_tok || 0; }
  const reader = inT * IN_RATE + outT * OUT_RATE;
  const autoRuns = await cnt(admin.from("agent_log").select("id", { count: "exact", head: true }).eq("action", "auto_list").gte("at", days(7)));
  const auto = autoRuns * 0.002, week = reader + auto, month = week * 30 / 7;
  out.push("\n💸 Agent costs (Haiku 5.5)");
  out.push(`Photo reader ~US$${reader.toFixed(2)}/wk · text-list auto-lister ~US$${auto.toFixed(2)}/wk (${autoRuns} lists)`);
  out.push(`Projected ~US$${month.toFixed(2)}/month vs US$${BUDGET} budget${month > BUDGET ? " ⚠️ over" : " ✓"}. Everything else: free.`);

  // 5. Supplies (once)
  const sent = (await admin.from("import_settings").select("value").eq("key", "ops_supplies_sent").maybeSingle()).data?.value;
  if (!sent) {
    out.push("\n📦 Starter supplies checklist (one-off)");
    out.push("Penny sleeves · top loaders · bubble mailers (small + medium) · toploader/team-bag combos · card storage boxes (800 ct) · dividers/labels · a scale (to sell/buy by weight) · tape + marker · bin or crate for bulk · desiccant packs for humid storage. Compare Shopee/Taobao bulk packs; check unit price per 100 sleeves.");
    await admin.from("import_settings").upsert({ key: "ops_supplies_sent", value: new Date().toISOString() });
  }

  await ownerLog("info", "Ops: weekly volume, bulk leads and costs", out.join("\n"));
  return json({ ok: true, lines: out.length, month: +month.toFixed(2), leads: leads.length });
});
