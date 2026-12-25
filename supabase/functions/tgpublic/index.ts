// The PUBLIC Janks Market SG Telegram bot (what sellers see): /remove, /pause, /resume, /manage, /takeover, /link and /help.
// Everything for the owner (daily note, /log, /lot, /stats, agent pings) lives on the backend bot, in the tgbot function.
// Secrets: TG_PUBLIC_BOT_TOKEN (this bot), TG_BOT_TOKEN is NOT used here. Webhook secret is derived from the token, nothing extra to store.
//   ?setup=1 (run token): points this bot's webhook here.
//   ?notify=<notification id> (hook secret, called by a database trigger): pushes an alert/offer notification to the person's Telegram at once.
//   ?digest=1 (hook secret, weekly cron): short weekly note to linked accounts.
//   Linked-account commands: /alerts /alert /mute /unmute /price /mylistings /sold /offers (Telegram tells us who is writing; the account is tied with /link).
//   ?menus=1 (run token): sets the Telegram menu (the / list) for this bot (sellers see only seller commands) and for the backend bot (owner chat and Janks Control only).
//     &app=1 also makes the button beside the message box open the site as a Mini App (&app=0 undoes it).
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import { alertPrice, alertWords, likeExact } from "../_shared/text.ts";
import { later, OWNER_COMMANDS, SELLER_COMMANDS } from "../_shared/bot.ts";

