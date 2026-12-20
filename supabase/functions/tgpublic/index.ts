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

const URL_ = Deno.env.get("SUPABASE_URL")!;
const db = createClient(URL_, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const BOT = Deno.env.get("TG_PUBLIC_BOT_TOKEN") || "";
const hookSecret = async () => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${BOT}|jank-market-webhook`)))]
  .map(b => b.toString(16).padStart(2, "0")).join("").slice(0, 48);
const send = (chat: string, text: string) => fetch(`https://api.telegram.org/bot${BOT}/sendMessage`, { method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ chat_id: chat, text, disable_web_page_preview: true }), signal: AbortSignal.timeout(10000) });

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

const SITE = Deno.env.get("SITE_URL") || "https://janksmarket.sg";
const hookOk = async (req: Request) => { const { data } = await db.rpc("agent_hook_ok", { s: req.headers.get("x-hook-secret") || "" }); return data === true; };
const norm = (s: string) => String(s || "").toLowerCase().replace(/[éÉ]/g, "e").replace(/[’‘]/g, "'").replace(/[^a-z0-9]+/g, " ").trim();
const sgd = (n: unknown) => n == null || isNaN(Number(n)) ? "-" : "S$" + Number(n).toFixed(2).replace(/\.00$/, "");
const linkOf = (l: string | null) => { const m = /^#seller-(.+)$/.exec(l || ""); return m ? `${SITE}/seller/?id=${m[1]}` : l === "#offers" ? `${SITE}/offers/` : SITE; };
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
  await send(String(i.tg_id), `${n.title}${n.body ? "\n" + n.body : ""}\n${linkOf(n.link)}${extra}`);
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
// Commands for a linked account. Telegram tells us who is writing (from.id), so nobody can use someone else's account.
async function userCmd(chat: string, from: any, c0: string, args: string) {
  const u = await me(Number(from?.id));
  if (!u) { await send(chat, NEEDLINK); return; }
  const uid = u.user_id as string;
  if (c0 === "/alerts") {
    const { data } = await db.from("alerts").select("id,label,max_price,active").eq("user_id", uid).order("created_at", { ascending: false }).limit(20);
    await send(chat, data?.length ? `Your alerts (I message you the moment a match is listed):\n${data.map(a => `#${a.id} ${a.label}${a.max_price != null ? ` (under ${sgd(a.max_price)})` : ""}${a.active ? "" : " [paused on the site]"}`).join("\n")}\n\nAdd: /alert charizard ex under 50\nRemove: /alert delete 12\nMore options (language, condition, MRT line) are on ${SITE}/alerts/`
      : "You have no alerts yet. Add one: /alert charizard ex under 50 (a card name or a Pokémon, with an optional top price).");
    return;
  }
  if (c0 === "/alert") {
    const del = /^(?:delete|remove|del)\s+#?(\d+)$/i.exec(args.trim());
    if (del) { const { data } = await db.from("alerts").delete().eq("id", Number(del[1])).eq("user_id", uid).select("id"); await send(chat, data?.length ? `Removed alert #${del[1]}.` : "I couldn't find that alert on your account. Send /alerts to see the numbers."); return; }
    const pm = /\b(?:under|below|max|<=?)\s*(?:s?\$)?\s*(\d+(?:\.\d+)?)/i.exec(args), max = pm ? Number(pm[1]) : null;
    const words = norm((pm ? args.replace(pm[0], " ") : args).replace(/★/g, " star ").replace(/(\d+)\s*\/\s*\d+/g, "$1")).split(" ").filter(Boolean).slice(0, 8);
    if (!words.length) { await send(chat, "Tell me what to watch for, e.g. /alert umbreon vmax under 120 or /alert pikachu. I'll message you the moment a matching card is listed."); return; }
    const { error } = await db.from("alerts").insert({ user_id: uid, label: args.trim().slice(0, 80), words, max_price: max });
    await send(chat, error ? (/limit/i.test(error.message) ? "You're at the 50-alert limit. Remove one with /alert delete <number> (see /alerts)." : "Couldn't save that alert, please try again.")
      : `Alert set: ${words.join(" ")}${max != null ? ` under ${sgd(max)}` : ""}. I'll message you the moment a matching listing goes up. /alerts shows them all.`);
    return;
  }
  if (c0 === "/mute" && /^digest/i.test(args.trim())) { await db.from("tg_identities").update({ digest: !u.digest }).eq("user_id", uid); await send(chat, u.digest ? "Weekly note off. /mute digest turns it back on." : "Weekly note on."); return; }
  if (c0 === "/mute" || c0 === "/unmute") {
    const to = c0 === "/unmute" ? false : !u.muted;
    await db.from("tg_identities").update({ muted: to }).eq("user_id", uid);
    await send(chat, to ? "Paused. No more alert or offer pings here (they still show in your bell on the site). Send /unmute to turn them back on." : "Pings are back on: alerts the moment a match is listed, and offers on your listings."); return;
  }
  if (c0 === "/price") {
    if (!args.trim()) { await send(chat, "Which card? e.g. /price umbreon vmax"); return; }
    const { data } = await db.rpc("price_cards", { q: args.trim(), sort: "listed", lim: 3, off: 0, lang_f: null });
    const q = encodeURIComponent(args.trim());
    if (!data?.length) { await send(chat, `Nothing found for "${args.trim().slice(0, 40)}". Try a shorter name.\n${SITE}/price/?q=${q}`); return; }
    const lines = (data as any[]).map(r => {
      const mk = Object.values((r.tcg?.prices || {}) as Record<string, any>).map(v => v?.market).find(v => v != null);
      return `${r.card_name}${r.set_name ? ` · ${r.set_name}` : ""}${r.num ? ` #${r.num}` : ""}${r.lang ? ` (${r.lang})` : ""}\n  ${r.active_n ? `${r.active_n} listed in Singapore: ${sgd(r.lo)}${r.hi != null && r.hi !== r.lo ? ` to ${sgd(r.hi)}` : ""} (median ${sgd(r.med)})` : "none listed in Singapore right now"}${r.sold_n ? ` · ${r.sold_n} sold here` : ""}${mk != null ? `\n  TCGplayer market: US$${Number(mk).toFixed(2)}` : ""}`; });
    await send(chat, `${lines.join("\n\n")}\n\nFull details: ${SITE}/price/?q=${q}`); return;
  }
  if (c0 === "/mylistings") {
    const { data, count } = await db.from("listings").select("id,card_name,price,condition,created_at", { count: "exact" }).eq("seller_id", uid).eq("status", "active").order("created_at", { ascending: false }).limit(15);
    await send(chat, data?.length ? `You have ${count} live listing${count === 1 ? "" : "s"}:\n${data.map(l => `#${l.id} ${l.card_name} · ${sgd(l.price)} · ${l.condition} · ${Math.max(0, Math.floor((Date.now() - new Date(l.created_at).getTime()) / 864e5))}d`).join("\n")}${(count || 0) > 15 ? `\n…and ${(count || 0) - 15} more` : ""}\n\nSold one? /sold <number>\nManage them all: ${SITE}/me/` : `You have no live listings. List cards free at ${SITE}/sell/`);
    return;
  }
  if (c0 === "/sold") {
    const id = Number(/^#?(\d+)$/.exec(args.trim())?.[1]);
    if (!id) { await send(chat, "Which listing? Send /mylistings, then /sold <number>."); return; }
    const { data } = await db.from("listings").update({ status: "sold", sold_reason: "seller_on_site", sold_note: "Marked sold via the Telegram bot" }).eq("id", id).eq("seller_id", uid).eq("status", "active").select("card_name");
    await send(chat, data?.length ? `Marked sold: ${data[0].card_name}. Congrats!` : "I couldn't find a live listing with that number on your account. /mylistings shows yours."); return;
  }
}

Deno.serve(async req => {
  if (!BOT) return new Response("public bot not configured", { status: 500 });
  const qp = new URL(req.url).searchParams;
  if (qp.get("setup")) {
    const { data: ok } = await db.rpc("check_run_token", { t: req.headers.get("x-run-token") || "" });
    if (ok !== true) return new Response("forbidden", { status: 403 });
    const r = await fetch(`https://api.telegram.org/bot${BOT}/setWebhook`, { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ url: `${URL_}/functions/v1/tgpublic`, secret_token: await hookSecret(), allowed_updates: ["message"], drop_pending_updates: true }) });
    return new Response(JSON.stringify(await r.json()), { headers: { "content-type": "application/json" } });
  }
  if (qp.get("menus")) {
    const { data: ok } = await db.rpc("check_run_token", { t: req.headers.get("x-run-token") || "" });
    if (ok !== true) return new Response("forbidden", { status: 403 });
    const api = async (tok: string, m: string, body: unknown) => (await fetch(`https://api.telegram.org/bot${tok}/${m}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })).json();
    const seller = [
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
  if (qp.get("digest")) { if (!await hookOk(req)) return new Response("forbidden", { status: 403 }); return new Response(`sent ${await digest().catch(() => -1)}`); }
  if (req.headers.get("x-telegram-bot-api-secret-token") !== await hookSecret()) return new Response("forbidden", { status: 403 });
  const u = await req.json().catch(() => ({}));
  const msg = u?.message, chat = String(msg?.chat?.id ?? ""), text = String(msg?.text || msg?.caption || "").trim().toLowerCase();
  if (!chat) return new Response("ok");
  const c0 = text.split(/[\s@]/)[0], priv = msg?.chat?.type === "private", un = String(msg?.from?.username || "");
  const args = String(msg?.text || "").trim().split(/\s+/).slice(1).join(" ");
  if (priv && ["/alerts", "/alert", "/mute", "/unmute", "/price", "/mylistings", "/sold"].includes(c0)) await userCmd(chat, msg?.from, c0, args);
  else if (c0 === "/remove" || c0 === "/stop") await tgRemove(chat, un, priv);
  else if (c0 === "/link") await tgLink(chat, msg?.from, priv, String(msg?.text || "").split(/\s+/)[1] || "");
  else if (["/takeover", "/claim", "/manage", "/pause", "/resume", "/status"].includes(c0)) await tgManage(chat, un, priv, c0);
  else if (priv) await send(chat, "Janks Market SG (janksmarket.sg) lists cards that people post for sale in Singapore Pokémon Telegram groups, with a link back to you. If you'd rather not be listed, send /remove from your own Telegram account and I'll take your listings down and stop listing you. To see or control them yourself, send /manage.\n\nWith your Janks Market account linked (/link), I can also message you the moment a card you want is listed: /alert charizard ex under 50. Other commands: /alerts, /price <card>, /mylistings, /sold, /mute.");
  return new Response("ok");
});
