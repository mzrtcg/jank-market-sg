// Growth and SEO agent (no AI, no cost). Weekly: opens every URL in the sitemap and checks it answers 200, has a title, a meta
// description and a canonical link, isn't accidentally noindex, and that no private page (/control/) is listed. Reports problems
// to the admin on Telegram and the activity log. Reads public pages only.
// Auth: x-hook-secret or x-run-token.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });

// Owner feed (light split, Dec 2026): detail goes to bot_log, which the owner reads with /log in the bot or on the
// control page. Only "urgent" items also ping the owner's Telegram; everything else is summed up in the daily note.
async function ownerLog(level: "info" | "needs" | "urgent", title: string, body: string) {
  await admin.from("bot_log").insert({ biz: "market", agent: "growth", level, title: title.slice(0, 140), body: body.slice(0, 4000) }).then(() => {}, () => {});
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

const SITE = Deno.env.get("SITE_URL") || "https://janksmarket.sg";
Deno.serve(async (req) => {
  if (!(await authed(req))) return json({ error: "no" }, 401);
  await mark("growth", { status: "working", current_task: "Checking pages" });
  const problems: string[] = []; let checked = 0, urls: string[] = [];
  try {
    const sm = await (await fetch(`${SITE}/sitemap.xml`, { signal: AbortSignal.timeout(15000) })).text();
    urls = [...sm.matchAll(/<loc>([^<]+)<\/loc>/g)].map(x => x[1]);
    if (!urls.length) problems.push("Sitemap is empty or unreadable");
    if (urls.some(u => /\/control\b/.test(u))) problems.push("Sitemap lists /control/ (should never)");
    // The sitemap has far more card pages than we can open each week: always the first 25 (the main pages), plus an evenly spread sample of the rest, so every kind of page and a different slice of cards gets looked at.
    const rest = urls.slice(25), step = Math.max(1, Math.floor(rest.length / 35)), off = new Date().getUTCDate() % step;
    const pool = [...urls.slice(0, 25), ...rest.filter((_, i) => i % step === off).slice(0, 35)];
    for (let i = 0; i < pool.length; i += 5) await Promise.all(pool.slice(i, i + 5).map(async u => {
      try {
        const r = await fetch(u, { signal: AbortSignal.timeout(15000) }); checked++;
        if (!r.ok) { problems.push(`${u} answered ${r.status}`); return; }
        const h = await r.text(), short = u.replace(SITE, "") || "/";
        if (!/<title>[^<]{3,}/i.test(h)) problems.push(`${short}: no title`);
        if (!/<meta[^>]+name=["']description["'][^>]+content=(?:"[^"]{20,}"|'[^']{20,}')/i.test(h)) problems.push(`${short}: no meta description`);
        if (!/<link[^>]+rel=["']canonical["']/i.test(h)) problems.push(`${short}: no canonical link`);
        if (/<meta[^>]+name=["']robots["'][^>]+noindex/i.test(h)) problems.push(`${short}: marked noindex but listed in sitemap`);
      } catch (e) { problems.push(`${u}: ${String((e as Error).message).slice(0, 60)}`); }
    }));
  } catch (e) { problems.push("Could not read the sitemap: " + String((e as Error).message).slice(0, 80)); }
  const summary = problems.length ? `${problems.length} SEO problem(s) across ${checked} pages` : `All ${checked} sitemap pages look fine`;
  await tell(`🔎 Growth/SEO weekly: ${summary}${problems.length ? "\n" + problems.slice(0, 12).map(p => "• " + p).join("\n") : ""}`);
  await admin.from("agent_log").insert({ actor: "growth", kind: "seo", action: "seo_audit", summary, detail: { problems: problems.slice(0, 40) } });
  await mark("growth", { status: "idle", current_task: null, last_run: new Date().toISOString(), last_summary: summary, last_error: null });
  return json({ ok: true, checked, problems });
});
