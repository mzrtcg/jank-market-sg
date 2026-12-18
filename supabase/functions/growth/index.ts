// Growth and SEO agent (no AI, no cost). Weekly: opens every URL in the sitemap and checks it answers 200, has a title, a meta
// description and a canonical link, isn't accidentally noindex, and that no private page (/control/) is listed. Reports problems
// to the admin on Telegram and the activity log. Reads public pages only.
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
const tell = async (text: string) => {
  const t = Deno.env.get("TG_BOT_TOKEN"), chat = Deno.env.get("TG_ADMIN_CHAT");
  if (t && chat) await fetch(`https://api.telegram.org/bot${t}/sendMessage`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ chat_id: chat, text: text.slice(0, 4000), disable_web_page_preview: true }) }).catch(() => {});
};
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
    const pool = urls.slice(0, 60);
    for (let i = 0; i < pool.length; i += 5) await Promise.all(pool.slice(i, i + 5).map(async u => {
      try {
        const r = await fetch(u, { signal: AbortSignal.timeout(15000) }); checked++;
        if (!r.ok) { problems.push(`${u} answered ${r.status}`); return; }
        const h = await r.text(), short = u.replace(SITE, "") || "/";
        if (!/<title>[^<]{3,}/i.test(h)) problems.push(`${short}: no title`);
        if (!/<meta[^>]+name=["']description["'][^>]+content=["'][^"']{20,}/i.test(h)) problems.push(`${short}: no meta description`);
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
