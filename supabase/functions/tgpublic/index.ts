// The PUBLIC Janks Market SG Telegram bot (what sellers see): /remove, /pause, /resume, /manage, /takeover, /link and a short help text.
// Everything for the owner (daily note, /log, /lot, /stats, agent pings) lives on the backend bot, in the tgbot function.
// Secrets: TG_PUBLIC_BOT_TOKEN (this bot), TG_BOT_TOKEN is NOT used here. Webhook secret is derived from the token, nothing extra to store.
//   ?setup=1 (run token): points this bot's webhook here.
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
      { command: "manage", description: "See your listings from the groups" },
      { command: "pause", description: "Stop adding new posts of yours" },
      { command: "resume", description: "Start adding your posts again" },
      { command: "link", description: "Link Telegram to your site account" },
      { command: "remove", description: "Take everything down for good" }];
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
  if (req.headers.get("x-telegram-bot-api-secret-token") !== await hookSecret()) return new Response("forbidden", { status: 403 });
  const u = await req.json().catch(() => ({}));
  const msg = u?.message, chat = String(msg?.chat?.id ?? ""), text = String(msg?.text || msg?.caption || "").trim().toLowerCase();
  if (!chat) return new Response("ok");
  const c0 = text.split(/[\s@]/)[0], priv = msg?.chat?.type === "private", un = String(msg?.from?.username || "");
  if (c0 === "/remove" || c0 === "/stop") await tgRemove(chat, un, priv);
  else if (c0 === "/link") await tgLink(chat, msg?.from, priv, String(msg?.text || "").split(/\s+/)[1] || "");
  else if (["/takeover", "/claim", "/manage", "/pause", "/resume", "/status"].includes(c0)) await tgManage(chat, un, priv, c0);
  else if (priv) await send(chat, "Janks Market SG (janksmarket.sg) lists cards that people post for sale in Singapore Pokémon Telegram groups, with a link back to you. If you'd rather not be listed, send /remove from your own Telegram account and I'll take your listings down and stop listing you. To see or control them yourself, send /manage.");
  return new Response("ok");
});
