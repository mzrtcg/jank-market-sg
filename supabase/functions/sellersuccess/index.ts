// Seller success agent (no AI, no cost). Weekly: finds sellers whose active listings expire within 7 days, and sellers with live
// listings but no way for a buyer to reach them. Drafts one friendly nudge you can paste. It NEVER messages anyone itself.
// Auth: x-hook-secret or x-run-token.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import { allRows } from "../_shared/text.ts";

const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });

// Owner feed (light split, Dec 2026): detail goes to bot_log, which the owner reads with /log in the bot or on the
// control page. Only "urgent" items also ping the owner's Telegram; everything else is summed up in the daily note.
async function ownerLog(level: "info" | "needs" | "urgent", title: string, body: string) {
  await admin.from("bot_log").insert({ biz: "market", agent: "seller_success", level, title: title.slice(0, 140), body: body.slice(0, 4000) }).then(() => {}, () => {});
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
const tell = async (text: string, level: "info" | "needs" | "urgent" = "info", title?: string) => { await ownerLog(level, title || text.split("\n")[0], text); };
const mark = (key: string, patch: Record<string, unknown>) => admin.from("agents").update({ ...patch, updated_at: new Date().toISOString() }).eq("key", key);

Deno.serve(async (req) => {
  if (!(await authed(req))) return json({ error: "no" }, 401);
  await mark("seller_success", { status: "working", current_task: "Looking at seller listings" });
  const soon = new Date(Date.now() + 7 * 864e5).toISOString(), now = new Date().toISOString();
  const exp = await allRows((a, z) => admin.from("listings").select("seller_id").eq("status", "active").eq("mod_hold", false).gt("expires_at", now).lt("expires_at", soon).order("id").range(a, z));
  const expiring = new Map<string, number>(); for (const x of exp || []) if (x.seller_id) expiring.set(x.seller_id, (expiring.get(x.seller_id) || 0) + 1);
  const live = await allRows((a, z) => admin.from("listings").select("seller_id").eq("status", "active").eq("mod_hold", false).gt("expires_at", now).not("seller_id", "is", null).order("id").range(a, z));
  const sellers = [...new Set((live || []).map(x => x.seller_id))];
  let noContact = 0;
  for (let i = 0; i < sellers.length; i += 200) {
    const { data: ps } = await admin.from("profiles").select("id,telegram,carousell,whatsapp,is_system").in("id", sellers.slice(i, i + 200));
    noContact += (ps || []).filter(p => !p.is_system && !p.telegram && !p.carousell && !p.whatsapp).length;
  }
  const summary = `${expiring.size} seller(s) have listings expiring within 7 days; ${noContact} live seller(s) have no contact method`;
  if (expiring.size || noContact) {
    await admin.from("drafts").insert({ agent: "seller_success", kind: "nudge", title: `Seller nudge (${new Date().toISOString().slice(0, 10)})`,
      body: "Hi! A quick heads-up from Janks Market SG: some of your listings are about to expire. Open the site and renew them to keep them live. If you haven't yet, add a Telegram, Carousell or WhatsApp contact to your profile so buyers can reach you. Thanks for selling with us!" });
    await tell(`🤝 Seller success weekly: ${summary}. A nudge draft is waiting in the control room (not sent).`);
  }
  await admin.from("agent_log").insert({ actor: "seller_success", kind: "sellers", action: "weekly_check", summary });
  await mark("seller_success", { status: "idle", current_task: null, last_run: new Date().toISOString(), last_summary: summary, last_error: null });
  return json({ ok: true, expiring: expiring.size, noContact });
});
