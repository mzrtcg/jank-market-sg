// Weekly "Jank Radar" (no AI, no cost): which cheap-rarity cards (common/uncommon/rare/holo) in the newest English sets still carry real value, from TCGCSV
// (a free daily mirror of TCGplayer prices), plus what is being listed and sold on Janks Market itself (incl. cards sellers cross off as sold).
// Sent to the admin on the Telegram bot. Auth: x-hook-secret or x-run-token. Called weekly by pg_cron.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });

// Owner feed (light split, Dec 2026): detail goes to bot_log, which the owner reads with /log in the bot or on the
// control page. Only "urgent" items also ping the owner's Telegram; everything else is summed up in the daily note.
async function ownerLog(level: "info" | "needs" | "urgent", title: string, body: string) {
  await admin.from("bot_log").insert({ biz: "shared", agent: "radar", level, title: title.slice(0, 140), body: body.slice(0, 4000) }).then(() => {}, () => {});
  if (level !== "urgent") return true;
  const t = Deno.env.get("TG_BOT_TOKEN"), chat = Deno.env.get("TG_ADMIN_CHAT"); if (!t || !chat) return false;
  const r = await fetch(`https://api.telegram.org/bot${t}/sendMessage`, { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ chat_id: chat, text: title.slice(0, 500), disable_web_page_preview: true }), signal: AbortSignal.timeout(8000) }).catch(() => null);
  return !!r?.ok;
}

const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
const CHEAP = new Set(["common", "uncommon", "rare", "holo rare"]), MIN_USD = 1, SETS = 4, PER_SET = 6;
async function authed(req: Request) {
  const tok = req.headers.get("x-run-token"), sec = req.headers.get("x-hook-secret");
  if (tok) { const { data } = await admin.rpc("check_run_token", { t: tok }); if (data === true) return true; }
  if (sec) { const { data } = await admin.rpc("agent_hook_ok", { s: sec }); if (data === true) return true; }
  return false;
}
const get = async (p: string) => (await (await fetch(`https://tcgcsv.com/tcgplayer/3/${p}`, { headers: { "user-agent": "janksmarket.sg radar (weekly)" }, signal: AbortSignal.timeout(25000) })).json()).results as any[];
const ext = (p: any, k: string) => (p.extendedData || []).find((e: any) => e.name === k)?.value as string | undefined;

Deno.serve(async (req) => {
  if (!(await authed(req))) return json({ error: "no" }, 401);
  const out: string[] = ["📈 Jank Radar (weekly)"];
  try {
    const groups = (await get("groups")).filter(g => !g.isSupplemental && new Date(g.publishedOn) <= new Date() && /^(ME|SV|SWSH|SM)\d/i.test(g.name)).sort((a, b) => +new Date(b.publishedOn) - +new Date(a.publishedOn)).slice(0, SETS);
    for (const g of groups) {
      const [prods, prices] = await Promise.all([get(`${g.groupId}/products`), get(`${g.groupId}/prices`)]);
      const best = new Map<number, number>(); for (const p of prices) if (p.marketPrice > (best.get(p.productId) || 0)) best.set(p.productId, p.marketPrice);
      const hits = prods.map(p => ({ n: String(p.name).replace(/\s*\(\d+\)\s*$/, ""), r: ext(p, "Rarity") || "", no: ext(p, "Number") || "", usd: best.get(p.productId) || 0 }))
        .filter(x => CHEAP.has(x.r.toLowerCase()) && x.usd >= MIN_USD).sort((a, b) => b.usd - a.usd);
      out.push(`\n${g.name} (${g.abbreviation}): ${hits.length} cheap-rarity cards ≥ US$${MIN_USD}`);
      for (const h of hits.slice(0, PER_SET)) out.push(`• ${h.n} ${h.no ? "#" + h.no.split("/")[0] : ""} (${h.r}) US$${h.usd.toFixed(2)}`);
      await new Promise(r => setTimeout(r, 1200));
    }
  } catch (e) { out.push(`\n(price source unavailable this week: ${String((e as Error).message || e).slice(0, 80)})`); }

  // local demand
  const since = new Date(Date.now() - 14 * 864e5).toISOString();
  const { data: ls } = await admin.from("listings").select("card_name,status,price").eq("source", "tgphoto").gte("created_at", since).limit(5000);
  const tally = (st: string) => { const m = new Map<string, number>(); for (const l of ls || []) if (l.status === st) m.set(l.card_name, (m.get(l.card_name) || 0) + 1); return [...m].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([n, c]) => `${n} ×${c}`).join(", ") || "none yet"; };
  out.push(`\n🇸🇬 Last 14 days on Janks Market\nMost listed: ${tally("active")}\nMarked sold: ${tally("sold")}`);
  out.push("\nArtist and eBay-sold views come later (needs a card-data key).");
  await ownerLog("info", "Jank Radar: weekly set and demand report", out.join("\n"));
  return json({ ok: true, lines: out.length });
});