const URL_ = Deno.env.get("SUPABASE_URL")!;
const db = createClient(URL_, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const BOT = Deno.env.get("TG_PUBLIC_BOT_TOKEN") || "";
const hookSecret = async () => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${BOT}|jank-market-webhook`)))]
  .map(b => b.toString(16).padStart(2, "0")).join("").slice(0, 48);
const tgApi = (m: string, body: unknown): Promise<{ ok?: boolean; error_code?: number; description?: string }> => fetch(`https://api.telegram.org/bot${BOT}/${m}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(10000) }).then(r => r.json()).catch(() => ({}));
const send = (chat: string, text: string, markup?: unknown, html = false) => tgApi("sendMessage",
  { chat_id: chat, text, disable_web_page_preview: true, ...(html ? { parse_mode: "HTML" } : {}), ...(markup ? { reply_markup: markup } : {}) });
// An HTML message: changes message `edit` in place when a button on it was tapped, so taps don't pile up new messages; sends a new one otherwise.
async function show(chat: string, text: string, markup?: unknown, edit?: number) {
  if (edit) {
    const r = await tgApi("editMessageText", { chat_id: chat, message_id: edit, text, parse_mode: "HTML", disable_web_page_preview: true, ...(markup ? { reply_markup: markup } : {}) });
    if (r.ok || /not modified/i.test(r.description || "")) return;
  }
  await send(chat, text, markup, true);
}
// A failed database call must not read as "you have nothing" or "done": throw, and the person is told it didn't work.
// deno-lint-ignore no-explicit-any
const must = async (q: PromiseLike<any>): Promise<any> => { const r = await q; if (r.error) throw new Error(r.error.message); return r; };
// what buyers can see: not held for checking, not expired
// deno-lint-ignore no-explicit-any
const live = (q: any) => q.eq("status", "active").eq("mod_hold", false).gt("expires_at", new Date().toISOString());
const s_ = (n: number) => n === 1 ? "" : "s";
type Btn = { text: string; url?: string; callback_data?: string; web_app?: { url: string } };
// opens a page of the site inside Telegram (a Mini App). Telegram allows these buttons in private chats only, which is the only place this bot talks.
const site = (text: string, path = "/"): Btn => ({ text, web_app: { url: SITE + path } });
const kb = (rows: Btn[][]) => ({ inline_keyboard: rows });
const esc = (t: unknown) => String(t ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const cut = (t: string, n: number) => t.length > n ? t.slice(0, n - 1) + "…" : t;

// Posters from Telegram groups control their copied listings here. Telegram itself tells us their username, so no one else can do this for them, and no account is needed.
//   /manage  status and buttons;  /pause  stop adding new posts (current listings stay until sold or deleted in the group);  /resume  start again;
//   /remove  take everything down for good. That can't be undone from the chat, so it asks once before doing it.
const UNAME = /^[A-Za-z0-9_]{4,32}$/;
const mine = (u: string) => db.from("listings").select("id", { count: "exact", head: true }).eq("source", "tgphoto").ilike("source_name", likeExact(`@${u}`));
async function optState(u: string): Promise<"on" | "paused" | "removed"> {
  const { data } = await must(db.from("tg_optout").select("note").eq("username", u).maybeSingle());
  return !data ? "on" : String(data.note || "").startsWith("paused") ? "paused" : "removed";
}
const REMOVE_BTN = { text: "🗑 Take everything down", callback_data: "g:remove" };
async function poster(chat: string, un: string, what: string, edit?: number) {
  if (!UNAME.test(un)) { await send(chat, "I need your Telegram username (Settings > Username) to find your listings. Set one and try again."); return; }
  const u = un.toLowerCase(), was = await optState(u);
  if (what === "remove") {
    const { count } = await must(mine(u).in("status", ["active", "sold"]));
    if (was === "removed" && !count) { await show(chat, "You're already removed: nothing of yours is up, and I don't list your posts.", undefined, edit); return; }
    await show(chat, `<b>Take down everything I copied from your group posts?</b>\n\n${count ? `This hides your ${count} listing${s_(count)} on janksmarket.sg, and` : "I have no listings of yours right now, but"} I won't list your posts again. You can't undo it from this chat.\n\n<b>Nothing is removed until you tap Yes.</b>`,
      kb([[{ text: "🗑 Yes, take it all down", callback_data: "g:removeyes" }], ...(was === "on" ? [[{ text: "⏸ Only stop adding new posts", callback_data: "g:pause" }]] : []), [{ text: "Cancel", callback_data: "x" }]]), edit);
    return;
  }
  if (what === "removeyes") {
    await must(db.from("tg_optout").upsert({ username: u, note: "asked the bot" }));
    const { data: hid } = await must(db.from("listings").update({ status: "hidden" }).eq("source", "tgphoto").ilike("source_name", likeExact(`@${u}`)).in("status", ["active", "sold"]).select("id"));
    const n = hid?.length || 0;
    await db.from("agent_log").insert({ actor: "importer", kind: "optout", action: "optout_request", summary: `Telegram poster @${u} asked to be removed: hid ${n} listing${s_(n)}, won't list them again. (Undo: delete their row in tg_optout and unhide.)` });
    await show(chat, `Done. ${n ? `I took down ${n} listing${s_(n)} of yours and ` : ""}I won't list your posts again. Thanks for letting me know.`, undefined, edit);
    return;
  }
  if (what === "pause" || what === "resume") {
    if (was === "removed") { await show(chat, "You asked to be removed earlier, so I'm not listing your posts. If you've changed your mind, message us from the About page on janksmarket.sg.", undefined, edit); return; }
    if (what === "pause" && was === "on") await must(db.from("tg_optout").upsert({ username: u, note: "paused by the poster via the bot" }));
    if (what === "resume" && was === "paused") await must(db.from("tg_optout").delete().eq("username", u));
    if ((what === "pause") !== (was === "paused")) await db.from("agent_log").insert({ actor: "importer", kind: "optout", action: "optout_request", summary: `Telegram poster @${u} ${what === "pause" ? "paused" : "resumed"} automatic listing via the bot.` });
    if (what === "pause") await show(chat, "⏸ <b>Paused.</b> I won't add any new posts of yours. Your current listings stay up until you mark them sold or delete the post in the group (I follow that).", kb([[{ text: "▶ Resume", callback_data: "g:resume" }], [REMOVE_BTN]]), edit);
    else await show(chat, "▶ <b>Listing automatically.</b> I'll add your new buy/sell posts.", kb([[{ text: "⏸ Pause", callback_data: "g:pause" }], [REMOVE_BTN]]), edit);
    return;
  }
  const { count } = await must(live(mine(u)));
  await show(chat, `<b>Your group posts on Janks Market</b>\n\nHi @${esc(un)}! ${count ? `I have ${count} live listing${s_(count)} of yours from the group chats, each with a link back to you.` : "I don't have any live listings of yours right now."} Prices and photos are copied as you posted them. Mark a post sold or delete it in the group and I update the listing too.\n\nStatus: <b>${was === "on" ? "listing automatically" : was}</b>`,
    kb([...(was === "on" ? [[{ text: "⏸ Stop adding my new posts", callback_data: "g:pause" }]] : was === "paused" ? [[{ text: "▶ Add my new posts again", callback_data: "g:resume" }]] : []), ...(was === "removed" && !count ? [] : [[REMOVE_BTN]]), [site("🏪 Open the site")]]), edit);
}
// /link JM123456: the code comes from the signed-in user's profile page on the site. Telegram tells us who is sending it, so we can tie that Telegram account to the site account.
async function tgLink(chat: string, from: any, raw: string) {
  const c = String(raw || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (!/^JM\d{6}$/.test(c)) { await send(chat, HOWLINK, LINKBTN); return; }
  const { data: row } = await must(db.from("tg_link_codes").select("user_id").eq("code", c).is("used_at", null).gt("expires_at", new Date().toISOString()).maybeSingle());
  if (!row) { await send(chat, "That code didn't work. It may have expired (they last 15 minutes) or been used. Get a fresh one from My profile on the site.", LINKBTN); return; }
  const tgId = Number(from?.id), un = from?.username ? String(from.username).slice(0, 32) : null;
  const { data: other } = await db.from("tg_identities").select("user_id").eq("tg_id", tgId).maybeSingle();
  if (other && other.user_id !== row.user_id) { await send(chat, "This Telegram account is already linked to a different account on the site. Log in with Telegram there instead."); return; }
  await db.from("tg_identities").delete().eq("user_id", row.user_id);
  const { error } = await db.from("tg_identities").insert({ user_id: row.user_id, tg_id: tgId, username: un });
  if (error) { await send(chat, "Couldn't link just now, please try again."); return; }
  await db.from("tg_link_codes").update({ used_at: new Date().toISOString() }).eq("code", c);
  await send(chat, `Linked${un ? ` as @${un}` : ""}! Go back to My profile on janksmarket.sg. ${un ? "If I have listings of yours from the group chats, you can take them over there." : "Set a public Telegram username (Settings > Username) if you want to take over listings copied from group chats."}`, kb([[{ text: "📋 See what I can do", callback_data: "m:menu" }]]));
}

const SITE = (Deno.env.get("SITE_URL") || "https://janksmarket.sg").replace(/\/+$/, "");
const hookOk = async (req: Request) => { const { data } = await db.rpc("agent_hook_ok", { s: req.headers.get("x-hook-secret") || "" }); return data === true; };
const norm = (s: string) => String(s || "").toLowerCase().replace(/[éÉ]/g, "e").replace(/[’‘]/g, "'").replace(/[^a-z0-9]+/g, " ").trim();
const sgd = (n: unknown) => n == null || isNaN(Number(n)) ? "-" : "S$" + Number(n).toFixed(2).replace(/\.00$/, "");
const linkOf = (l: string | null) => { const m = /^#seller-(.+)$/.exec(l || ""); return m ? `${SITE}/seller/?id=${m[1]}` : l === "#offers" ? `${SITE}/offers/` : `${SITE}/`; };
const ASK_ALERT = "What should I watch for? Reply with a card or Pokémon, and a top price if you like (e.g. charizard ex under 50).";
const ASK_PRICE = "Which card should I price-check? Reply with its name (e.g. umbreon vmax).";
const MAIN = kb([[{ text: "🔔 Alerts", callback_data: "m:alerts" }, { text: "➕ New alert", callback_data: "m:newalert" }],
  [{ text: "🔍 Prices", callback_data: "m:price" }, { text: "🎒 My listings", callback_data: "m:list" }],
  [{ text: "💬 Offers", callback_data: "m:offers" }, { text: "⚙️ Settings", callback_data: "m:set" }], [site("🏪 Open the site")]]);
async function mainMenu(chat: string, u: any, from: any, edit?: number) {
  const uid = u.user_id as string;
  const { count: al } = await db.from("alerts").select("id", { count: "exact", head: true }).eq("user_id", uid).eq("active", true);
  const { count: ls } = await live(db.from("listings").select("id", { count: "exact", head: true }).eq("seller_id", uid));
  const who = from?.first_name ? `, ${esc(from.first_name)}` : "";
  await show(chat, `<b>🔴 Janks Market SG</b>\n<i>Singapore's Pokémon card marketplace</i>\n\nWelcome back, Trainer${who}!\n\n<b>Your account</b>\n🔔 Active alerts: <b>${al || 0}</b>\n🎒 Live listings: <b>${ls || 0}</b>\n📡 Pings: <b>${u.muted ? "paused" : "on"}</b>\n\n<b>What would you like to do?</b>\n🔔 <b>Alerts</b> - see, pause or remove the cards you're hunting\n➕ <b>New alert</b> - I'll ping you the moment it's listed\n🔍 <b>Prices</b> - Singapore asking prices next to TCGplayer\n🎒 <b>My listings</b> - what you have up, mark one sold in a tap\n💬 <b>Offers</b> - accept, counter or decline\n⚙️ <b>Settings</b> - alert pings and the weekly note\n\n<i>Tap a button below 👇 or just send me a card name.</i>`, MAIN, edit);
}
const HOWLINK = "To link your Telegram: log in on janksmarket.sg, open My profile > Link Telegram, and tap the button there. Or send me the code it shows, like this: /link JM123456";
const LINKBTN = kb([[site("🔗 Open My profile", "/profile/")]]);
const BACK = [{ text: "⬅ Menu", callback_data: "m:menu" }];
const NEEDLINK = `This needs your Janks Market account linked first (one minute). ${HOWLINK}`;
const me = async (tgId: number) => (await must(db.from("tg_identities").select("user_id,muted,digest").eq("tg_id", tgId).maybeSingle())).data;
const HELP = `<b>What I can do</b>

<b>Finding cards</b>
/alert charizard ex under 50 - I message you when one is listed
/alerts - see, pause or remove your alerts
/price umbreon vmax - Singapore prices next to TCGplayer (no account needed)

<b>Selling on janksmarket.sg</b>
/mylistings - your listings, mark one sold
/offers - answer offers, and see the ones you made
/mute - pause or resume my messages
<i>Alerts and listings need your site account linked: /link</i>

<b>Did I copy your posts from a Telegram group?</b>
/manage - see, pause or take them down. No account needed.`;
const HELPKB = kb([[{ text: "📋 Menu", callback_data: "m:menu" }, { text: "✈ My group posts", callback_data: "g:manage" }]]);
// words for a button's hidden data (64 bytes at most): keeps numbers like 025/165 and "<50" readable by alertPrice and alertWords
const pack = (t: string) => t.toLowerCase().replace(/é/g, "e").replace(/★/g, " star ").replace(/(\d),(?=\d{3})/g, "$1").replace(/[^a-z0-9./<]+/g, "_").replace(/^_+|_+$/g, "");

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
    if ((count || 0) === 19) extra = "\n\nThat's your 20th alert ping today. Any more today only show in your bell on the site. /mute pauses pings.";
  }
  const rows: Btn[][] = [n.kind === "offer" ? [{ text: "💬 See and answer", callback_data: "o:list" }, site("🌐 On the site", "/offers/")] : [{ text: /&l=\d/.test(n.link || "") ? "🔗 See this card" : "🔗 See the seller's listings", web_app: { url: linkOf(n.link) } }]];
  if (n.kind === "alert") {
    const lab = /Matches your alert "(.+?)"/.exec(String(n.body || ""))?.[1];
    const { data: al } = lab ? await db.from("alerts").select("id").eq("user_id", n.user_id).eq("label", lab).limit(1) : { data: null };
    rows.push([...(al?.[0] ? [{ text: "⏸ Pause this alert", callback_data: `an:${al[0].id}` }] : []), { text: "🔕 Mute all pings", callback_data: "mn" }]);
  }
  const r = await send(String(i.tg_id), `${n.title}${n.body ? "\n" + n.body : ""}${extra}`, kb(rows));
  if (!r.ok) return `failed ${r.error_code || ""}`;   // e.g. 403: they blocked the bot. Not marked as sent.
  await db.from("notifications").update({ tg_sent_at: new Date().toISOString() }).eq("id", id);
  return "sent";
}
async function digest() {
  const wk = new Date(Date.now() - 7 * 864e5).toISOString(), old = new Date(Date.now() - 30 * 864e5).toISOString();
  const { count: fresh } = await live(db.from("listings").select("id", { count: "exact", head: true })).gte("created_at", wk);
  const { data: ids } = await db.from("tg_identities").select("user_id,tg_id").eq("muted", false).eq("digest", true);
  let sent = 0;
  for (const i of ids || []) try {
    const { count: al } = await db.from("alerts").select("id", { count: "exact", head: true }).eq("user_id", i.user_id).eq("active", true);
    const { count: hit } = await db.from("notifications").select("id", { count: "exact", head: true }).eq("user_id", i.user_id).eq("kind", "alert").gte("created_at", wk);
    const { count: stale } = await live(db.from("listings").select("id", { count: "exact", head: true })).eq("seller_id", i.user_id).lt("created_at", old);
    if (!al && !stale) continue;
    const lines = [`📬 Janks Market SG, this week: ${fresh || 0} new listings.`];
    if (al) lines.push(`Your ${al} alert${al === 1 ? "" : "s"} matched ${hit || 0} listing${hit === 1 ? "" : "s"}.`);
    if (stale) lines.push(`You have ${stale} listing${stale === 1 ? "" : "s"} older than 30 days. Still available? /mylistings to check, /sold <number> for any that are gone.`);
    lines.push("/mute digest stops this note.");
    if ((await send(String(i.tg_id), lines.join("\n"))).ok) sent++;
  } catch { /* one person's failure must not stop everyone after them */ }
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
    const cap = `${i === 0 ? "<b>🔍 Prices</b>\n<i>Nobody has listed this in Singapore yet, so here is the worldwide catalogue.</i>\n\n" : ""}${head}\n🇸🇬 <b>None listed in Singapore yet</b>${us}${eu}${!us && !eu ? "\n<i>No market price published for this card yet.</i>" : ""}`;
    const w = norm(`${nm} ${setName}`).split(" ").filter(Boolean).join("_").slice(0, 50);
    const mk = kb([[...(w ? [{ text: "🔔 Alert me when listed", callback_data: `am:${w}` }] : []), site("🔎 Full details", `/price/?q=${encodeURIComponent(nm)}`)]]);
    const img = String(p?.image || c.image || "").replace(/\.webp$/, ".jpg");
    if (img) { const x = await tgApi("sendPhoto", { chat_id: chat, photo: img, caption: cap, parse_mode: "HTML", reply_markup: mk }); if (x?.ok) continue; }
    await send(chat, cap, mk, true);
  }
  return true;
}
// Saves an alert from free text ("charizard ex jp under 50"). One place for /alert, the menu and the buttons.
async function addAlert(uid: string, raw: string): Promise<string | null> {
  const { max, rest } = alertPrice(raw), { words, lang } = alertWords(rest);
  if (!words.length) return null;
  const what = `${words.join(" ")}${lang ? ` (${lang})` : ""}${max != null ? ` under ${sgd(max)}` : ""}`;
  const key = (w: string[], l: string | null, m: unknown) => `${[...w].sort().join(" ")}|${l || ""}|${m == null ? "" : Number(m)}`;
  const { data: have } = await must(db.from("alerts").select("words,lang,max_price,active,playable,supertype,cond,mrt_line").eq("user_id", uid).limit(50));
  // an alert made on the site with more filters (condition, MRT line…) is a narrower one, not the same
  const same = (have || []).find((a: any) => !a.playable && !a.supertype && !a.cond && !a.mrt_line && key(a.words || [], a.lang, a.max_price) === key(words, lang, max));
  if (same) return `You already have that alert: ${what}${same.active ? "." : ", but it's paused. Turn it back on in /alerts."}`;
  const { error } = await db.from("alerts").insert({ user_id: uid, label: raw.trim().slice(0, 80), words, lang, max_price: max });
  if (error) return /limit/i.test(error.message) ? "You're at the 50-alert limit. Remove one in /alerts first." : "Couldn't save that alert, please try again.";
  return `Alert set: ${what}. I'll message you the moment a matching listing goes up. /alerts shows them all.`;
}
// /price works without a linked account, GUEST_PRICES times a day (Singapore time) per Telegram account (tg_price_guests.sql).
// If the count can't be kept (say, the SQL isn't applied yet), it asks for a linked account, as before.
const GUEST_PRICES = 10;
async function guestPrice(chat: string, from: any, args: string): Promise<boolean> {
  if (!args.trim()) return true;   // only asks which card
  const { data, error } = await db.rpc("tg_price_guest", { p_tg: Number(from?.id), p_max: GUEST_PRICES });
  if (!error && data === true) return true;
  if (error) await send(chat, NEEDLINK, LINKBTN);
  else await send(chat, `That's your ${GUEST_PRICES} free price checks for today. Link your Janks Market account for as many as you like, or use the price checker on the site.`, kb([[site("🔗 Link my account", "/profile/")], [site("🔎 Price checker", "/price/")]]));
  return false;
}
// ---- offers ----
// Reading is limited to the person's own offers here; every change goes through tg_offer (tg_offers.sql), which applies the site's own rules.
const OFFER_COLS = "id,buyer_id,seller_id,price,counter_price,qty,message,status,updated_at,listings(id,card_name,price,status)";
const agreed = (o: any) => Number(o.counter_price ?? o.price);
const each = (o: any, p: unknown) => `<b>${sgd(p)}</b>${o.qty > 1 ? ` each × ${o.qty}` : ""}`;
const cardOf = (o: any) => String(o.listings?.card_name || "a card no longer listed");
async function oneOffer(uid: string, id: number) {
  const { data: o } = await must(db.from("offers").select(OFFER_COLS).eq("id", id).maybeSingle());
  return o && [o.buyer_id, o.seller_id].includes(uid) ? o : null;
}
// Does it, and returns what to tell the person if the rules said no.
async function doOffer(uid: string, id: number, what: string, price: number | null): Promise<string | null> {
  const { error } = await db.rpc("tg_offer", { p_user: uid, p_offer: id, p_do: what, p_price: price });
  if (error && error.code !== "P0001") throw new Error(error.message);   // P0001: a rule's own message, written for people
  return error ? error.message : null;
}
async function offersList(chat: string, uid: string, edit?: number) {
  const q = (side: string) => must(db.from("offers").select(OFFER_COLS).eq(side, uid).in("status", ["open", "countered", "accepted"]).order("updated_at", { ascending: false }).limit(20));
  const [{ data: got }, { data: made }] = await Promise.all([q("seller_id"), q("buyer_id")]);
  const recent = Date.now() - 14 * 864e5, all = [...got.map((o: any) => ({ ...o, mine: true })), ...made].filter(o => o.status !== "accepted" || Date.parse(o.updated_at) > recent);
  // waiting for this person first, then waiting for the other side, then agreed
  const rank = (o: any) => o.status === "accepted" ? 2 : (o.status === "open") === !!o.mine ? 0 : 1;
  all.sort((a, b) => rank(a) - rank(b));
  const some = all.slice(0, 6);
  if (!some.length) { await show(chat, "<b>💬 No open offers</b>\n\nWhen someone makes an offer on your listing, I'll message you and you can answer it here. To make one, tap <b>Offer</b> on a listing on the site.", kb([[site("🏪 Open the site")], BACK]), edit); return; }
  const { data: people } = await must(db.from("profiles").select("id,display_name,telegram,whatsapp,carousell").in("id", [...new Set(some.map(o => o.mine ? o.buyer_id : o.seller_id))]));
  const who = new Map<string, any>((people || []).map((p: any) => [p.id, p])), rows: Btn[][] = [];
  const text = some.map(o => {
    const p = who.get(o.mine ? o.buyer_id : o.seller_id), name = esc(p?.display_name || "Someone"), head = `<b>${esc(cardOf(o))}</b>${o.listings?.price != null ? ` <i>(listed ${sgd(o.listings.price)})</i>` : ""} <i>#${o.id}</i>`;
    const no = { text: `✖ Decline #${o.id}`, callback_data: `od:${o.id}` }, yes = { text: `✅ Accept ${sgd(agreed(o))} #${o.id}`, callback_data: `oa:${o.id}:${agreed(o)}` };
    let say = "";
    if (o.status === "accepted") {   // contacts are shown once agreed, as on the site
      const c = [p?.telegram && `<a href="https://t.me/${esc(p.telegram)}">Telegram</a>`, p?.whatsapp && `<a href="https://wa.me/${esc(p.whatsapp)}">WhatsApp</a>`, p?.carousell && `<a href="https://www.carousell.sg/u/${esc(p.carousell)}/">Carousell</a>`].filter(Boolean).join(" · ");
      say = `✅ Agreed at ${each(o, agreed(o))} with ${name}. ${c ? `Arrange it: ${c}` : "They haven't added a contact yet."}`;
      if (o.mine && o.listings?.status === "active") rows.push([{ text: `✅ Mark sold: ${cut(cardOf(o), 24)}`, callback_data: `s:${o.listings.id}` }]);
    } else if (o.mine && o.status === "open") { say = `${name} offers ${each(o, o.price)}`; rows.push([yes], [{ text: `↩ Counter #${o.id}`, callback_data: `oc:${o.id}` }, no]); }
    else if (o.mine) say = `${name} offered ${each(o, o.price)}, you asked for ${each(o, o.counter_price)}. Waiting for them.`;
    else if (o.status === "countered") { say = `You offered ${each(o, o.price)}, ${name} asks for ${each(o, o.counter_price)}`; rows.push([yes, no]); }
    else { say = `You offered ${each(o, o.price)}. Waiting for ${name}.`; rows.push([{ text: `Withdraw #${o.id}`, callback_data: `ow:${o.id}` }]); }
    return `${head}\n${say}${o.message ? `\n<i>“${esc(cut(String(o.message), 200))}”</i>` : ""}`;
  }).join("\n\n");
  await show(chat, `<b>💬 Offers</b>\n\n${text}${all.length > some.length ? `\n\n…and ${all.length - some.length} more on the site` : ""}`, kb([...rows, [site("🌐 All offers on the site", "/offers/")], BACK]), edit);
}
const OFFERS_BTN = kb([[{ text: "💬 My offers", callback_data: "o:list" }]]);
const askCounter = (chat: string, o: any) => send(chat, `Counter offer #${o.id} for ${cut(cardOf(o), 80)}. They offered ${sgd(o.price)}${o.qty > 1 ? " each" : ""}. Reply with your price${o.qty > 1 ? " each" : ""}, e.g. 45.`, { force_reply: true, input_field_placeholder: "45" });
async function counterReply(chat: string, from: any, id: number, raw: string) {
  const u = await me(Number(from?.id)); if (!u) { await send(chat, NEEDLINK, LINKBTN); return; }
  const o = await oneOffer(u.user_id, id), m = /^(?:s?\$|sgd)?\s*(\d{1,6}(?:\.\d{1,2})?)$/i.exec(raw.replace(/(\d),(?=\d{3})/g, "$1").trim());
  if (!o) { await send(chat, "I couldn't find that offer on your account.", OFFERS_BTN); return; }
  if (!m || !(Number(m[1]) > 0)) { await send(chat, "I couldn't read a price there. Just the number, please."); await askCounter(chat, o); return; }
  const no = await doOffer(u.user_id, id, "countered", Number(m[1]));
  await send(chat, no || `Sent: you asked for ${sgd(m[1])}${o.qty > 1 ? " each" : ""} for ${cardOf(o)}. I'll message you when they answer.`, OFFERS_BTN);
}
// Commands for a linked account. Telegram tells us who is writing (from.id), so nobody can use someone else's account.
async function userCmd(chat: string, from: any, c0: string, args: string, edit?: number) {
  const u = await me(Number(from?.id));
  if (!u && c0 === "/price") { if (!await guestPrice(chat, from, args)) return; }
  else if (!u) { await send(chat, NEEDLINK, LINKBTN); return; }
  const uid = u?.user_id as string;   // only /price gets here without one, and it doesn't use it
  if (c0 === "/menu" || c0 === "/start") { await mainMenu(chat, u, from, edit); return; }
  if (c0 === "/settings") {
    await show(chat, `<b>⚙️ Settings</b>\n\n📡 Alert and offer pings: <b>${u.muted ? "paused" : "on"}</b>\n<i>Alerts arrive the moment a match is listed, up to 20 a day. Offers always come through when pings are on.</i>\n\n📬 Weekly note: <b>${u.digest ? "on" : "off"}</b>\n<i>A short Saturday summary of new listings and your alerts.</i>`, kb([[{ text: u.muted ? "▶ Turn pings on" : "🔕 Pause pings", callback_data: "tm" }], [{ text: u.digest ? "📭 Stop the weekly note" : "📬 Send me the weekly note", callback_data: "td" }], [{ text: "⬅ Back to menu", callback_data: "m:menu" }]]), edit); return;
  }
  if (c0 === "/alerts") {
    const { data, count } = await must(db.from("alerts").select("id,label,max_price,active", { count: "exact" }).eq("user_id", uid).order("created_at", { ascending: false }).limit(20));
    const more = [{ text: "➕ New alert", callback_data: "m:newalert" }, site("🌐 More options", "/alerts/")];
    if (data?.length) await show(chat, `<b>🔔 Your alerts</b>\n<i>The cards you're hunting. I message you the moment a match is listed.</i>\n\n${data.map((a: any) => `▪️ <b>${esc(a.label)}</b>${a.max_price != null ? ` <i>(under ${sgd(a.max_price)})</i>` : ""}${a.active ? "" : " ⏸ paused"} <i>#${a.id}</i>`).join("\n")}${(count || 0) > data.length ? `\n…and ${count - data.length} more on the site` : ""}\n\nTap a card below to pause or remove it${data.length > 10 ? ", or send <code>/alert delete</code> and its number" : ""}.`,
        kb([...data.slice(0, 10).map((a: any) => [{ text: `🗑 ${cut(a.label, 22)}`, callback_data: `ad:${a.id}` }, { text: a.active ? "⏸ Pause" : "▶ Resume", callback_data: `ap:${a.id}` }]), more, BACK]), edit);
    else await show(chat, "<b>🔔 No alerts yet</b>\n\nTell me which card or Pokémon you're hunting and I'll message you the moment it's listed. Add a top price if you like.\n\nTap <b>New alert</b>, or send <code>/alert charizard ex under 50</code>.", kb([more, BACK]), edit);
    return;
  }
  if (c0 === "/alert") {
    const del = /^(?:delete|remove|del)\s+#?(\d+)$/i.exec(args.trim());
    if (del) { const { data } = await must(db.from("alerts").delete().eq("id", Number(del[1])).eq("user_id", uid).select("id")); await send(chat, data?.length ? `Removed alert #${del[1]}.` : "I couldn't find that alert on your account. Send /alerts to see the numbers."); return; }
    const done = await addAlert(uid, args);
    if (done) await send(chat, done); else await send(chat, ASK_ALERT, { force_reply: true, input_field_placeholder: "charizard ex under 50" });
    return;
  }
  if (c0 === "/mute" && /^digest/i.test(args.trim())) { await must(db.from("tg_identities").update({ digest: !u.digest }).eq("user_id", uid)); await send(chat, u.digest ? "Weekly note off. /mute digest turns it back on." : "Weekly note on."); return; }
  if (c0 === "/mute" || c0 === "/unmute") {
    const to = c0 === "/unmute" ? false : !u.muted;
    await must(db.from("tg_identities").update({ muted: to }).eq("user_id", uid));
    await send(chat, to ? "Paused. No more alert or offer pings here (they still show in your bell on the site). Send /unmute to turn them back on." : "Pings are back on: alerts the moment a match is listed, and offers on your listings."); return;
  }
  if (c0 === "/price") {
    if (!args.trim()) { await send(chat, ASK_PRICE, { force_reply: true, input_field_placeholder: "umbreon vmax" }); return; }
    void tgApi("sendChatAction", { chat_id: chat, action: "typing" });   // the worldwide lookup can take several seconds
    let { data } = await must(db.rpc("price_cards", { q: args.trim(), sort: "listed", lim: 3, off: 0, lang_f: null }));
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
    // one message per result, so each card gets its own picture, prices and alert button
    for (let i = 0; i < (data as any[]).length; i++) {
      const r = (data as any[])[i], w = norm(r.card_name).split(" ").filter(Boolean).join("_").slice(0, 50);
      const cap = `${i === 0 ? `<b>🔍 Prices</b>\n\n${note}` : ""}${lines[i]}`, mk = kb([[...(w ? [{ text: "🔔 Alert me when listed", callback_data: `am:${w}` }] : []), site("🔎 Full details", `/price/?q=${q}`)]]);
      const img = r.image_url ? String(r.image_url).replace(/\.webp$/, ".jpg") : "";
      if (img) { const x = await tgApi("sendPhoto", { chat_id: chat, photo: img, caption: cap, parse_mode: "HTML", reply_markup: mk }); if (x?.ok) continue; }
      await send(chat, cap, mk, true);
    }
    return;
  }
  if (c0 === "/mylistings") {
    const [{ data, count }, { count: up }] = await Promise.all([
      must(db.from("listings").select("id,card_name,price,condition,created_at,expires_at,mod_hold", { count: "exact" }).eq("seller_id", uid).eq("status", "active").order("created_at", { ascending: false }).limit(15)),
      must(live(db.from("listings").select("id", { count: "exact", head: true }).eq("seller_id", uid)))]);
    const off = (count || 0) - (up || 0), why = (l: any) => l.mod_hold ? " 🔎 being checked" : Date.parse(l.expires_at) <= Date.now() ? " ⌛ expired" : "";
    if (!data?.length) { await show(chat, "<b>🎒 No listings yet</b>\n\nListing is free and takes a minute.", kb([[site("➕ List cards (free)", "/sell/")], BACK]), edit); return; }
    await show(chat, `<b>🎒 My listings</b>\n<i>${up || 0} live listing${s_(up || 0)}${off > 0 ? `, ${off} not showing to buyers` : ""}</i>\n\n${data.map((l: any) => `▪️ <b>${esc(l.card_name)}</b> - ${sgd(l.price)} · ${esc(l.condition)} · ${Math.max(0, Math.floor((Date.now() - new Date(l.created_at).getTime()) / 864e5))}d <i>(#${l.id})</i>${why(l)}`).join("\n")}${(count || 0) > 15 ? `\n…and ${(count || 0) - 15} more` : ""}\n\nSold one? Tap it below.`,
      kb([...data.slice(0, 8).map((l: any) => [{ text: `✅ Sold: ${cut(l.card_name, 24)} #${l.id}`, callback_data: `s:${l.id}` }]), [site("🌐 Manage on the site", "/me/")], BACK]), edit);
    return;
  }
  if (c0 === "/offers") { await offersList(chat, uid, edit); return; }
  if (c0 === "/sold") {
    const id = Number(/^#?(\d+)$/.exec(args.trim())?.[1]);
    if (!id) { await send(chat, "Which listing? Send /mylistings, then /sold <number>."); return; }
    const { data } = await must(db.from("listings").update({ status: "sold", sold_reason: "seller_on_site", sold_note: "Marked sold via the Telegram bot" }).eq("id", id).eq("seller_id", uid).eq("status", "active").select("card_name"));
    await send(chat, data?.length ? `Marked sold: ${data[0].card_name}. Congrats!` : "I couldn't find a live listing with that number on your account. /mylistings shows yours."); return;
  }
}

// Button taps. Telegram tells us who tapped (from.id), so only the linked owner of an alert or listing can change it.
async function callback(q: any) {
  const chat = String(q?.message?.chat?.id ?? ""), from = q?.from, d = String(q?.data || ""), priv = q?.message?.chat?.type === "private";
  const ans = (text?: string) => tgApi("answerCallbackQuery", { callback_query_id: q.id, ...(text ? { text: text.slice(0, 190) } : {}) });
  if (!chat || !priv) { await ans(); return; }
  const [k, v = ""] = [d.split(":")[0], d.slice(d.indexOf(":") + 1)], edit = Number(q.message.message_id) || undefined, shown = String(q.message.text || "");
  if (k === "x") { await ans(); await show(chat, "Cancelled, nothing changed.", undefined, edit); return; }
  if (k === "g") { await ans(); await poster(chat, String(from?.username || ""), v, edit); return; }   // group posters: no account needed
  if (d === "m:price") { await ans(); await userCmd(chat, from, "/price", ""); return; }   // prices: no account needed
  if (k === "pq") { await ans(); await userCmd(chat, from, "/price", v.replace(/_/g, " ")); return; }
  const u = await me(Number(from?.id));
  if (!u) { await ans(); await send(chat, NEEDLINK, LINKBTN); return; }
  const uid = u.user_id as string;
  if (k === "m") {
    await ans();
    if (v === "newalert") await send(chat, ASK_ALERT, { force_reply: true, input_field_placeholder: "charizard ex under 50" });
    else await userCmd(chat, from, v === "alerts" ? "/alerts" : v === "list" ? "/mylistings" : v === "offers" ? "/offers" : v === "menu" ? "/menu" : "/settings", "", edit);
  } else if (k === "ad" || k === "ap" || k === "an") {   // delete, pause/resume (the list), pause only (under an alert ping)
    const id = Number(v);
    if (k === "ad") { const { data } = await must(db.from("alerts").delete().eq("id", id).eq("user_id", uid).select("id")); await ans(data?.length ? "Alert removed" : "Not found"); }
    else {
      const { data: a } = await must(db.from("alerts").select("active").eq("id", id).eq("user_id", uid).maybeSingle()), on = k === "ap" && !a?.active;
      if (a) await must(db.from("alerts").update({ active: on }).eq("id", id).eq("user_id", uid));
      await ans(!a ? "Not found" : on ? "Alert back on" : "Alert paused. Turn it back on in /alerts.");
    }
    if (/^(🔔 Your alerts|📕)/.test(shown)) await userCmd(chat, from, "/alerts", "", edit);   // refresh the list; leave an alert ping as it is
  } else if (k === "am") {
    await ans(await addAlert(uid, v.replace(/_/g, " ")) || "Couldn't read a card name there");
  } else if (k === "tm" || k === "mn") {
    const to = k === "mn" || !u.muted;
    await must(db.from("tg_identities").update({ muted: to }).eq("user_id", uid)); await ans(to ? "Pings paused. /unmute turns them back on." : "Pings are on");
    if (/^(⚙️ Settings|💻)/.test(shown)) await userCmd(chat, from, "/settings", "", edit);
  } else if (k === "td") {
    await must(db.from("tg_identities").update({ digest: !u.digest }).eq("user_id", uid)); await ans(u.digest ? "Weekly note off" : "Weekly note on");
    await userCmd(chat, from, "/settings", "", edit);
  } else if (k === "o") {
    await ans(); await offersList(chat, uid);
  } else if (k === "oa" || k === "od" || k === "ow" || k === "oc") {   // these can't be undone, so ask once (a counter asks for the price instead)
    const [id, price] = v.split(":"), o = await oneOffer(uid, Number(id));
    await ans();
    if (!o || !["open", "countered"].includes(o.status)) { await send(chat, "That offer is closed now.", OFFERS_BTN); return; }
    if (k === "oc") { await askCounter(chat, o); return; }
    const other = o.seller_id === uid ? "buyer" : "seller", yes = (text: string, what: string) => kb([[{ text, callback_data: `oy:${what}:${o.id}${price ? `:${price}` : ""}` }, { text: "Cancel", callback_data: "x" }]]);
    if (k === "oa") await send(chat, `Accept ${sgd(price)}${o.qty > 1 ? ` each for ${o.qty}` : ""} for ${cardOf(o)}? The ${other} is told at once.`, yes("✅ Yes, accept", "accepted"));
    else if (k === "od") await send(chat, `Decline the offer for ${cardOf(o)}?`, yes("✖ Yes, decline", "declined"));
    else await send(chat, `Withdraw your offer for ${cardOf(o)}?`, yes("Yes, withdraw", "withdrawn"));
  } else if (k === "oy") {
    const [what, id, price] = v.split(":"), no = await doOffer(uid, Number(id), what, price ? Number(price) : null);
    await ans(no ? undefined : "Done");
    await show(chat, no ? esc(no) : what === "accepted" ? "✅ <b>Accepted.</b> Tap below for how to reach them, then arrange payment and the meetup." : what === "declined" ? "Declined." : "Offer withdrawn.", OFFERS_BTN, edit);
  } else if (k === "s") {
    const { data: l } = await must(db.from("listings").select("card_name,price").eq("id", Number(v)).eq("seller_id", uid).eq("status", "active").maybeSingle());
    await ans();
    if (!l) await send(chat, "I couldn't find that listing any more. /mylistings shows yours."); else await send(chat, `Mark ${l.card_name} (${sgd(l.price)}) as sold?`, kb([[{ text: "✅ Yes, sold", callback_data: `sy:${v}` }, { text: "Cancel", callback_data: "x" }]]));
  } else if (k === "sy") {
    const { data } = await must(db.from("listings").update({ status: "sold", sold_reason: "seller_on_site", sold_note: "Marked sold via the Telegram bot" }).eq("id", Number(v)).eq("seller_id", uid).eq("status", "active").select("card_name"));
    await ans(data?.length ? "Marked sold" : "Not found");
    await show(chat, data?.length ? `✅ Marked sold: ${esc(data[0].card_name)}. Congrats!` : "That listing isn't up any more, so there was nothing to mark sold.", undefined, edit);
  } else await ans();
}

const USER_CMDS = ["/alerts", "/alert", "/mute", "/unmute", "/price", "/mylistings", "/sold", "/offers", "/menu", "/settings"];
const WELCOME = "<b>🔴 Janks Market SG</b>\n<i>Singapore's Pokémon card marketplace</i>\n\nBrowse, price-check and list Pokémon cards from Singapore sellers, free.\n\n<b>Link your account</b>\nThen I'll ping you the moment a card you're hunting is listed, tell you when someone makes an offer, and let you manage your listings from this chat.\n\n<b>How to link (1 minute)</b>\n1. Log in on janksmarket.sg\n2. My profile → Link Telegram\n3. Tap the button there, or send me the code: <code>/link JM123456</code>\n\n<b>Sell in a Telegram group?</b>\nTap <b>My group posts</b> to see, pause or take down cards I copied from you. No account needed.\n\n<b>Just want a price?</b>\nSend <code>/price umbreon vmax</code>. No account needed.";
// A message to the bot. Private chats only: it says nothing in groups.
async function onMessage(msg: any) {
  if (msg?.chat?.type !== "private") return;
  const chat = String(msg.chat.id), raw = String(msg.text || msg.caption || "").trim(), c0 = raw.toLowerCase().split(/[\s@]/)[0], un = String(msg.from?.username || "");
  const args = raw.split(/\s+/).slice(1).join(" "), rt = String(msg.reply_to_message?.text || ""), isReply = msg.reply_to_message?.from?.is_bot && !raw.startsWith("/");
  if (isReply && rt === ASK_ALERT) return userCmd(chat, msg.from, "/alert", raw);
  if (isReply && rt === ASK_PRICE) return userCmd(chat, msg.from, "/price", raw);
  const co = isReply ? /^Counter offer #(\d+) /.exec(rt) : null; if (co) return counterReply(chat, msg.from, Number(co[1]), raw);
  if (USER_CMDS.includes(c0)) return userCmd(chat, msg.from, c0, args);
  if (c0 === "/start") {   // the site links here with t.me/<bot>?start=remove, ?start=manage or ?start=<link code>
    const to = args.trim().toLowerCase();
    if (to === "remove" || to === "manage") return poster(chat, un, to);
    if (/^jm\d{6}$/.test(to)) return tgLink(chat, msg.from, to);
    const l = await me(Number(msg.from?.id));
    return l ? mainMenu(chat, l, msg.from) : show(chat, WELCOME, kb([[site("🔗 Link my account", "/profile/")], [{ text: "🔍 Check a price", callback_data: "m:price" }, { text: "✈ My group posts", callback_data: "g:manage" }], [site("🏪 Open the site")]]));
  }
  if (c0 === "/stop") {
    if ((await me(Number(msg.from?.id)))) await send(chat, "To stop alert and offer messages, send /mute.");
    return poster(chat, un, "remove");
  }
  if (c0 === "/link") return tgLink(chat, msg.from, args.split(" ")[0] || "");
  if (/^jm\s?\d{6}$/i.test(raw)) return tgLink(chat, msg.from, raw);   // just the code, without /link
  if (["/remove", "/pause", "/resume"].includes(c0)) return poster(chat, un, c0.slice(1));
  if (["/takeover", "/claim", "/manage", "/status"].includes(c0)) return poster(chat, un, "manage");
  // a bare card name from a linked account: offer the two things people want
  const words = raw.startsWith("/") ? "" : pack(raw);
  if (words.length >= 3 && words.length <= 50 && !/^(hi|hello|hey|thanks|thank_you|thx|ok|okay|yes|no|help|stop|start|menu)$/.test(words) && await me(Number(msg.from?.id))) {
    const q = pack(alertPrice(words.replace(/_/g, " ")).rest);
    await send(chat, `"${cut(raw, 60)}": what would you like?`, kb([[...(q ? [{ text: "🔍 Check the price", callback_data: `pq:${q}` }] : []), { text: "🎯 Alert me when listed", callback_data: `am:${words}` }]]));
    return;
  }
  await show(chat, `${raw.startsWith("/") && c0 !== "/help" ? "I don't know that command.\n\n" : ""}${HELP}`, HELPKB);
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
    await reset("public", BOT, { default: SELLER_COMMANDS, all_private_chats: SELLER_COMMANDS });
    const B = Deno.env.get("TG_BOT_TOKEN") || "";
    if (B) {
      await reset("backend", B, {});
      for (const id of [Deno.env.get("TG_OWNER_CHAT"), Deno.env.get("TG_ADMIN_CHAT")].filter(Boolean)) out[`backend_chat_${id}`] = (await api(B, "setMyCommands", { commands: OWNER_COMMANDS, scope: { type: "chat", chat_id: Number(id) } })).ok;
    }
    // &app=1: the button beside the message box opens the site; &app=0: back to the list of commands. Left alone without it.
    if (qp.has("app")) out.menu_button = await api(BOT, "setChatMenuButton", { menu_button: qp.get("app") === "1" ? { type: "web_app", text: "Open site", web_app: { url: `${SITE}/` } } : { type: "commands" } });
    return new Response(JSON.stringify(out), { headers: { "content-type": "application/json" } });
  }
  if (qp.get("notify")) { if (!await hookOk(req)) return new Response("forbidden", { status: 403 }); return new Response(await notify(Number(qp.get("notify"))).catch(e => `error ${(e as Error).message}`)); }
  if (qp.get("find")) { if (!await hookOk(req)) return new Response("forbidden", { status: 403 }); const f = await catalogue(qp.get("find")!); const sets = await setNames(); return new Response(JSON.stringify(f.map(c => ({ id: c.id, name: c.name, num: c.num, set: sets.get(setOf(String(c.id))) || null, image: !!c.image })))); }
  if (qp.get("digest")) { if (!await hookOk(req)) return new Response("forbidden", { status: 403 }); return new Response(`sent ${await digest().catch(() => -1)}`); }
  if (req.headers.get("x-telegram-bot-api-secret-token") !== await hookSecret()) return new Response("forbidden", { status: 403 });
  const u = await req.json().catch(() => ({}));
  const q = u?.callback_query, who = q ? q.message?.chat : u?.message?.chat;
  await later((q ? callback(q) : onMessage(u?.message)).catch(async e => {
    console.error("tgpublic", String((e as Error)?.message || e).replaceAll(BOT, "…"));
    if (q) await tgApi("answerCallbackQuery", { callback_query_id: q.id });   // stops the button's spinner
    if (who?.type === "private") await send(String(who.id), "Sorry, that didn't work. Please try again in a minute.");
  }));
  return new Response("ok");
});
