// Daily watch over the agents (no AI, no cost): what they did in the last 24h, anything that looks broken, and the auto-listing trust threshold.
// The threshold (import_settings 'auto_conf', 0.5-0.85, default 0.7) is tuned here by a simple rule, at most once a week:
//   up 0.05 if auto-listed text-list cards drew 2+ reports (and 10%+ of them) in 7 days; down 0.05 if there were none and doubtful cards sat just under the line.
// Sent to the admin on the Telegram bot. Auth: x-hook-secret or x-run-token. Called daily by pg_cron.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });

// Owner feed (light split, Dec 2026): detail goes to bot_log, which the owner reads with /log in the bot or on the
// control page. Only "urgent" items also ping the owner's Telegram; everything else is summed up in the daily note.
async function ownerLog(level: "info" | "needs" | "urgent", title: string, body: string) {
  await admin.from("bot_log").insert({ biz: "shared", agent: "watch", level, title: title.slice(0, 140), body: body.slice(0, 4000) }).then(() => {}, () => {});
  if (level !== "urgent") return true;
  const t = Deno.env.get("TG_BOT_TOKEN"), chat = Deno.env.get("TG_ADMIN_CHAT"); if (!t || !chat) return false;
  const r = await fetch(`https://api.telegram.org/bot${t}/sendMessage`, { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ chat_id: chat, text: title.slice(0, 500), disable_web_page_preview: true }), signal: AbortSignal.timeout(8000) }).catch(() => null);
  return !!r?.ok;
}

const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
const hrs = (n: number) => new Date(Date.now() - n * 36e5).toISOString();
async function authed(req: Request) {
  const tok = req.headers.get("x-run-token"), sec = req.headers.get("x-hook-secret");
  if (tok) { const { data } = await admin.rpc("check_run_token", { t: tok }); if (data === true) return true; }
  if (sec) { const { data } = await admin.rpc("agent_hook_ok", { s: sec }); if (data === true) return true; }
  return false;
}
const setting = async (k: string) => (await admin.from("import_settings").select("value").eq("key", k).maybeSingle()).data?.value as string | undefined;
const count = async (q: PromiseLike<{ count: number | null }>) => (await q).count ?? 0;

Deno.serve(async (req) => {
  if (!(await authed(req))) return json({ error: "no" }, 401);
  const lines: string[] = [], warn: string[] = [];
  const { data: logs } = await admin.from("agent_log").select("at,actor,action,summary").gte("at", hrs(24)).order("at", { ascending: false }).limit(400);
  const L = logs || [];
  const reads = L.filter(x => /^Read \d+ Telegram groups/.test(x.summary));
  const autos = L.filter(x => x.action === "auto_list"), skips = L.filter(x => x.action === "auto_skip");
  const num = (re: RegExp) => autos.reduce((n, x) => n + (+(x.summary.match(re)?.[1] || 0)), 0);
  const live = num(/(\d+) live/), held = num(/(\d+) held/), doubt = num(/(\d+) doubtful/), slabs = num(/(\d+) slab/), sold = num(/(\d+) marked sold/);

  // watchdog
  const lastRead = (await admin.from("agent_log").select("at").like("summary", "Read % Telegram groups%").order("at", { ascending: false }).limit(1)).data?.[0]?.at;
  if (!lastRead || Date.now() - +new Date(lastRead) > 8 * 36e5) warn.push(`Telegram reader hasn't reported in over 8h (last: ${lastRead ? new Date(lastRead).toISOString().slice(0, 16) : "never"}). Check the GitHub Action.`);
  const day = new Date(Date.now() + 8 * 36e5).toISOString().slice(0, 10), calls = +(await setting(`auto_day_${day}`) || 0);
  if (calls >= 10) warn.push("Auto-listing hit its daily cap of 10 lists.");
  const heldQueue = await count(admin.from("listings").select("id", { count: "exact", head: true }).eq("status", "active").eq("mod_hold", true));
  const openReports = await count(admin.from("reports").select("id", { count: "exact", head: true }).eq("status", "open"));
  if (openReports) warn.push(`${openReports} open report(s) waiting on the site.`);

  // trust threshold tuning
  const thr = Math.min(0.85, Math.max(0.5, +(await setting("auto_conf") || 0.7)));
  const { data: auto7 } = await admin.from("listings").select("id").eq("source", "tgphoto").eq("status", "active").eq("mod_hold", false).like("notes", "%price as written there%").gte("created_at", hrs(168)).limit(2000);
  const ids = (auto7 || []).map(x => x.id), n7 = ids.length;
  let bad = 0; if (ids.length) bad = (await admin.from("reports").select("listing_id").in("listing_id", ids).gte("created_at", hrs(168))).data?.length || 0;
  const changed = await setting("auto_conf_changed"), canChange = !changed || Date.now() - +new Date(changed) > 7 * 864e5;
  let newThr = thr, why = "";
  if (canChange && n7 >= 20) {
    if (bad >= 2 && bad / n7 >= 0.1) { newThr = Math.min(0.85, +(thr + 0.05).toFixed(2)); why = `${bad} reports on ${n7} auto-listed cards this week`; }
    else if (bad === 0) {
      const { data: rv } = await admin.from("import_settings").select("value").like("key", "autoreview_%").limit(200);
      let near = 0; for (const r of rv || []) try { near += (JSON.parse(r.value).rows || []).filter((x: any) => x.kind === "single" && x.conf >= thr - 0.1 && x.conf < thr).length; } catch { /* skip */ }
      if (near >= 3) { newThr = Math.max(0.5, +(thr - 0.05).toFixed(2)); why = `no reports on ${n7} auto-listed cards, and ${near} doubtful cards were just under the line`; }
    }
    if (newThr !== thr) { await admin.from("import_settings").upsert([{ key: "auto_conf", value: String(newThr) }, { key: "auto_conf_changed", value: new Date().toISOString() }]); await admin.from("agent_log").insert({ actor: "importer", kind: "import", action: "trust_changed", summary: `Auto-listing trust ${Math.round(thr * 100)}% -> ${Math.round(newThr * 100)}%: ${why}.` }); }
  }

  lines.push("🛰 Agents, last 24h");
  lines.push(`Telegram reader: ${reads.length} run(s)${lastRead ? `, last ${new Date(lastRead).toISOString().slice(11, 16)} UTC` : ""}`);
  lines.push(`Text lists: ${autos.length} auto-listed (${live} live, ${held} held, ${slabs} slab skipped, ${doubt} doubtful, ${sold} sold), ${skips.length} skipped (not singles/etc), ~${calls} Haiku call(s) today`);
  lines.push(`Needs you: ${heldQueue} held card(s)`);
  lines.push(`Trust threshold: ${Math.round(newThr * 100)}%${newThr !== thr ? ` (was ${Math.round(thr * 100)}%: ${why})` : n7 ? ` (${n7} auto-listed this week, ${bad} reported)` : ""}`);
  if (warn.length) lines.push("\n⚠️ " + warn.join("\n⚠️ "));
  else lines.push("\nAll quiet.");
  await ownerLog(warn.length ? "needs" : "info", warn.length ? `Agent health: ${warn.length} problem(s). ${warn[0]}` : "Agent health: all quiet", lines.join("\n"));
  return json({ ok: true, thr: newThr, warn: warn.length });
});
