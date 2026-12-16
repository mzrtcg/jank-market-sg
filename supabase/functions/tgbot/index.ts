// Telegram bot for the admin: visitor stats (GoatCounter) + site numbers.
//   - Telegram webhook: the admin sends /stats (today + last 7 days) or /stats30. Only TG_ADMIN_CHAT gets answers.
//   - ?digest=1  (pg_cron, every evening): yesterday's summary, sent to the admin.
//   - ?setup=1   (run token): points the bot's webhook here.
//   - ?notify=1  (database hook, x-hook-secret): one message per agent action written to public.agent_log.
// Secrets: TG_BOT_TOKEN, TG_ADMIN_CHAT (shared with tgsync), GOATCOUNTER_TOKEN (GoatCounter API key with "Read statistics" only).
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const URL_ = Deno.env.get("SUPABASE_URL")!;
const db = createClient(URL_, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const BOT = Deno.env.get("TG_BOT_TOKEN") || "", ADMIN = String(Deno.env.get("TG_ADMIN_CHAT") || "");
const GC = "https://amzartcg.goatcounter.com/api/v0", GC_KEY = Deno.env.get("GOATCOUNTER_TOKEN") || "";
const SITE = Deno.env.get("SITE_URL") || "https://janksmarket.sg/";

// webhook secret derived from the bot token, so there's nothing extra to store
const hookSecret = async () => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${BOT}|jank-market-webhook`)))]
  .map(b => b.toString(16).padStart(2, "0")).join("").slice(0, 48);
const send = (chat: string, text: string) => fetch(`https://api.telegram.org/bot${BOT}/sendMessage`, { method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ chat_id: chat, text, disable_web_page_preview: true }), signal: AbortSignal.timeout(10000) });

// Singapore days (UTC+8), rounded to the hour as GoatCounter wants
const SG = 8 * 3600e3;
const sgMidnight = (daysAgo = 0) => { const d = new Date(Date.now() + SG); d.setUTCHours(0, 0, 0, 0); return new Date(d.getTime() - SG - daysAgo * 864e5); };
const iso = (d: Date) => d.toISOString().replace(/\.\d{3}Z$/, "Z");
async function gc(path: string, start: Date, end: Date, extra = "") {
  const r = await fetch(`${GC}${path}?start=${iso(start)}&end=${iso(end)}${extra}`, { headers: { Authorization: `Bearer ${GC_KEY}`, "Content-Type": "application/json" }, signal: AbortSignal.timeout(15000) });
  if (!r.ok) throw new Error(`GoatCounter ${r.status}`);
  return r.json();
}
async function visitors(start: Date, end: Date) {
  const [tot, hits, refs] = await Promise.all([gc("/stats/total", start, end), gc("/stats/hits", start, end, "&limit=5"), gc("/stats/toprefs", start, end, "&limit=5")]);
  return { total: tot.total ?? 0, pages: (hits.hits || []).map((h: { path: string; count: number }) => `${h.path} ${h.count}`), refs: (refs.stats || []).map((s: { name: string; count: number }) => `${s.name || "direct / unknown"} ${s.count}`) };
}
async function siteNumbers(since: Date) {
  const c = async (q: any) => (await q).count ?? 0;
  const [newListings, active, newUsers, offers] = await Promise.all([
    c(db.from("listings").select("id", { count: "exact", head: true }).gte("created_at", iso(since))),
    c(db.from("listings").select("id", { count: "exact", head: true }).eq("status", "active")),
    c(db.from("profiles").select("id", { count: "exact", head: true }).gte("created_at", iso(since)).eq("is_system", false)),
    c(db.from("offers").select("id", { count: "exact", head: true }).gte("created_at", iso(since))).catch(() => 0)]);
  return { newListings, active, newUsers, offers };
}
const list = (xs: string[]) => xs.length ? xs.map(x => `  • ${x}`).join("\n") : "  • none yet";

async function report(kind: "today" | "yesterday" | "week" | "month") {
  const now = new Date(), today = sgMidnight(0);
  const [label, start, end] = kind === "today" ? ["Today so far", today, now] : kind === "yesterday" ? ["Yesterday", sgMidnight(1), today]
    : kind === "week" ? ["Last 7 days", sgMidnight(7), now] : ["Last 30 days", sgMidnight(30), now];
  const parts: string[] = [`📊 Janks Market · ${label}`];
  if (GC_KEY) {
    try {
      const v = await visitors(start as Date, end as Date);
      parts.push(`👀 Visitors: ${v.total}`, `Top pages:\n${list(v.pages)}`, `Came from:\n${list(v.refs)}`);
      if (kind === "today" || kind === "yesterday") { const w = await gc("/stats/total", sgMidnight(7), now); parts.push(`Last 7 days: ${w.total ?? 0} visitors`); }
    } catch (e) { parts.push(`👀 Visitor stats unavailable (${(e as Error).message})`); }
  } else parts.push("👀 Visitor stats: add the GOATCOUNTER_TOKEN secret in Supabase to see them here.");
  const s = await siteNumbers(start as Date);
  parts.push(`🃏 New listings: ${s.newListings} · live now: ${s.active}`, `🙋 New accounts: ${s.newUsers}`, `🤝 Offers made: ${s.offers}`, `Full stats: https://amzartcg.goatcounter.com\nSite: ${SITE}`);
  return parts.join("\n\n");
}

// A poster from a Telegram group messages the bot /remove: Telegram itself tells us their username, so no one else can do this for them.
async function tgRemove(chat: string, un: string, isPrivate: boolean) {
  if (!isPrivate) return;
  if (!/^[A-Za-z0-9_]{4,32}$/.test(un)) { await send(chat, "To remove your listings I need your Telegram username (Settings > Username). Set one and send /remove again."); return; }
  const u = un.toLowerCase();
  await db.from("tg_optout").upsert({ username: u, note: "asked the bot" });
  const { data: hid } = await db.from("listings").update({ status: "hidden" }).eq("source", "tgphoto").ilike("source_name", `@${u}`).in("status", ["active", "sold"]).select("id");
  await db.from("agent_log").insert({ actor: "importer", kind: "optout", action: "optout_request", summary: `Telegram poster @${u} asked to be removed: hid ${hid?.length || 0} listing${hid?.length === 1 ? "" : "s"}, won't list them again. (Undo: delete their row in tg_optout and unhide.)` });
  await send(chat, `Done. ${hid?.length ? `I took down ${hid.length} listing${hid.length === 1 ? "" : "s"} of yours and ` : ""}I won't list your posts again. Thanks for letting me know.`);
}
// /takeover: the poster proves who they are through Telegram itself, gets a one-time link (valid a day) to claim their mirrored page on the site
async function tgTakeover(chat: string, un: string, isPrivate: boolean) {
  if (!isPrivate) return;
  if (!/^[A-Za-z0-9_]{4,32}$/.test(un)) { await send(chat, "To take over your page I need your Telegram username (Settings > Username). Set one and send /takeover again."); return; }
  const u = un.toLowerCase();
  const { count } = await db.from("listings").select("id", { count: "exact", head: true }).eq("source", "tgphoto").ilike("source_name", `@${u}`).in("status", ["active", "sold"]);
  const code = Array.from(crypto.getRandomValues(new Uint8Array(10)), b => "abcdefghjkmnpqrstuvwxyz23456789"[b % 31]).join("");
  await db.from("page_claims").insert({ code, username: u });
  await send(chat, `${count ? `I have ${count} of your listings from the group chats on the site.` : "I don't have any listings of yours yet, but you can still set this up."} Open this link (valid for 24 hours), log in, and the page becomes yours. You choose whether I keep adding your group posts automatically or stop:\n${SITE.replace(/\/$/, "")}/#claim-${code}`);
}
// one agent action -> one short message
async function agentPing(id: number) {
  const { data: x } = await db.from("agent_log").select("*").eq("id", id).maybeSingle();
  if (!x) return;
  const sum = String(x.summary || "").slice(0, 300), conf = x.confidence != null ? ` (${Math.round(+x.confidence * 100)}% sure)` : "";
  let card = "";
  if (x.listing_id) { const { data: l } = await db.from("listings").select("card_name, price, source").eq("id", x.listing_id).maybeSingle(); if (l) card = `"${l.card_name}" S$${l.price}${l.source && l.source !== "site" ? ` (${l.source})` : ""}`; }
  const ICON: Record<string, string> = { approve: "✅", import_run: "📥", dismiss_report: "🙅", hold_listing: "⛔", remove_listing: "🗑", warn: "⚠️", needs_human: "❓", error: "💥", scout_run: "🔎", scout_list: "🛍", scout_gone: "💤", optout_request: "🙋" };
  const who = x.actor === "importer" ? "Importer" : x.actor === "scout" ? "Scout" : "Moderator";
  const what = x.action === "approve" ? `approved ${card || "a listing"}` : x.action === "import_run" || x.action === "scout_run" ? "ran" : x.action === "scout_list" ? `listed ${card || "a card"}` : x.action === "scout_gone" ? "found a listing gone" : x.action === "optout_request" ? "handled a removal request" : `${String(x.action || x.kind).replace(/_/g, " ")}${card ? ` ${card}` : ""}`;
  await send(ADMIN, `${ICON[x.action] || (x.kind === "error" ? "💥" : "🤖")} ${who} ${what}${conf}\n${sum}`);
}

Deno.serve(async req => {
  const qp = new URL(req.url).searchParams;
  if (!BOT || !ADMIN) return new Response("bot not configured", { status: 500 });
  if (qp.get("notify")) {
    const { data: ok } = await db.rpc("agent_hook_ok", { s: req.headers.get("x-hook-secret") ?? "" });
    if (ok !== true) return new Response("forbidden", { status: 403 });
    const b = await req.json().catch(() => ({}));
    await agentPing(+b.id).catch(() => {});
    return new Response("ok");
  }
  // scheduled / admin jobs need a run token
  if (qp.get("digest") || qp.get("setup")) {
    const { data: ok } = await db.rpc("check_run_token", { t: req.headers.get("x-run-token") || "" });
    if (ok !== true) return new Response("forbidden", { status: 403 });
    if (qp.get("setup")) {
      const r = await fetch(`https://api.telegram.org/bot${BOT}/setWebhook`, { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ url: `${URL_}/functions/v1/tgbot`, secret_token: await hookSecret(), allowed_updates: ["message"], drop_pending_updates: true }) });
      return new Response(JSON.stringify(await r.json()), { headers: { "content-type": "application/json" } });
    }
    await send(ADMIN, await report("yesterday"));
    return new Response("sent");
  }
  // Telegram webhook
  if (req.headers.get("x-telegram-bot-api-secret-token") !== await hookSecret()) return new Response("forbidden", { status: 403 });
  const u = await req.json().catch(() => ({}));
  const msg = u?.message, chat = String(msg?.chat?.id ?? ""), text = String(msg?.text || "").trim().toLowerCase();
  if (!chat) return new Response("ok");
  if (chat !== ADMIN) {
    const c0 = text.split(/[\s@]/)[0];
    if (c0 === "/remove" || c0 === "/stop") await tgRemove(chat, String(msg?.from?.username || ""), msg?.chat?.type === "private");
    else if (c0 === "/takeover" || c0 === "/claim") await tgTakeover(chat, String(msg?.from?.username || ""), msg?.chat?.type === "private");
    else if (msg?.chat?.type === "private") await send(chat, "Janks Market SG (janksmarket.sg) lists cards that people post for sale in Singapore Pokémon Telegram groups, with a link back to you. If you'd rather not be listed, send /remove from your own Telegram account and I'll take your listings down and stop listing you. To manage them yourself instead, send /takeover.");
    return new Response("ok");
  }
  const cmd = text.split(/[\s@]/)[0];
  const reply = cmd === "/stats" || cmd === "/today" ? await report("today")
    : cmd === "/yesterday" ? await report("yesterday") : cmd === "/week" || cmd === "/stats7" ? await report("week") : cmd === "/stats30" || cmd === "/month" ? await report("month")
    : "Commands:\n/stats - today so far\n/yesterday\n/week - last 7 days\n/month - last 30 days\n\nYou also get a summary every evening, plus a ping whenever an agent does something.";
  await send(ADMIN, reply);
  return new Response("ok");
});
