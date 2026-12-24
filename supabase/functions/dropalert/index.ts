// Drop alert for the owner only. The watcher in the Telegram reader job (tools/tg_watch.py) asks what to watch and reports hits here,
// and the owner bot messages the owner's own private chat. It never writes to the watched group or to anyone else.
// Auth: x-run-token. What to watch is private (not in this public repo): import_settings "drop_alert" = JSON {chat, topic, msg, who, until}.
// Remove that row (or set "until" in the past) to stop. Calls: {config:true} and {alert:{key, strong, head, text, link}}.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
const BOT = Deno.env.get("TG_BOT_TOKEN") || "", OWNER = String(Deno.env.get("TG_OWNER_CHAT") || Deno.env.get("TG_ADMIN_CHAT") || "").trim();

async function send(text: string, silent = false) {
  const r = await fetch(`https://api.telegram.org/bot${BOT}/sendMessage`, { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ chat_id: OWNER, text: text.slice(0, 3500), disable_web_page_preview: true, disable_notification: silent }), signal: AbortSignal.timeout(10000) }).catch(() => null);
  return !!r?.ok;
}

Deno.serve(async (req) => {
  const tok = req.headers.get("x-run-token");
  if (!tok || (await admin.rpc("check_run_token", { t: tok })).data !== true) return json({ error: "no" }, 401);
  const b = await req.json().catch(() => ({}));
  if (b.config) {
    const { data } = await admin.from("import_settings").select("value").eq("key", "drop_alert").maybeSingle();
    try { return json({ config: data?.value ? JSON.parse(data.value) : null }); } catch { return json({ config: null }); }
  }
  const a = b.alert; if (!a?.key) return json({ error: "nothing to do" }, 400);
  if (!/^\d+$/.test(OWNER)) return json({ error: "no private owner chat set" }, 500);   // never a group
  const key = String(a.key).slice(0, 100), since = (min: number) => new Date(Date.now() - min * 60000).toISOString();
  const { data: had } = await admin.from("bot_log").select("id").eq("agent", "dropalert").eq("title", key).limit(1);
  if (had?.length) return json({ sent: false, why: "already sent" });
  const { data: recent } = await admin.from("bot_log").select("level, at, title").eq("agent", "dropalert").gte("at", since(60)).limit(60);
  const strong = a.strong === true;
  if (!strong && (recent?.length || 0) >= 20) return json({ sent: false, why: "hourly cap" });
  // weaker matches ring once, then arrive silently for 10 minutes so a busy chat can't bury the real one
  const silent = !strong && (recent || []).some(x => x.level === "info" && x.title.startsWith("m:") && x.at >= since(10)) && key.startsWith("m:");
  const link = /^https:\/\/t\.me\/c\/[\d/]+$/.test(String(a.link)) ? String(a.link) : "";
  const msg = [String(a.head || "").slice(0, 200), String(a.text || "").slice(0, 700), link].filter(Boolean).join("\n\n");
  if (!(await send(msg, silent))) return json({ sent: false, why: "Telegram refused the message" }, 502);
  if (strong) for (let i = 0; i < 2; i++) { await new Promise(r => setTimeout(r, 7000)); await send(`⏰ WAKE UP: possible 30th drop\n${link}`); }
  await admin.from("bot_log").insert({ biz: "market", agent: "dropalert", level: strong ? "needs" : "info", title: key, body: (key.startsWith("m:") ? link : msg).slice(0, 1500) });
  return json({ sent: true });
});
