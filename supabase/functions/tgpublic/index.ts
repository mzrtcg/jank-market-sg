// The PUBLIC Janks Market SG Telegram bot (what sellers see): /remove, /pause, /resume, /manage, /takeover, /link and a short help text.
// Everything for the owner (daily note, /log, /lot, /stats, agent pings) lives on the backend bot, in the tgbot function.
// Secrets: TG_PUBLIC_BOT_TOKEN (this bot), TG_BOT_TOKEN is NOT used here. Webhook secret is derived from the token, nothing extra to store.
//   ?setup=1 (run token): points this bot's webhook here.
//   ?notify=<notification id> (hook secret, called by a database trigger): pushes an alert/offer notification to the person's Telegram at once.
//   ?digest=1 (hook secret, weekly cron): short weekly note to linked accounts.
//   Linked-account commands: /alerts /alert /mute /unmute /price /mylistings /sold (Telegram tells us who is writing; the account is tied with /link).
//   ?menus=1 (run token): sets the Telegram menu (the / list) for this bot (sellers see only seller commands) and for the backend bot (owner chat and Janks Control only).
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import { alertWords, likeExact } from "../_shared/text.ts";

const URL_ = Deno.env.get("SUPABASE_URL")!;
const db = createClient(URL_, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const BOT = Deno.env.get("TG_PUBLIC_BOT_TOKEN") || "";
const hookSecret = async () => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${BOT}|jank-market-webhook`)))]
  .map(b => b.toString(16).padStart(2, "0")).join("").slice(0, 48);
const send = (chat: string, text: string, markup?: unknown, html = false) => fetch(`https://api.telegram.org/bot${BOT}/sendMessage`, { method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ chat_id: chat, text, disable_web_page_preview: true, ...(html ? { parse_mode: "HTML" } : {}), ...(markup ? { reply_markup: markup } : {}) }), signal: AbortSignal.timeout(10000) });
const tgApi = (m: string, body: unknown) => fetch(`https://api.telegram.org/bot${BOT}/${m}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(10000) }).then(r => r.json()).catch(() => ({}));
type Btn = { text: string; url?: string; callback_data?: string };
const kb = (rows: Btn[][]) => ({ inline_keyboard: rows });
const esc = (t: unknown) => String(t ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const cut = (t: string, n: number) => t.length > n ? t.slice(0, n - 1) + "…" : t;

// A poster from a Telegram group messages the bot /remove: Telegram itself tells us their username, so no one else can do this for them.
async function tgRemove(chat: string, un: string, isPrivate: boolean) {
  if (!isPrivate) return;
  if (!/^[A-Za-z0-9_]{4,32}$/.test(un)) { await send(chat, "To remove your listings I need your Telegram username (Settings > Username). Set one and send /remove again."); return; }
  const u = un.toLowerCase();
  await db.from("tg_optout").upsert({ username: u, note: "asked the bot" });
  const { data: hid } = await db.from("listings").update({ status: "hidden" }).eq("source", "tgphoto").ilike("source_name", likeExact(`@${u}`)).in("status", ["active", "sold"]).select("id");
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
  const { count } = await db.from("listings").select("id", { count: "exact", head: true }).eq("source", "tgphoto").ilike("source_name", likeExact(`@${u}`)).in("status", ["active"]);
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

const SITE = (Deno.env.get("SITE_URL") || "https://janksmarket.sg").replace(/\/+$/, "");
const hookOk = async (req: Request) => { const { data } = await db.rpc("agent_hook_ok", { s: req.headers.get("x-hook-secret") || "" }); return data === true; };
const norm = (s: string) => String(s || "").toLowerCase().replace(/[éÉ]/g, "e").replace(/[’‘]/g, "'").replace(/[^a-z0-9]+/g, " ").trim();
const sgd = (n: unknown) => n == null || isNaN(Number(n)) ? "-" : "S$" + Number(n).toFixed(2).replace(/\.00$/, "");
const linkOf = (l: string | null) => { const m = /^#seller-(.+)$/.exec(l || ""); return m ? `${SITE}/seller/?id=${m[1]}` : l === "#offers" ? `${SITE}/offers/` : SITE; };
const ASK_ALERT = "What should I watch for? Reply with a card or Pokémon, and a top price if you like (e.g. charizard ex under 50).";
const ASK_PRICE = "Which card should I price-check? Reply with its name (e.g. umbreon vmax).";
const MAIN = kb([[{ text: "📕 Pokédex (alerts)", callback_data: "m:alerts" }, { text: "🎯 Catch a card", callback_data: "m:newalert" }],
  [{ text: "🔍 Rotom Scan (prices)", callback_data: "m:price" }, { text: "🎒 My Bag (listings)", callback_data: "m:list" }],
  [{ text: "💻 PC Box (settings)", callback_data: "m:set" }, { text: "🏪 Poké Mart (the site)", url: SITE }]]);
async function mainMenu(chat: string, u: any, from: any) {
  const uid = u.user_id as string;
  const { count: al } = await db.from("alerts").select("id", { count: "exact", head: true }).eq("user_id", uid).eq("active", true);
  const { count: ls } = await db.from("listings").select("id", { count: "exact", head: true }).eq("seller_id", uid).eq("status", "active");
  const who = from?.first_name ? `, ${esc(from.first_name)}` : "";
  await send(chat, `<b>🔴 Janks Market SG</b>\n<i>Singapore's Pokémon card marketplace</i>\n\nWelcome back, Trainer${who}!\n\n<b>Your Trainer card</b>\n🔔 Active alerts: <b>${al || 0}</b>\n🎒 Live listings: <b>${ls || 0}</b>\n📡 Pings: <b>${u.muted ? "paused" : "on"}</b>\n\n<b>What would you like to do?</b>\n📕 <b>Pokédex</b> - see, pause or remove the cards you're hunting\n🎯 <b>Catch a card</b> - set an alert and I'll ping you the moment it's listed\n🔍 <b>Rotom Scan</b> - Singapore asking prices next to TCGplayer\n🎒 <b>My Bag</b> - your live listings, mark one sold in a tap\n💻 <b>PC Box</b> - alert pings and the weekly note\n🏪 <b>Poké Mart</b> - open the site\n\n<i>Tap a button below 👇</i>`, MAIN, true);
}
const NEEDLINK = `This needs your Janks Market account linked first (one minute): log in on janksmarket.sg, open My profile > Link Telegram, then send me the code like this: /link JM123456`;
const me = async (tgId: number) => (await db.from("tg_identities").select("user_id,muted,digest").eq("tg_id", tgId).maybeSingle()).data;

// A new alert/offer notification is pushed here by a database trigger the moment it is created. Alerts are capped at 20 pings a day (the rest stay in the site bell); offers always go through.
async function notify(id: number) {
  const { data: n } = await db.from("notifications").select("id,user_id,kind,title,body,link,tg_sent_at").eq("id", id).maybeSingle();
  if (!n || n.tg_sent_at) return "skip";
  const { data: i } = await db.from("tg_identities").select("tg_id,muted").eq("user_id", n.user_id).maybeSingle();
  if (!i || i.muted) return "skip";
  let extra = "";
  if (n.kind === "alert") {
    const { count } = await db.from("notifications").select("id", { count: "exact", head: true }).eq("user_id", n.user_id).eq("kind", "alert").gte("tg_sent_at", new Date(Date.now() - 864e5).toISOString());
    if ((count || 0) >= 20) return "limit";
    if ((count || 0) === 19) extra = "\n\nThat's your 20th alert ping today. I'll hold the rest until tomorrow (they stay in your bell on the site). /mute pauses pings.";
  }
  const rows: Btn[][] = [[{ text: n.kind === "offer" ? "💬 Open offers" : "🔗 See the seller's listings", url: linkOf(n.link) }]];
  if (n.kind === "alert") {
    const lab = /Matches your alert "(.+?)"/.exec(String(n.body || ""))?.[1];
    const { data: al } = lab ? await db.from("alerts").select("id").eq("user_id", n.user_id).eq("label", lab).limit(1) : { data: null };
    rows.push([...(al?.[0] ? [{ text: "⏸ Pause this alert", callback_data: `ap:${al[0].id}` }] : []), { text: "🔕 Mute all pings", callback_data: "tm" }]);
  }
  await send(String(i.tg_id), `${n.title}${n.body ? "\n" + n.body : ""}${extra}`, kb(rows));
  await db.from("notifications").update({ tg_sent_at: new Date().toISOString() }).eq("id", id);
  return "sent";
}
async function digest() {
  const wk = new Date(Date.now() - 7 * 864e5).toISOString(), old = new Date(Date.now() - 30 * 864e5).toISOString();
  const { count: fresh } = await db.from("listings").select("id", { count: "exact", head: true }).eq("status", "active").gte("created_at", wk);
  const { data: ids } = await db.from("tg_identities").select("user_id,tg_id").eq("muted", false).eq("digest", true);
  let sent = 0;
  for (const i of ids || []) {
    const { count: al } = await db.from("alerts").select("id", { count: "exact", head: true }).eq("user_id", i.user_id).eq("active", true);
    const { count: hit } = await db.from("notifications").select("id", { count: "exact", head: true }).eq("user_id", i.user_id).eq("kind", "alert").gte("created_at", wk);
    const { count: stale } = await db.from("listings").select("id", { count: "exact", head: true }).eq("seller_id", i.user_id).eq("status", "active").lt("created_at", old);
    if (!al && !stale) continue;
    const lines = [`📬 Janks Market SG, this week: ${fresh || 0} new listings.`];
    if (al) lines.push(`Your ${al} alert${al === 1 ? "" : "s"} matched ${hit || 0} listing${hit === 1 ? "" : "s"}.`);
    if (stale) lines.push(`You have ${stale} listing${stale === 1 ? "" : "s"} older than 30 days. Still available? /mylistings to check, /sold <number> for any that are gone.`);
    lines.push("/mute digest stops this note.");
    await send(String(i.tg_id), lines.join("\n")); sent++;
  }
  return sent;
}
// ---- the worldwide card catalogue (TCGdex, through the same cardsearch function the website's price checker uses) ----
// Used when nobody in Singapore has the card listed: shows the card's picture and its international prices instead of "nothing found".
let SETS: Map<string, string> | null = null, SETS_AT = 0;
async function setNames() {
  if (SETS && Date.now() - SETS_AT < 864e5) return SETS;
  try { const l = await (await fetch("https://api.tcgdex.net/v2/en/sets", { signal: AbortSignal.timeout(10000) })).json(); if (Array.isArray(l)) { SETS = new Map(l.map((x: any) => [String(x.id), String(x.name)])); SETS_AT = Date.now(); } } catch { /* keep the old list */ }
  return SETS || new Map<string, string>();
}
let FXU = 1.3, FXAT = 0;
async function usdSgd() {
  if (Date.now() - FXAT < 864e5) return FXU;
  FXAT = Date.now();
  try { const j = await (await fetch("https://open.er-api.com/v6/latest/USD", { signal: AbortSignal.timeout(6000) })).json(); if (j?.rates?.SGD) FXU = Number(j.rates.SGD); } catch { /* keep the last rate */ }
  return FXU;
}
const cat = (body: unknown) => db.functions.invoke("cardsearch", { body }).then((x: any) => x.data).catch(() => null);
const RARITY_WORDS = new Set(["sir", "sar", "ar", "sr", "ur", "hr", "rr", "rare", "holo", "full", "art", "special", "illustration"]);
const setOf = (id: string) => id.replace(/-[^-]+$/, "");
// "raikou shining legends 32": the catalogue only searches card names, so find the name first, then keep cards whose set or number matches the rest
async function catalogue(raw: string) {
  const words = norm(raw).split(" ").filter(w => w && !RARITY_WORDS.has(w));
  if (!words.length) return [];
  const sets = await setNames();
  for (let n = Math.min(words.length, 3); n >= 1; n--) {
    const rest = words.slice(n), r = await cat({ q: words.slice(0, n).join(" "), lang: "en" });
    const cards: any[] = r?.cards || [];
    if (!cards.length) continue;
    const ok = cards.filter(c => rest.every(w => {
      const sn = " " + norm(sets.get(setOf(String(c.id))) || "");
      return String(c.num).replace(/^0+/, "").toLowerCase() === w.replace(/^0+/, "") || sn.includes(" " + w) || (w.length >= 5 && sn.includes(" " + w.slice(0, 4)));
    }));
    if (ok.length) return ok.sort((a, b) => (b.image ? 1 : 0) - (a.image ? 1 : 0)).slice(0, 3);
  }
  return [];
}
async function catalogueReply(chat: string, raw: string): Promise<boolean> {
  const found = await catalogue(raw);
  if (!found.length) return false;
  const [fx, sets, info] = await Promise.all([usdSgd(), setNames(), Promise.all(found.map(c => cat({ price: c.id, lang: "en" })))]);
  for (let i = 0; i < found.length; i++) {
    const c = found[i], p = info[i] && !info[i].error ? info[i] : null, setName = p?.set || sets.get(setOf(String(c.id))) || "", nm = p?.name || c.name;
    const vars = p?.tcg ? Object.entries(p.tcg as Record<string, any>).filter(([, v]) => v?.market != null).slice(0, 3) : [];
    const head = `<b>${esc(nm)}</b>${setName ? ` · ${esc(setName)}` : ""} #${esc(String(c.num).replace(/^0+/, "") || String(c.num))}${p?.rarity ? ` · ${esc(p.rarity)}` : ""} (EN)`;
    const us = vars.length ? `\n🇺🇸 TCGplayer market: ${vars.map(([k, v]) => `<b>US$${Number(v.market).toFixed(2)}</b>${vars.length > 1 ? ` <i>(${esc(k.replace(/-/g, " "))})</i>` : ""}`).join(" · ")} ≈ S$${(Number(vars[0][1].market) * fx).toFixed(2)}` : "";
    const eu = p?.cm?.trend != null ? `\n🇪🇺 Cardmarket trend: <b>€${Number(p.cm.trend).toFixed(2)}</b>` : "";
    const cap = `${i === 0 ? "<b>🔍 Rotom Scan</b>\n<i>Nobody has listed this in Singapore yet, so here is the worldwide catalogue.</i>\n\n" : ""}${head}\n🇸🇬 <b>None listed in Singapore yet</b>${us}${eu}${!us && !eu ? "\n<i>No market price published for this card yet.</i>" : ""}`;
    const w = norm(`${nm} ${setName}`).split(" ").filter(Boolean).join("_").slice(0, 50);
    const mk = kb([[...(w ? [{ text: "🎯 Catch it (alert me)", callback_data: `am:${w}` }] : []), { text: "🔎 Full details", url: `${SITE}/price/?q=${encodeURIComponent(nm)}` }]]);
    const img = String(p?.image || c.image || "").replace(/\.webp$/, ".jpg");
    if (img) { const x = await tgApi("sendPhoto", { chat_id: chat, photo: img, caption: cap, parse_mode: "HTML", reply_markup: mk }); if (x?.ok) continue; }
    await send(chat, cap, mk, true);
  }
  return true;
}
// Commands for a linked account. Telegram tells us who is writing (from.id), so nobody can use someone else's account.
async function userCmd(chat: string, from: any, c0: string, args: string) {
  const u = await me(Number(from?.id));
  if (!u) { await send(chat, NEEDLINK); return; }
  const uid = u.user_id as string;
  if (c0 === "/menu" || c0 === "/start") { await mainMenu(chat, u, from); return; }
  if (c0 === "/settings") {
    await send(chat, `<b>💻 PC Box</b> <i>(settings)</i>\n\n📡 Alert and offer pings: <b>${u.muted ? "paused" : "on"}</b>\n<i>Alerts arrive the moment a match is listed, up to 20 a day. Offers always come through when pings are on.</i>\n\n📬 Weekly note: <b>${u.digest ? "on" : "off"}</b>\n<i>A short Saturday summary of new listings and your alerts.</i>`, kb([[{ text: u.muted ? "▶ Turn pings on" : "🔕 Pause pings", callback_data: "tm" }], [{ text: u.digest ? "📭 Stop the weekly note" : "📬 Send me the weekly note", callback_data: "td" }], [{ text: "⬅ Back to menu", callback_data: "m:menu" }]]), true); return;
  }
  if (c0 === "/alerts") {
    const { data } = await db.from("alerts").select("id,label,max_price,active").eq("user_id", uid).order("created_at", { ascending: false }).limit(20);
    const more = [{ text: "🎯 Catch a card", callback_data: "m:newalert" }, { text: "🌐 More options", url: `${SITE}/alerts/` }];
    if (data?.length) await send(chat, `<b>📕 Your Pokédex</b>\n<i>The cards you're hunting. I message you the moment a match is listed.</i>\n\n${data.map(a => `▪️ <b>${esc(a.label)}</b>${a.max_price != null ? ` <i>(under ${sgd(a.max_price)})</i>` : ""}${a.active ? "" : " ⏸ paused"}`).join("\n")}\n\nTap a card below to pause or remove it.`,
        kb([...data.slice(0, 10).map(a => [{ text: `🗑 ${cut(a.label, 22)}`, callback_data: `ad:${a.id}` }, { text: a.active ? "⏸ Pause" : "▶ Resume", callback_data: `ap:${a.id}` }]), more]), true)
    else await send(chat, "<b>📕 Your Pokédex is empty</b>\n\nTell me which card or Pokémon you're hunting and I'll message you the moment it's listed. Add a top price if you like.\n\nTap <b>Catch a card</b>, or send <code>/alert charizard ex under 50</code>.", kb([more]), true);
    return;
  }
  if (c0 === "/alert") {
    const del = /^(?:delete|remove|del)\s+#?(\d+)$/i.exec(args.trim());
    if (del) { const { data } = await db.from("alerts").delete().eq("id", Number(del[1])).eq("user_id", uid).select("id"); await send(chat, data?.length ? `Removed alert #${del[1]}.` : "I couldn't find that alert on your account. Send /alerts to see the numbers."); return; }
    const pm = /\b(?:under|below|max|<=?)\s*(?:s?\$)?\s*(\d+(?:\.\d+)?)/i.exec(args), max = pm ? Number(pm[1]) : null;
    const { words, lang } = alertWords(pm ? args.replace(pm[0], " ") : args);
    if (!words.length) { await send(chat, ASK_ALERT, { force_reply: true, input_field_placeholder: "charizard ex under 50" }); return; }
    const { error } = await db.from("alerts").insert({ user_id: uid, label: args.trim().slice(0, 80), words, lang, max_price: max });
    await send(chat, error ? (/limit/i.test(error.message) ? "You're at the 50-alert limit. Remove one with /alert delete <number> (see /alerts)." : "Couldn't save that alert, please try again.")
      : `Alert set: ${words.join(" ")}${lang ? ` (${lang})` : ""}${max != null ? ` under ${sgd(max)}` : ""}. I'll message you the moment a matching listing goes up. /alerts shows them all.`);
    return;
  }
  if (c0 === "/mute" && /^digest/i.test(args.trim())) { await db.from("tg_identities").update({ digest: !u.digest }).eq("user_id", uid); await send(chat, u.digest ? "Weekly note off. /mute digest turns it back on." : "Weekly note on."); return; }
  if (c0 === "/mute" || c0 === "/unmute") {
    const to = c0 === "/unmute" ? false : !u.muted;
    await db.from("tg_identities").update({ muted: to }).eq("user_id", uid);
    await send(chat, to ? "Paused. No more alert or offer pings here (they still show in your bell on the site). Send /unmute to turn them back on." : "Pings are back on: alerts the moment a match is listed, and offers on your listings."); return;
  }
  if (c0 === "/price") {
    if (!args.trim()) { await send(chat, ASK_PRICE, { force_reply: true, input_field_placeholder: "umbreon vmax" }); return; }
    let { data } = await db.rpc("price_cards", { q: args.trim(), sort: "listed", lim: 3, off: 0, lang_f: null });
    // nobody here has it listed: look it up in the worldwide catalogue (picture and international prices) before giving up
    if (!data?.length && await catalogueReply(chat, args.trim())) return;
    // nothing for the whole phrase (often a set that card isn't in): drop words from the end until something matches, and say so
    let used = args.trim(), note = "";
    if (!data?.length) {
      const ws = args.trim().split(/\s+/);
      for (let n = ws.length - 1; n >= 1 && !data?.length; n--) {
        const r2 = await db.rpc("price_cards", { q: ws.slice(0, n).join(" "), sort: "listed", lim: 3, off: 0, lang_f: null });
        if (r2.data?.length) { data = r2.data; used = ws.slice(0, n).join(" "); note = `<i>No match for "${esc(args.trim().slice(0, 40))}", so here is "${esc(used)}".</i>\n\n`; }
      }
    }
    const q = encodeURIComponent(used);
    if (!data?.length) { await send(chat, `Nothing found for "${args.trim().slice(0, 40)}". Try just the card name (e.g. raikou ex), or add the set.\n${SITE}/price/?q=${q}`); return; }
    const lines = (data as any[]).map(r => {
      const mk = Object.values((r.tcg?.prices || {}) as Record<string, any>).map(v => v?.market).find(v => v != null);
      return `<b>${esc(r.card_name)}</b>${r.set_name ? ` · ${esc(r.set_name)}` : ""}${r.num ? ` #${esc(r.num)}` : ""}${r.lang ? ` (${esc(r.lang)})` : ""}\n🇸🇬 ${r.active_n ? `<b>${r.active_n}</b> listed: <b>${sgd(r.lo)}</b>${r.hi != null && r.hi !== r.lo ? ` to ${sgd(r.hi)}` : ""} <i>(median ${sgd(r.med)})</i>` : "none listed right now"}${r.sold_n ? ` · ${r.sold_n} sold here` : ""}${mk != null ? `\n🇺🇸 TCGplayer market: <b>US$${Number(mk).toFixed(2)}</b>` : ""}`; });
    // one message per result, so each card gets its own picture, prices and "Catch it" button
    for (let i = 0; i < (data as any[]).length; i++) {
      const r = (data as any[])[i], w = norm(r.card_name).split(" ").filter(Boolean).join("_").slice(0, 50);
      const cap = `${i === 0 ? `<b>🔍 Rotom Scan</b>\n\n${note}` : ""}${lines[i]}`, mk = kb([[...(w ? [{ text: "🎯 Catch it (alert me)", callback_data: `am:${w}` }] : []), { text: "🔎 Full details", url: `${SITE}/price/?q=${q}` }]]);
      const img = r.image_url ? String(r.image_url).replace(/\.webp$/, ".jpg") : "";
      if (img) { const x = await tgApi("sendPhoto", { chat_id: chat, photo: img, caption: cap, parse_mode: "HTML", reply_markup: mk }); if (x?.ok) continue; }
      await send(chat, cap, mk, true);
    }
    return;
  }
  if (c0 === "/mylistings") {
    const { data, count } = await db.from("listings").select("id,card_name,price,condition,created_at", { count: "exact" }).eq("seller_id", uid).eq("status", "active").order("created_at", { ascending: false }).limit(15);
    if (!data?.length) { await send(chat, "<b>🎒 Your Bag is empty</b>\n\nNo live listings yet. Listing is free and takes a minute.", kb([[{ text: "➕ List cards (free)", url: `${SITE}/sell/` }]]), true); return; }
    await send(chat, `<b>🎒 Your Bag</b>\n<i>${count} live listing${count === 1 ? "" : "s"}</i>\n\n${data.map(l => `▪️ <b>${esc(l.card_name)}</b> - ${sgd(l.price)} · ${esc(l.condition)} · ${Math.max(0, Math.floor((Date.now() - new Date(l.created_at).getTime()) / 864e5))}d <i>(#${l.id})</i>`).join("\n")}${(count || 0) > 15 ? `\n…and ${(count || 0) - 15} more` : ""}\n\nSold one? Tap it below.`,
      kb([...data.slice(0, 8).map(l => [{ text: `✅ Sold: ${cut(l.card_name, 24)} #${l.id}`, callback_data: `s:${l.id}` }]), [{ text: "🌐 Manage on the site", url: `${SITE}/me/` }]]), true);
    return;
  }
  if (c0 === "/sold") {
    const id = Number(/^#?(\d+)$/.exec(args.trim())?.[1]);
    if (!id) { await send(chat, "Which listing? Send /mylistings, then /sold <number>."); return; }
    const { data } = await db.from("listings").update({ status: "sold", sold_reason: "seller_on_site", sold_note: "Marked sold via the Telegram bot" }).eq("id", id).eq("seller_id", uid).eq("status", "active").select("card_name");
    await send(chat, data?.length ? `Marked sold: ${data[0].card_name}. Congrats!` : "I couldn't find a live listing with that number on your account. /mylistings shows yours."); return;
  }
}

// Button taps. Telegram tells us who tapped (from.id), so only the linked owner of an alert or listing can change it.
async function callback(q: any) {
  const chat = String(q?.message?.chat?.id ?? ""), from = q?.from, d = String(q?.data || ""), priv = q?.message?.chat?.type === "private";
  const ans = (text?: string) => tgApi("answerCallbackQuery", { callback_query_id: q.id, ...(text ? { text } : {}) });
  if (!chat || !priv) { await ans(); return; }
  const u = await me(Number(from?.id));
  if (!u) { await ans(); await send(chat, NEEDLINK); return; }
  const uid = u.user_id as string, [k, v = ""] = [d.split(":")[0], d.slice(d.indexOf(":") + 1)];
  if (k === "m") {
    await ans();
    if (v === "newalert") await send(chat, ASK_ALERT, { force_reply: true, input_field_placeholder: "charizard ex under 50" });
    else if (v === "price") await send(chat, ASK_PRICE, { force_reply: true, input_field_placeholder: "umbreon vmax" });
    else await userCmd(chat, from, v === "alerts" ? "/alerts" : v === "list" ? "/mylistings" : v === "menu" ? "/menu" : "/settings", "");
  } else if (k === "ad" || k === "ap") {
    const id = Number(v);
    if (k === "ad") { const { data } = await db.from("alerts").delete().eq("id", id).eq("user_id", uid).select("id"); await ans(data?.length ? "Alert removed" : "Not found"); }
    else { const { data: a } = await db.from("alerts").select("active").eq("id", id).eq("user_id", uid).maybeSingle(); if (a) await db.from("alerts").update({ active: !a.active }).eq("id", id); await ans(a ? (a.active ? "Alert paused" : "Alert back on") : "Not found"); }
    await userCmd(chat, from, "/alerts", "");
  } else if (k === "am") {
    const { words, lang } = alertWords(v.replace(/_/g, " "));
    const { error } = words.length ? await db.from("alerts").insert({ user_id: uid, label: words.join(" ").slice(0, 80), words, lang }) : { error: { message: "empty" } };
    await ans(error ? "Couldn't save that" : "Alert set. I'll message you when one is listed.");
  } else if (k === "tm") {
    await db.from("tg_identities").update({ muted: !u.muted }).eq("user_id", uid); await ans(u.muted ? "Pings are on" : "Pings paused");
    await userCmd(chat, from, "/settings", "");
  } else if (k === "td") {
    await db.from("tg_identities").update({ digest: !u.digest }).eq("user_id", uid); await ans(u.digest ? "Weekly note off" : "Weekly note on");
    await userCmd(chat, from, "/settings", "");
  } else if (k === "s") {
    const { data: l } = await db.from("listings").select("card_name,price").eq("id", Number(v)).eq("seller_id", uid).eq("status", "active").maybeSingle();
    await ans();
    if (!l) await send(chat, "I couldn't find that live listing any more."); else await send(chat, `Mark ${l.card_name} (${sgd(l.price)}) as sold?`, kb([[{ text: "✅ Yes, sold", callback_data: `sy:${v}` }, { text: "Cancel", callback_data: "x" }]]));
  } else if (k === "sy") {
    const { data } = await db.from("listings").update({ status: "sold", sold_reason: "seller_on_site", sold_note: "Marked sold via the Telegram bot" }).eq("id", Number(v)).eq("seller_id", uid).eq("status", "active").select("card_name");
    await ans(data?.length ? "Marked sold" : "Not found"); if (data?.length) await send(chat, `Marked sold: ${data[0].card_name}. Congrats!`);
  } else await ans();
}

Deno.serve(async req => {
  if (!BOT) return new Response("public bot not configured", { status: 500 });
  const qp = new URL(req.url).searchParams;
  if (qp.get("setup")) {
    const { data: ok } = await db.rpc("check_run_token", { t: req.headers.get("x-run-token") || "" });
    if (ok !== true) return new Response("forbidden", { status: 403 });
    const r = await fetch(`https://api.telegram.org/bot${BOT}/setWebhook`, { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: `${URL_}/functions/v1/tgpublic`, secret_token: await hookSecret(), allowed_updates: ["message", "callback_query"], drop_pending_updates: true }) });
    return new Response(JSON.stringify(await r.json()), { headers: { "content-type": "application/json" } });
  }
  if (qp.get("menus")) {
    const { data: ok } = await db.rpc("check_run_token", { t: req.headers.get("x-run-token") || "" });
    if (ok !== true) return new Response("forbidden", { status: 403 });
    const api = async (tok: string, m: string, body: unknown) => (await fetch(`https://api.telegram.org/bot${tok}/${m}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })).json();
    const seller = [
      { command: "menu", description: "Buttons for everything" },
      { command: "alerts", description: "Your alerts (pinged the moment a match is listed)" },
      { command: "alert", description: "Add one: /alert charizard ex under 50" },
      { command: "price", description: "Quick price check: /price umbreon vmax" },
      { command: "mute", description: "Pause or resume Telegram pings" },
      { command: "mylistings", description: "Your live listings" },
      { command: "sold", description: "Mark one sold: /sold 123" },
      { command: "link", description: "Link Telegram to your site account" },
      { command: "manage", description: "Your listings copied from the groups" },
      { command: "pause", description: "Stop copying new group posts of yours" },
      { command: "resume", description: "Start copying them again" },
      { command: "remove", description: "Take group-copied listings down for good" }];
    const owner = [
      { command: "note", description: "What needs you now" },
      { command: "log", description: "Agent detail (/log 12, bulk, needs)" },
      { command: "stats", description: "Today so far" },
      { command: "yesterday", description: "Yesterday" },
      { command: "week", description: "Last 7 days" },
      { command: "month", description: "Last 30 days" },
      { command: "lot", description: "Log a bulk lot you found" },
      { command: "raikou", description: "Look up a Raikou card" },
      { command: "donations", description: "Crypto donations received" }];
    const scopes = [{ type: "default" }, { type: "all_private_chats" }, { type: "all_group_chats" }, { type: "all_chat_administrators" }], langs = ["", "en"];
    const out: Record<string, unknown> = {};
    // for each bot: report what is stored per scope and language, wipe it all, then set only what we want
    const reset = async (name: string, tok: string, wanted: Record<string, unknown[]>) => {
      for (const sc of scopes) for (const l of langs) {
        const b: any = { scope: sc }; if (l) b.language_code = l;
        const had = (await api(tok, "getMyCommands", b))?.result || [];
        if (had.length) out[`${name}_before_${sc.type}_${l || "any"}`] = had.map((c: any) => c.command).join(",");
        await api(tok, "deleteMyCommands", b);
      }
      for (const [sc, cmds] of Object.entries(wanted)) out[`${name}_set_${sc}`] = (await api(tok, "setMyCommands", { commands: cmds, scope: { type: sc } })).ok;
    };
    await reset("public", BOT, { default: seller, all_private_chats: seller });
    const B = Deno.env.get("TG_BOT_TOKEN") || "";
    if (B) {
      await reset("backend", B, {});
      for (const id of [Deno.env.get("TG_OWNER_CHAT"), Deno.env.get("TG_ADMIN_CHAT")].filter(Boolean)) out[`backend_chat_${id}`] = (await api(B, "setMyCommands", { commands: owner, scope: { type: "chat", chat_id: Number(id) } })).ok;
    }
    return new Response(JSON.stringify(out), { headers: { "content-type": "application/json" } });
  }
  if (qp.get("notify")) { if (!await hookOk(req)) return new Response("forbidden", { status: 403 }); return new Response(await notify(Number(qp.get("notify"))).catch(e => `error ${(e as Error).message}`)); }
  if (qp.get("find")) { if (!await hookOk(req)) return new Response("forbidden", { status: 403 }); const f = await catalogue(qp.get("find")!); const sets = await setNames(); return new Response(JSON.stringify(f.map(c => ({ id: c.id, name: c.name, num: c.num, set: sets.get(setOf(String(c.id))) || null, image: !!c.image })))); }
  if (qp.get("digest")) { if (!await hookOk(req)) return new Response("forbidden", { status: 403 }); return new Response(`sent ${await digest().catch(() => -1)}`); }
  if (req.headers.get("x-telegram-bot-api-secret-token") !== await hookSecret()) return new Response("forbidden", { status: 403 });
  const u = await req.json().catch(() => ({}));
  if (u?.callback_query) { await callback(u.callback_query).catch(() => {}); return new Response("ok"); }
  const msg = u?.message, chat = String(msg?.chat?.id ?? ""), text = String(msg?.text || msg?.caption || "").trim().toLowerCase();
  if (!chat) return new Response("ok");
  const c0 = text.split(/[\s@]/)[0], priv = msg?.chat?.type === "private", un = String(msg?.from?.username || "");
  const args = String(msg?.text || "").trim().split(/\s+/).slice(1).join(" ");
  const rt = String(msg?.reply_to_message?.text || ""), isReply = priv && msg?.reply_to_message?.from?.is_bot && !text.startsWith("/");
  if (isReply && rt === ASK_ALERT) await userCmd(chat, msg?.from, "/alert", String(msg?.text || "").trim());
  else if (isReply && rt === ASK_PRICE) await userCmd(chat, msg?.from, "/price", String(msg?.text || "").trim());
  else if (priv && ["/alerts", "/alert", "/mute", "/unmute", "/price", "/mylistings", "/sold", "/menu", "/settings"].includes(c0)) await userCmd(chat, msg?.from, c0, args);
  else if (priv && c0 === "/start") { const l = await me(Number(msg?.from?.id)); if (l) await mainMenu(chat, l, msg?.from); else await send(chat, "<b>🔴 Janks Market SG</b>\n<i>Singapore's Pokémon card marketplace</i>\n\nBrowse, price-check and list Pokémon cards from Singapore sellers, free.\n\n<b>Become a Trainer here</b>\nLink your account and I'll ping you the moment a card you're hunting is listed, tell you when someone makes an offer, and let you manage your listings from this chat.\n\n<b>How to link (1 minute)</b>\n1. Log in on janksmarket.sg\n2. My profile → Link Telegram\n3. Send me the code: <code>/link JM123456</code>", kb([[{ text: "🏪 Poké Mart (the site)", url: SITE }]]), true);  }
  else if (c0 === "/remove" || c0 === "/stop") await tgRemove(chat, un, priv);
  else if (c0 === "/link") await tgLink(chat, msg?.from, priv, String(msg?.text || "").split(/\s+/)[1] || "");
  else if (["/takeover", "/claim", "/manage", "/pause", "/resume", "/status"].includes(c0)) await tgManage(chat, un, priv, c0);
  else if (priv) await send(chat, "Janks Market SG (janksmarket.sg) lists cards that people post for sale in Singapore Pokémon Telegram groups, with a link back to you. If you'd rather not be listed, send /remove from your own Telegram account and I'll take your listings down and stop listing you. To see or control them yourself, send /manage.\n\nWith your Janks Market account linked (/link), I can also message you the moment a card you want is listed: /alert charizard ex under 50. Other commands: /alerts, /price <card>, /mylistings, /sold, /mute.");
  return new Response("ok");
});
