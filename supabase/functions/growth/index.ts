// Growth and SEO agent (no AI, no cost). Daily: reads the sitemap, notes which pages are new or gone, opens every new page and
// the ones checked longest ago (so the whole site is covered every few days) and checks each answers 200, has a title and
// meta description of a sensible length, points its canonical link at itself and isn't noindex. Reports only what changed, to
// bot_log. It can see whether pages are fit to be indexed, not whether Google has indexed them (only Search Console shows that).
// If the IndexNow key file is on the site, new pages are also sent to IndexNow (Bing and others; Google doesn't take part).
// Refinement (after the audit: ranks the cards most worth ranking for (listings + 5 x alerts, i.e. what we have and what people hunt),
// opens each one's page and records what it is missing (the card name, "Singapore", a set, a description of the right length) in seo_targets,
// so the weekly note lists the top keyword targets and their gaps. Still no AI and no cost.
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

const SITE = "https://janksmarket.sg";   // the canonical address, the same one the sitemap is written with (scripts/section-pages.mjs)
const INDEXNOW_KEY = "7c1f0b5e2a9d4c6e8b3f1a2d9e4c7b60";   // public by design: the same text sits in public/<key>.txt
Deno.serve(async (req) => {
  if (!(await authed(req))) return json({ error: "no" }, 401);
  await mark("growth", { status: "working", current_task: "Checking pages" });
  const problems: string[] = [], lines: string[] = []; let checked = 0, fresh = 0;
  try {
    const sm = await (await fetch(`${SITE}/sitemap.xml`, { signal: AbortSignal.timeout(15000) })).text();
    const urls = [...new Set([...sm.matchAll(/<loc>([^<]+)<\/loc>/g)].map(x => x[1].replace(/&amp;/g, "&")))].filter(u => u.startsWith(SITE + "/"));
    if (!urls.length) throw new Error("sitemap is empty or unreadable");
    if (urls.some(u => /\/control\b/.test(u))) problems.push("Sitemap lists /control/ (should never)");
    const robots = await (await fetch(`${SITE}/robots.txt`, { signal: AbortSignal.timeout(10000) })).text().catch(() => "");
    if (/^disallow:\s*\/\s*$/im.test(robots)) problems.push("robots.txt blocks the whole site");
    if (!/^sitemap:/im.test(robots)) problems.push("robots.txt doesn't name the sitemap");

    const have = new Map<string, any>();
    for (let from = 0; from < 50000; from += 1000) {
      const { data: pg, error } = await admin.from("seo_pages").select("url,checked_at,issues,gone_at").order("url").range(from, from + 999);
      if (error) throw new Error(error.message);
      for (const r of pg || []) have.set(r.url, r);
      if ((pg?.length || 0) < 1000) break;
    }
    const baseline = have.size === 0, now = new Date().toISOString();
    const added = urls.filter(u => !have.has(u) || have.get(u).gone_at), inMap = new Set(urls);
    const gone = [...have.values()].filter(r => !r.gone_at && !inMap.has(r.url)).map(r => r.url);
    fresh = baseline ? 0 : added.length;
    for (let i = 0; i < added.length; i += 500) {
      const { error } = await admin.from("seo_pages").upsert(added.slice(i, i + 500).map(u => ({ url: u, gone_at: null, checked_at: null, ...(baseline ? {} : { first_seen: now }) })));
      if (error) throw new Error(error.message);
    }
    for (let i = 0; i < gone.length; i += 100) await admin.from("seo_pages").update({ gone_at: now }).in("url", gone.slice(i, i + 100));

    // new pages first (up to 150), then never-checked, then the ones checked longest ago
    const age = (u: string) => have.get(u)?.checked_at || "";
    const older = urls.filter(u => !added.includes(u)).sort((a, b) => age(a).localeCompare(age(b)));
    const newFirst = baseline ? [] : added.slice(0, 150);
    const main = urls.slice(0, 6).filter(u => !newFirst.includes(u));
    const pool = [...new Set([...newFirst, ...main, ...(baseline ? added : []), ...older])].slice(0, 260);

    const headOf = async (r: Response) => {   // only the <head> is needed, and the app pages are large
      const rd = r.body!.pipeThrough(new TextDecoderStream()).getReader(); let h = "";
      for (;;) { const { value, done } = await rd.read(); if (done) break; h += value; const e = h.indexOf("</head>", Math.max(0, h.length - value.length - 8)); if (e >= 0 || h.length > 600000) break; }
      rd.cancel().catch(() => {});
      const e = h.indexOf("</head>"); return e >= 0 ? h.slice(0, e) : h;
    };
    const un = (t: string) => t.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&").trim();
    const results: any[] = [];
    const started = Date.now();
    for (let i = 0; i < pool.length && Date.now() - started < 90000; i += 8) await Promise.all(pool.slice(i, i + 8).map(async u => {
      const issues: string[] = []; let status = 0, title = "", desc = "";
      try {
        const r = await fetch(u, { signal: AbortSignal.timeout(15000) }); status = r.status; checked++;
        if (!r.ok) { issues.push(`answered ${r.status}`); r.body?.cancel().catch(() => {}); }
        else {
          const h = await headOf(r);
          title = un(/<title>([^<]*)/i.exec(h)?.[1] || "");
          desc = un(/<meta[^>]+name="description"[^>]+content="([^"]*)"/i.exec(h)?.[1] || "");
          const canon = /<link[^>]+rel="canonical"[^>]+href="([^"]*)"/i.exec(h)?.[1] || "";
          if (title.length < 3) issues.push("no title");
          if (desc.length < 20) issues.push("no description"); else if (desc.length > 165) issues.push("long description");
          if (title.length > 65) issues.push("long title");
          if (!canon) issues.push("no canonical"); else if (un(canon) !== u) issues.push("canonical points elsewhere");
          if (/<meta[^>]+name="robots"[^>]+noindex/i.test(h)) issues.push("noindex");
        }
      } catch { issues.push("didn't load"); }
      results.push({ url: u, status, title: title || null, description: desc || null, issues, checked_at: new Date().toISOString() });
    }));
    for (let i = 0; i < results.length; i += 200) { const { error } = await admin.from("seo_pages").upsert(results.slice(i, i + 200)); if (error) throw new Error(error.message); }

    // what changed since the last check of the same page. Lengths are tune-ups, everything else is a problem.
    const tune = (x: string) => x.startsWith("long ");
    const path = (u: string) => u.slice(SITE.length) || "/";
    let fixed = 0;
    for (const r of results) {
      const before: string[] = have.get(r.url)?.issues || [];
      for (const x of r.issues.filter((x: string) => !tune(x) && !before.includes(x))) problems.push(`${path(r.url)}: ${x}`);
      fixed += before.filter(x => !r.issues.includes(x)).length;
    }
    // site-wide picture from the latest check of every page still listed
    const all: any[] = [];
    for (let from = 0; from < 50000; from += 1000) {
      const { data: pg } = await admin.from("seo_pages").select("url,title,issues,checked_at").is("gone_at", null).order("url").range(from, from + 999);
      all.push(...(pg || [])); if ((pg?.length || 0) < 1000) break;
    }
    const done = all.filter(r => r.checked_at), count = (x: string) => done.filter(r => r.issues?.includes(x)).length;
    const titles = new Map<string, number>(); for (const r of done) if (r.title) titles.set(r.title, (titles.get(r.title) || 0) + 1);
    const dupes = [...titles.values()].filter(n => n > 1).reduce((a, n) => a + n, 0);
    const open = done.filter(r => (r.issues || []).some((x: string) => !tune(x))).length;
    lines.push(`Sitemap: ${urls.length} pages${baseline ? " (first daily check)" : `, ${added.length} new and ${gone.length} gone since the last check`}.`,
      `Checked ${checked} today, ${done.length} of ${urls.length} so far. Pages with a problem: ${open}${fixed ? `; ${fixed} issue(s) fixed since last time` : ""}.`,
      `To tune: ${count("long title")} long titles, ${count("long description")} long descriptions, ${dupes} pages sharing a title.`);
    // IndexNow: only once the key file is live on the site
    if (!baseline && added.length) {
      const k = await fetch(`${SITE}/${INDEXNOW_KEY}.txt`, { signal: AbortSignal.timeout(10000) }).then(async r => r.ok && (await r.text()).trim() === INDEXNOW_KEY).catch(() => false);
      if (k) {
        const r = await fetch("https://api.indexnow.org/indexnow", { method: "POST", headers: { "content-type": "application/json; charset=utf-8" }, signal: AbortSignal.timeout(15000),
          body: JSON.stringify({ host: new URL(SITE).host, key: INDEXNOW_KEY, keyLocation: `${SITE}/${INDEXNOW_KEY}.txt`, urlList: added.slice(0, 1000) }) }).catch(() => null);
        lines.push(r?.ok ? `Told IndexNow (Bing) about ${Math.min(added.length, 1000)} new pages.` : `IndexNow didn't accept the new pages (${r?.status ?? "no answer"}).`);
      }
    }
  } catch (e) { problems.push("Page check failed: " + String((e as Error).message).slice(0, 120)); }
  // ---- refinement: which cards matter most, and is their page doing its job? ----
  let refined = "";
  try {
    const slugOf = (n: string) => String(n).normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
    // the database returns at most 1000 rows per request, so read the listings page by page
    const ls: { card_name: string; set_name: string | null }[] = [];
    for (let from = 0; from < 20000; from += 1000) {
      const { data: pg } = await admin.from("listings").select("card_name,set_name").eq("status", "active").eq("mod_hold", false).gt("price", 0).gt("expires_at", new Date().toISOString()).order("id").range(from, from + 999);
      ls.push(...(pg || [])); if ((pg?.length || 0) < 1000) break;
    }
    const { data: al } = await admin.from("alerts").select("words").eq("active", true).limit(2000);
    const cards = new Map<string, { name: string; listed: number; sets: Set<string> }>();
    for (const l of ls || []) { const k = slugOf(l.card_name); if (!k) continue; const c = cards.get(k) || { name: l.card_name, listed: 0, sets: new Set<string>() }; c.listed++; if (l.set_name && l.set_name.length > 5) c.sets.add(l.set_name); cards.set(k, c); }
    const ranked = [...cards.entries()].map(([k, c]) => {
      const w = k.split("-"); const hits = (al || []).filter(a => Array.isArray(a.words) && a.words.length && a.words.every((x: string) => w.includes(String(x).toLowerCase()))).length;
      return { k, ...c, alerts: hits, score: c.listed + 5 * hits };
    }).sort((a, b) => b.score - a.score).slice(0, 12);
    const report: string[] = [];
    for (const t of ranked) {
      const gaps: string[] = []; let title = "", desc = "";
      try {
        const h = await (await fetch(`${SITE}/card/${t.k}/`, { signal: AbortSignal.timeout(15000) })).text();
        title = (/<title>([^<]*)/i.exec(h)?.[1] || "").trim();
        desc = (/<meta[^>]+name="description"[^>]+content="([^"]*)"/i.exec(h)?.[1] || "").trim();
        const lower = (title + " " + desc).toLowerCase(), nm = t.name.toLowerCase().replace(/'/g, "&#39;");
        if (!lower.includes(t.name.toLowerCase()) && !lower.includes(nm)) gaps.push("card name missing from title/description");
        if (!/singapore/i.test(title)) gaps.push("title lacks 'Singapore'");
        if (t.sets.size && ![...t.sets].some(x => desc.toLowerCase().includes(x.toLowerCase().replace(/'/g, "&#39;")))) gaps.push("description names no set");
        if (desc.length < 80) gaps.push(`description short (${desc.length})`); if (desc.length > 160) gaps.push(`description long (${desc.length})`);
        if (title.length > 70) gaps.push(`title long (${title.length})`);
      } catch { gaps.push("page not reachable yet (new card, next deploy)"); }
      await admin.from("seo_targets").upsert({ slug: t.k, card_name: t.name, listed: t.listed, alerts: t.alerts, score: t.score, sets: [...t.sets].slice(0, 12), gaps, page_title: title || null, page_desc: desc || null, checked_at: new Date().toISOString() });
      report.push(`• ${t.name} (${t.listed} listed${t.alerts ? `, ${t.alerts} alert${t.alerts === 1 ? "" : "s"}` : ""}): ${gaps.length ? gaps.join("; ") : "page looks good"}`);
    }
    // the full list only on Mondays; other days it would repeat itself
    if (new Date(Date.now() + 8 * 36e5).getUTCDay() === 1) refined = `\n\nTop keyword targets (listings + 5 x alerts):\n${report.join("\n")}`;
  } catch (e) { refined = `\n\n(keyword refinement failed: ${String((e as Error).message).slice(0, 80)})`; }
  const summary = problems.length ? `${problems.length} new SEO problem(s), ${checked} pages checked` : `${checked} pages checked, no new problems${fresh ? `, ${fresh} new pages` : ""}`;
  const todo = problems.length ? `\n\nNew problems:\n${problems.slice(0, 10).map(p => "• " + p).join("\n")}${problems.length > 10 ? `\n…and ${problems.length - 10} more` : ""}` : "";
  await tell(`Growth/SEO: ${summary}\n${lines.join("\n")}${todo}${refined}\n\nThis checks pages are fit to index. Whether Google has indexed them shows only in Search Console.`,
    problems.length ? "needs" : "info", `🔎 SEO: ${summary}`);
  await admin.from("agent_log").insert({ actor: "growth", kind: "seo", action: "seo_audit", summary, detail: { problems: problems.slice(0, 40) } });
  await mark("growth", { status: "idle", current_task: null, last_run: new Date().toISOString(), last_summary: summary, last_error: null });
  return json({ ok: true, checked, problems });
});
