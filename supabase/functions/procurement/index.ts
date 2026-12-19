// Procurement agent (no AI, no cost). When you approve a bulk-lot idea, this drafts the message you could send the seller
// (offer at their price, ask for photos of a sample and the pickup spot). It NEVER sends anything or contacts anyone: the draft
// appears in the control room under "Drafts" and as a Telegram ping, and you copy it yourself.
// Auth: x-hook-secret or x-run-token.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });

// Owner feed (light split, Dec 2026): detail goes to bot_log, which the owner reads with /log in the bot or on the
// control page. Only "urgent" items also ping the owner's Telegram; everything else is summed up in the daily note.
async function ownerLog(level: "info" | "needs" | "urgent", title: string, body: string) {
  await admin.from("bot_log").insert({ biz: "bulk", agent: "procurement", level, title: title.slice(0, 140), body: body.slice(0, 4000) }).then(() => {}, () => {});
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
  const { data: msgs } = await admin.from("agent_bus").select("*").eq("to_agent", "procurement").eq("status", "new").order("id").limit(10);
  let made = 0;
  for (const m of msgs || []) {
    const lotId = m.payload?.lot;
    const { data: l } = lotId ? await admin.from("lots").select("*").eq("id", lotId).maybeSingle() : { data: null };
    if (!l) { await admin.from("agent_bus").update({ status: "failed", result: { error: "lot not found" }, done_at: new Date().toISOString() }).eq("id", m.id); continue; }
    const what = String(l.contents || l.post_text || "your lot").replace(/\s+/g, " ").slice(0, 90);
    const n = l.est_low ? ` (about ${l.est_low.toLocaleString()} cards)` : "";
    const body = [`Hi${l.seller ? " @" + l.seller : ""}, saw your post: "${what}"${n}.`,
      `I'm keen${l.price ? " at S$" + l.price : ""}. Before I commit, could you send a photo of the pile and a few cards from the middle, and tell me where and when I can collect?`,
      "I can pay on pickup. Thanks!"].join("\n\n");
    await admin.from("drafts").insert({ agent: "procurement", kind: "offer", title: `Offer for lot #${l.id}${l.price ? " (S$" + l.price + ")" : ""}`, body, link: l.link });
    await admin.from("agent_bus").update({ status: "done", result: { drafted: true }, done_at: new Date().toISOString() }).eq("id", m.id);
    await tell(`✍️ Offer draft ready for lot #${l.id}. It is NOT sent. Copy it from the control room: https://janksmarket.sg/control/`, "needs");
    made++;
  }
  await mark("procurement", { status: "idle", current_task: null, last_run: new Date().toISOString(), last_summary: `${made} offer draft(s)`, last_error: null });
  return json({ ok: true, made });
});
