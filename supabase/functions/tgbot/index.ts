// Telegram bot for the admin: visitor stats (GoatCounter) + site numbers.
//   - Telegram webhook: the admin sends /stats (today + last 7 days) or /stats30. Only TG_ADMIN_CHAT gets answers.
//   - /raikou <name, set or number> (admin only): the admin's Raikou collection list with card picture and prices (raikou.ts).
//   - /lot <link> <post text> (admin only, optionally as a screenshot's caption): hands a bulk lot found by hand, e.g. on Facebook Marketplace, to Sourcing (lot.ts).
//   - ?digest=1  (pg_cron, 9:40 PM SGT): the daily owner note - what needs the owner in each business, in a few lines.
//   - /log [market|bulk|needs|agent|number] (admin only): agent detail from public.bot_log, which agents write instead of pinging.
//   - ?setup=1   (run token): points the bot's webhook here.
//   - ?notify=1  (database hook, x-hook-secret): agent actions that need the owner go to public.bot_log (no Telegram ping).
// Secrets: TG_BOT_TOKEN, TG_ADMIN_CHAT (shared with tgsync), GOATCOUNTER_TOKEN (GoatCounter API key with "Read statistics" only).
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import { raikouCmd } from "./raikou.ts";
import { lotCmd } from "./lot.ts";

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
// a picture by URL (Telegram fetches it); false if Telegram couldn't use that URL
const sendPhoto = async (chat: string, photo: string, caption: string) => {
  try {
    const r = await fetch(`https://api.telegram.org/bot${BOT}/sendPhoto`, { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ chat_id: chat, photo, caption }), signal: AbortSignal.timeout(15000) });
    return !!(await r.json().catch(() => ({}))).ok;
  } catch { return false; }
};
// fallback picture for /raikou: a photo from a janksmarket.sg listing of the same card (language + card number)
const raikouListingPhoto = async (c: { lang: string; num: string }) => {
  const k = (s: string) => String(s || "").split("/")[0].toLowerCase().replace(/^([a-z]*)0+(?=\d)/, "$1");
  const { data } = await db.from("listings").select("card_number, lang, image_url").ilike("card_name", "%raikou%").eq("lang", c.lang)
    .not("image_url", "is", null).in("status", ["active", "sold"]).limit(50);
  return (data || []).find(r => k(r.card_number) === k(c.num))?.image_url || null;
};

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
// /manage: a poster controls their mirrored listings from Telegram itself (Telegram tells us their username), no login or link needed.
//   /pause  stop adding new posts (current listings stay until sold, deleted in the group, or expired);  /resume  start again;  /remove  take everything down for good.
async function tgManage(chat: string, un: string, isPrivate: boolean, cmd: string) {
  if (!isPrivate) return;
  if (!/^[A-Za-z0-9_]{4,32}$/.test(un)) { await send(chat, "I need your Telegram username (Settings > Username) to find your listings. Set one and try again."); return; }
  const u = un.toLowerCase();
  const { data: oo } = await db.from("tg_optout").select("note").eq("username", u).maybeSingle();
  const paused = !!oo && String(oo.note || "").startsWith("paused");
  if (cmd === "/pause" || cmd === "/resume") {
    if (cmd === "/pause") { if (!oo) await db.from("tg_optout").upsert({ username: u, note: "paused by the poster via the bot" }); }
    else if (paused) await db.from("tg_optout").delete().eq("username", u);
    else if (oo) { await send(chat, "You asked to be removed earlier, so I won't list you again. If you've changed your mind, message us from the About page on janksmarket.sg."); return; }
    await db.from("agent_log").insert({ actor: "importer", kind: "optout", action: "optout_request", summary: `Telegram poster @${u} ${cmd === "/pause" ? "paused" : "resumed"} automatic listing via the bot.` });
    await send(chat, cmd === "/pause" ? "Paused. I won't add any new posts of yours. Your current listings stay up until you mark them sold or delete the post in the group (I follow that), or they expire. Send /resume to start again, or /remove to take everything down." : "Resumed. I'll add your new buy/sell posts again.");
    return;
  }
  const { count } = await db.from("listings").select("id", { count: "exact", head: true }).eq("source", "tgphoto").ilike("source_name", `@${u}`).in("status", ["active"]);
  await send(chat, `Hi @${un}! ${count ? `I have ${count} active listing${count === 1 ? "" : "s"} of yours from the group chats on janksmarket.sg, each with a link back to you.` : "I don't have any active listings of yours right now."} Prices and photos are copied as you posted them, and when you mark a post sold or delete it, I update the listing too.\n\nYou're in control, from this chat:\n/pause - stop adding my new posts (current ones stay until sold or expired)\n/resume - add my new posts again\n/remove - take everything down and never list me\n\nStatus: ${oo ? (paused ? "paused" : "removed") : "listing automatically"}. Nothing here needs a login.`);
}
// /link JM123456: the code comes from the signed-in user's profile page on the site. Telegram tells us who is sending it, so we can tie that Telegram account to the site account.
async function tgLink(chat: string, from: any, isPrivate: boolean, raw: string) {
  if (!isPrivate) return;
  const c = String(raw || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (!/^JM\d{6}$/.test(c)) { await send(chat, "To link your Telegram to your Janks Market account: log in on janksmarket.sg, open My profile > Link Telegram, then send me the code like this: /link JM123456"); return; }
  const { data: row } = await db.from("tg_link_codes").select("user_id").eq("code", c).is("used_at", null).gt("expires_at", new Date().toISOString()).maybeSingle();
  if (!row) { await send(chat, "That code didn't work. It may have expired (they last 15 minutes) or been used. Get a fresh one from My profile on the site."); return; }
  const tgId = Number(from?.id), un = from?.username ? String(from.username).slice(0, 32) : null;
  const { data: other } = await db.from("tg_identities").select("user_id").eq("tg_id", tgId).maybeSingle();
  if (other && other.user_id !== row.user_id) { await send(chat, "This Telegram account is already linked to a different account on the site. Log in with Telegram there instead."); return; }
  await db.from("tg_identities").delete().eq("user_id", row.user_id);
  const { error } = await db.from("tg_identities").insert({ user_id: row.user_id, tg_id: tgId, username: un });
  if (error) { await send(chat, "Couldn't link just now, please try again."); return; }
  await db.from("tg_link_codes").update({ used_at: new Date().toISOString() }).eq("code", c);
  await send(chat, `Linked${un ? ` as @${un}` : ""}! Go back to My profile on janksmarket.sg. ${un ? "If I have listings of yours from the group chats, you can take them over there." : "Set a public Telegram username (Settings > Username) if you want to take over listings copied from group chats."}`);
}
// Donations: the site's crypto address (USDT/USDC on any EVM chain). We read public explorers (Blockscout, no key) for Ethereum and Optimism.
const DON_ADDR = "0xEb4b68468a86512AFCEdc6Ba1B5aDbD3b79F7dbd", DON_LOW = DON_ADDR.toLowerCase();
const DON_CHAINS: [string, string][] = [["Ethereum", "eth.blockscout.com"], ["Optimism", "optimism.blockscout.com"]];
const STABLE = /^(USDT|USDC|USDC\.e|DAI|PYUSD|USDS|FDUSD|USD₮0?)$/i;
type Don = { chain: string; hash: string; from: string; amt: number; sym: string; at: string; stable: boolean };
async function getDonations(): Promise<{ list: Don[]; down: string[] }> {
  const list: Don[] = [], down: string[] = [];
  const get = async (h: string, path: string) => { const r = await fetch(`https://${h}/api/v2/addresses/${DON_ADDR}/${path}`, { signal: AbortSignal.timeout(12000) }); if (!r.ok) throw new Error(String(r.status)); return r.json(); };
  await Promise.all(DON_CHAINS.map(async ([name, host]) => {
    try {
      const [t, n] = await Promise.all([get(host, "token-transfers?type=ERC-20"), get(host, "transactions?filter=to")]);
      for (const x of t.items || []) if (String(x.to?.hash || "").toLowerCase() === DON_LOW && String(x.from?.hash || "").toLowerCase() !== DON_LOW) {
        const dec = Number(x.total?.decimals ?? x.token?.decimals ?? 18), sym = String(x.token?.symbol || "?").slice(0, 12);
        list.push({ chain: name, hash: x.transaction_hash, from: x.from?.hash || "", amt: Number(x.total?.value || 0) / 10 ** dec, sym, at: x.timestamp, stable: STABLE.test(sym) });
      }
      for (const x of n.items || []) if (String(x.to?.hash || "").toLowerCase() === DON_LOW && x.result === "success" && BigInt(x.value || "0") > 0n)
        list.push({ chain: name, hash: x.hash, from: x.from?.hash || "", amt: Number(BigInt(x.value) / 10n ** 12n) / 1e6, sym: "ETH", at: x.timestamp, stable: false });
    } catch (e) { down.push(`${name} (${(e as Error).message})`); }
  }));
  return { list: list.sort((a, b) => +new Date(b.at) - +new Date(a.at)), down };
}
const fmtDon = (d: Don) => `${d.stable ? "💚" : d.sym === "ETH" ? "🔷" : "▫️"} ${d.amt.toLocaleString("en", { maximumFractionDigits: d.sym === "ETH" ? 5 : 2 })} ${d.sym} on ${d.chain}${d.stable || d.sym === "ETH" ? "" : " (not a stablecoin - likely spam)"}\n   from ${d.from.slice(0, 8)}…${d.from.slice(-4)} · ${new Date(d.at).toLocaleString("en-SG", { timeZone: "Asia/Singapore", dateStyle: "medium", timeStyle: "short" })}`;
// /donations (admin): the latest incoming transfers
async function donationsReport() {
  const { list, down } = await getDonations();
  const real = list.filter(d => d.stable || d.sym === "ETH"), spam = list.length - real.length;
  const tot = real.filter(d => d.stable).reduce((a, d) => a + d.amt, 0);
  return [`💸 Donations to ${DON_ADDR.slice(0, 8)}…${DON_ADDR.slice(-4)} (Ethereum + Optimism)`,
    real.length ? `Stablecoins received (recent): ~$${tot.toFixed(2)}\n\n${real.slice(0, 8).map(fmtDon).join("\n")}` : "Nothing received yet.",
    spam ? `(${spam} unsolicited non-stablecoin token transfer${spam === 1 ? "" : "s"} ignored)` : "", down.length ? `⚠️ Couldn't read: ${down.join(", ")}` : "",
    "Base, Arbitrum and Polygon aren't checked yet. I'll ping you here when something new arrives."].filter(Boolean).join("\n\n");
}
// hourly job: ping the admin about donations we haven't announced. The first run only records what's already there.
async function donationsCheck() {
  const { list } = await getDonations();
  const real = list.filter(d => d.stable || d.sym === "ETH");
  const { data: seen } = await db.from("import_settings").select("key").like("key", "don_seen_%");
  const have = new Set((seen || []).map(r => r.key)), first = have.size === 0 && !(await db.from("import_settings").select("key").eq("key", "don_baseline").maybeSingle()).data;
  const fresh = real.filter(d => !have.has(`don_seen_${d.chain}_${d.hash}`));
  if (fresh.length) await db.from("import_settings").upsert(fresh.map(d => ({ key: `don_seen_${d.chain}_${d.hash}`, value: "1" })));
  if (first) { await db.from("import_settings").upsert({ key: "don_baseline", value: "1" }); return 0; }
  for (const d of fresh.reverse()) await send(ADMIN, `💸 New donation!\n${fmtDon(d)}\nhttps://${DON_CHAINS.find(c => c[0] === d.chain)![1]}/tx/${d.hash}`);
  return fresh.length;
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
  // Light split: routine activity stays in agent_log (control page). Only what needs the owner goes to bot_log,
  // which the daily note counts and /log shows. Nothing is sent to Telegram from here.
  const needs = ["needs_human", "hold_listing", "warn", "error"].includes(x.action) || x.kind === "error";
  if (!needs && x.action !== "optout_request") return;
  await db.from("bot_log").insert({ biz: "market", agent: String(x.actor || "agent"), level: needs ? "needs" : "info",
    title: `${ICON[x.action] || (x.kind === "error" ? "💥" : "🤖")} ${who} ${what}`.slice(0, 140), body: `${who} ${what}${conf}\n${sum}` }).then(() => {}, () => {});
}

const ago = (iso: string) => { const m = (Date.now() - +new Date(iso)) / 6e4; return m < 60 ? `${Math.max(1, Math.round(m))}m` : m < 2880 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d`; };
const cnt = (q: PromiseLike<{ count: number | null }>) => Promise.resolve(q).then(r => r.count ?? 0, () => 0);
const AGENT_NAME: Record<string, string> = { growth: "Growth", seller_success: "Seller success", finance: "Finance", radar: "Jank Radar", ops: "Ops" };

// The one Telegram message the owner gets each evening: what needs them, per business, in a few lines.
async function dailyNote() {
  const since = new Date(Date.now() - 24 * 36e5).toISOString();
  const [held, inbox, reports, newL, pend, drafts, logs] = await Promise.all([
    cnt(db.from("listings").select("id", { count: "exact", head: true }).eq("status", "active").eq("mod_hold", true)),
    cnt(db.from("import_inbox").select("id", { count: "exact", head: true }).eq("status", "new")),
    cnt(db.from("reports").select("id", { count: "exact", head: true }).eq("status", "open")),
    cnt(db.from("listings").select("id", { count: "exact", head: true }).gte("created_at", since)),
    cnt(db.from("decisions").select("id", { count: "exact", head: true }).eq("status", "pending")),
    cnt(db.from("drafts").select("id", { count: "exact", head: true }).eq("status", "new")),
    Promise.resolve(db.from("bot_log").select("biz,agent,level,title").gte("at", since).order("id", { ascending: false }).limit(300)).then(r => r.data || [], () => [])]);
  let vis: number | null = null;
  if (GC_KEY) { try { vis = (await visitors(sgMidnight(1) as Date, sgMidnight(0) as Date)).total; } catch { /* no visitor stats */ } }
  const other = (b: string) => logs.filter(x => x.biz === b && x.level !== "info" && !["tg_import", "watch"].includes(x.agent)).length;
  const m: string[] = [];
  if (held) m.push(`${held} held card${held === 1 ? "" : "s"} to check`);
  if (inbox) m.push(`${inbox} import${inbox === 1 ? "" : "s"} waiting`);
  if (reports) m.push(`${reports} open report${reports === 1 ? "" : "s"}`);
  if (other("market")) m.push(`${other("market")} other note${other("market") === 1 ? "" : "s"}`);
  const b: string[] = [];
  if (pend) b.push(`${pend} lot${pend === 1 ? "" : "s"} waiting for your yes`);
  if (drafts) b.push(`${drafts} offer draft${drafts === 1 ? "" : "s"} to send`);
  if (other("bulk")) b.push(`${other("bulk")} other note${other("bulk") === 1 ? "" : "s"}`);
  const health = logs.find(x => x.agent === "watch");
  const reps = [...new Set(logs.filter(x => x.level === "info" && AGENT_NAME[x.agent]).map(x => AGENT_NAME[x.agent]))];
  const day = new Date(Date.now() + 8 * 36e5).toUTCString().slice(0, 11);
  const lines = [`🌙 Janks · ${day}`, "",
    "🃏 Janks Market SG", `• ${m.length ? m.join(", ") : "Nothing needs you"}`, `• Last 24h: ${newL} new listing${newL === 1 ? "" : "s"}${vis != null ? `, ${vis} visitors yesterday` : ""}`, "",
    "📦 Bulk buying", `• ${b.length ? b.join(", ") : "Nothing needs you"}`];
  if ((health && health.level !== "info") || reps.length) lines.push("");
  if (health && health.level !== "info") lines.push(`⚠️ ${health.title}`);
  if (reps.length) lines.push(`📄 New report${reps.length === 1 ? "" : "s"}: ${reps.join(", ")}`);
  lines.push("", "Detail: /log · Control room: janksmarket.sg/control/");
  return lines.join("\n");
}

// /log: agent detail, newest first. /log 12 reads one entry in full.
async function logCmd(arg: string) {
  const a = arg.trim().toLowerCase();
  if (/^#?\d+$/.test(a)) {
    const { data: x } = await db.from("bot_log").select("*").eq("id", +a.replace("#", "")).maybeSingle();
    return x ? `#${x.id} · ${x.agent} · ${ago(x.at)} ago\n\n${x.body || x.title}`.slice(0, 4000) : "No log entry with that number.";
  }
  let q = db.from("bot_log").select("id,at,biz,agent,level,title").order("id", { ascending: false }).limit(12);
  if (["market", "bulk", "shared"].includes(a)) q = q.eq("biz", a);
  else if (a === "needs") q = q.neq("level", "info");
  else if (a) q = q.eq("agent", a);
  const { data } = await q;
  if (!data?.length) return a ? `Nothing in the log for "${a}".` : "Nothing in the log yet.";
  return `Agent log${a ? ` (${a})` : ""}, newest first. ❗ = needs you.\n\n`
    + data.map(x => `#${x.id} ${x.level !== "info" ? "❗" : "·"} ${ago(x.at)} ${x.agent}: ${x.title}`).join("\n")
    + "\n\nRead one: /log 12 · Filter: /log market, /log bulk, /log needs";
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
  if (qp.get("digest") || qp.get("setup") || qp.get("donate")) {
    const { data: ok } = await db.rpc("check_run_token", { t: req.headers.get("x-run-token") || "" });
    if (ok !== true) return new Response("forbidden", { status: 403 });
    if (qp.get("setup")) {
      const r = await fetch(`https://api.telegram.org/bot${BOT}/setWebhook`, { method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ url: `${URL_}/functions/v1/tgbot`, secret_token: await hookSecret(), allowed_updates: ["message"], drop_pending_updates: true }) });
      return new Response(JSON.stringify(await r.json()), { headers: { "content-type": "application/json" } });
    }
    if (qp.get("donate")) return new Response(String(await donationsCheck().catch(() => -1)));
    await send(ADMIN, await dailyNote());
    return new Response("sent");
  }
  // Telegram webhook
  if (req.headers.get("x-telegram-bot-api-secret-token") !== await hookSecret()) return new Response("forbidden", { status: 403 });
  const u = await req.json().catch(() => ({}));
  // a photo's caption counts as its text, so /lot can come as a screenshot's caption
  const msg = u?.message, chat = String(msg?.chat?.id ?? ""), full = String(msg?.text || msg?.caption || "").trim(), text = full.toLowerCase();
  if (!chat) return new Response("ok");
  if (chat !== ADMIN) {
    const c0 = text.split(/[\s@]/)[0];
    if (c0 === "/remove" || c0 === "/stop") await tgRemove(chat, String(msg?.from?.username || ""), msg?.chat?.type === "private");
    else if (c0 === "/link") await tgLink(chat, msg?.from, msg?.chat?.type === "private", String(msg?.text || "").split(/\s+/)[1] || "");
    else if (["/takeover", "/claim", "/manage", "/pause", "/resume", "/status"].includes(c0)) await tgManage(chat, String(msg?.from?.username || ""), msg?.chat?.type === "private", c0);
    else if (msg?.chat?.type === "private") await send(chat, "Janks Market SG (janksmarket.sg) lists cards that people post for sale in Singapore Pokémon Telegram groups, with a link back to you. If you'd rather not be listed, send /remove from your own Telegram account and I'll take your listings down and stop listing you. To see or control them yourself, send /manage.");
    return new Response("ok");
  }
  const cmd = text.split(/[\s@]/)[0];
  // the admin can try the seller commands too (they act on the admin's own Telegram username)
  if (cmd === "/remove" || cmd === "/stop") { await tgRemove(chat, String(msg?.from?.username || ""), msg?.chat?.type === "private"); return new Response("ok"); }
  if (cmd === "/link") { await tgLink(chat, msg?.from, msg?.chat?.type === "private", String(msg?.text || "").split(/\s+/)[1] || ""); return new Response("ok"); }
  if (["/takeover", "/claim", "/manage", "/pause", "/resume", "/status"].includes(cmd)) { await tgManage(chat, String(msg?.from?.username || ""), msg?.chat?.type === "private", cmd); return new Response("ok"); }
  if (cmd === "/donations" || cmd === "/donate") { await send(ADMIN, await donationsReport().catch(e => `Couldn't check donations: ${(e as Error).message}`)); return new Response("ok"); }
  // the admin's own Raikou collection lookup (admin chat only)
  if (cmd === "/raikou" || cmd === "/rk") {
    await raikouCmd(ADMIN, String(msg?.text || "").trim().split(/\s+/).slice(1).join(" "), { send, photo: sendPhoto, listingPhoto: raikouListingPhoto })
      .catch(e => send(ADMIN, `Raikou lookup failed: ${(e as Error).message}`));
    return new Response("ok");
  }
  // a bulk lot the owner found by hand (e.g. Facebook Marketplace) -> Sourcing (admin chat only)
  if (cmd === "/lot") {
    await lotCmd(ADMIN, msg, full, { send, bot: BOT, url: URL_, key: Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")! })
      .catch(e => send(ADMIN, `Couldn't log that lot: ${(e as Error).message}`));
    return new Response("ok");
  }
  if (cmd === "/log") { await send(ADMIN, await logCmd(String(msg?.text || "").trim().split(/\s+/).slice(1).join(" "))); return new Response("ok"); }
  if (cmd === "/note") { await send(ADMIN, await dailyNote()); return new Response("ok"); }
  // a photo with no command (no caption, or a caption that isn't a command) gets no help text
  if (!msg?.text && msg?.photo) return new Response("ok");
  const reply = cmd === "/stats" || cmd === "/today" ? await report("today")
    : cmd === "/yesterday" ? await report("yesterday") : cmd === "/week" || cmd === "/stats7" ? await report("week") : cmd === "/stats30" || cmd === "/month" ? await report("month")
    : "Commands:\n/note - what needs you now, per business\n/log - agent detail (/log 12 reads one, /log bulk, /log needs)\n/stats - today so far\n/yesterday\n/week - last 7 days\n/month - last 30 days\n/donations - crypto donations received\n/raikou - look up a card in your Raikou collection (picture + prices)\n/lot - send a bulk lot you found (e.g. Facebook Marketplace link + post text) to Sourcing\n\nYou get one short note every evening at 9:40 PM. Agents only ping you right away when a bulk lot needs your yes.";
  await send(ADMIN, reply);
  return new Response("ok");
});
