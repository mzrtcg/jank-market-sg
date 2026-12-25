// On-demand: dresses a Telegram bot up (name, description, logo) and sets who sees which commands.
//   (default)  the BACKEND bot (TG_BOT_TOKEN, owner only): "Janks HQ", blue master ball (<site>/bot-logo-backend.jpg)
//   ?bot=public the public seller bot (TG_PUBLIC_BOT_TOKEN, falls back to TG_BOT_TOKEN): "Janks Market SG", pink master ball (<site>/bot-logo.jpg)
// Auth: x-hook-secret. Secrets used: TG_BOT_TOKEN, TG_PUBLIC_BOT_TOKEN, TG_ADMIN_CHAT, SITE_URL.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import { OWNER_COMMANDS, SELLER_COMMANDS } from "../_shared/bot.ts";

const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const ADMIN = String(Deno.env.get("TG_ADMIN_CHAT") || "");
const SITE = (Deno.env.get("SITE_URL") || "https://janksmarket.sg/").replace(/\/$/, "");

Deno.serve(async (req) => {
  const { data: ok } = await admin.rpc("agent_hook_ok", { s: req.headers.get("x-hook-secret") ?? "" });
  if (!ok) return new Response("no", { status: 401 });
  const pub = new URL(req.url).searchParams.get("bot") === "public";
  const BOT = (pub ? Deno.env.get("TG_PUBLIC_BOT_TOKEN") || Deno.env.get("TG_BOT_TOKEN") : Deno.env.get("TG_BOT_TOKEN")) || "";
  if (!BOT) return new Response("bot not configured", { status: 500 });
  const api = async (m: string, body: unknown) => { const r = await fetch(`https://api.telegram.org/bot${BOT}/${m}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }); const j = await r.json().catch(() => ({})); return { ok: !!j.ok, desc: j.description }; };
  const out: Record<string, unknown> = {};
  if (pub) {
    out.name = await api("setMyName", { name: "Janks Market SG" });
    out.short = await api("setMyShortDescription", { short_description: "Pokémon cards for sale in Singapore. Sellers: manage your listings here." });
    out.description = await api("setMyDescription", { description: "Janks Market SG (janksmarket.sg) is a free place to find Pokémon cards for sale in Singapore. We list cards posted in local Telegram buy/sell groups and on Carousell, always with a link back to the seller.\n\nSellers: tap Start, then /manage to see your listings, pause new ones, or take everything down. Buyers: browse at janksmarket.sg" });
    out.commands = await api("setMyCommands", { commands: SELLER_COMMANDS, scope: { type: "default" } });
  } else {
    out.name = await api("setMyName", { name: "Janks HQ" });
    out.short = await api("setMyShortDescription", { short_description: "Janks back office: agent notes, logs and stats. Owner only." });
    out.description = await api("setMyDescription", { description: "The Janks back office. Daily notes, agent logs and site stats for Janks Market SG and Janks bulk buying. Private: it only answers the owner." });
    out.commands = await api("setMyCommands", { commands: OWNER_COMMANDS, scope: { type: "default" } });
    if (ADMIN) out.adminCommands = await api("setMyCommands", { commands: OWNER_COMMANDS, scope: { type: "chat", chat_id: Number(ADMIN) } });
  }
  try {
    const img = await fetch(`${SITE}/${pub ? "bot-logo.jpg" : "bot-logo-backend.jpg"}`);
    if (!img.ok) throw new Error(`logo ${img.status}`);
    const fd = new FormData();
    fd.append("photo", JSON.stringify({ type: "static", photo: "attach://logo" }));
    fd.append("logo", new Blob([await img.arrayBuffer()], { type: "image/jpeg" }), "logo.jpg");
    const r = await fetch(`https://api.telegram.org/bot${BOT}/setMyProfilePhoto`, { method: "POST", body: fd });
    const j = await r.json().catch(() => ({})); out.photo = { ok: !!j.ok, desc: j.description };
  } catch (e) { out.photo = { ok: false, desc: String((e as Error).message) }; }
  return new Response(JSON.stringify(out), { headers: { "content-type": "application/json" } });
});
