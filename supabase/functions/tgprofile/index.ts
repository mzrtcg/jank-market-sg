// On-demand: dresses the Telegram bot up for the public (name, description, logo) and sets who sees which commands.
// Everyone sees only the seller commands; the stats commands are registered for the admin's chat alone.
// Auth: x-hook-secret. Secrets used: TG_BOT_TOKEN, TG_ADMIN_CHAT, SITE_URL. The logo is fetched from <site>/bot-logo.jpg.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const BOT = Deno.env.get("TG_BOT_TOKEN") || "", ADMIN = String(Deno.env.get("TG_ADMIN_CHAT") || "");
const SITE = (Deno.env.get("SITE_URL") || "https://janksmarket.sg/").replace(/\/$/, "");
const api = async (m: string, body: unknown) => { const r = await fetch(`https://api.telegram.org/bot${BOT}/${m}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }); const j = await r.json().catch(() => ({})); return { ok: !!j.ok, desc: j.description }; };

const SELLER = [
  { command: "manage", description: "See your listings and your options" },
  { command: "pause", description: "Stop adding my new posts" },
  { command: "resume", description: "Add my new posts again" },
  { command: "remove", description: "Take everything down, never list me" },
  { command: "link", description: "Link this Telegram to your site account" }];
const ADMINCMDS = [
  { command: "stats", description: "Today so far" }, { command: "yesterday", description: "Yesterday" },
  { command: "week", description: "Last 7 days" }, { command: "month", description: "Last 30 days" }, { command: "donations", description: "Crypto donations received" }, ...SELLER];

Deno.serve(async (req) => {
  const { data: ok } = await admin.rpc("agent_hook_ok", { s: req.headers.get("x-hook-secret") ?? "" });
  if (!ok) return new Response("no", { status: 401 });
  if (!BOT) return new Response("bot not configured", { status: 500 });
  const out: Record<string, unknown> = {};
  out.name = await api("setMyName", { name: "Janks Market SG" });
  out.short = await api("setMyShortDescription", { short_description: "Pokémon cards for sale in Singapore. Sellers: manage your listings here." });
  out.description = await api("setMyDescription", { description: "Janks Market SG (janksmarket.sg) is a free place to find Pokémon cards for sale in Singapore. We list cards posted in local Telegram buy/sell groups and on Carousell, always with a link back to the seller.\n\nSellers: tap Start, then /manage to see your listings, pause new ones, or take everything down. Buyers: browse at janksmarket.sg" });
  out.commands = await api("setMyCommands", { commands: SELLER, scope: { type: "default" } });
  if (ADMIN) out.adminCommands = await api("setMyCommands", { commands: ADMINCMDS, scope: { type: "chat", chat_id: Number(ADMIN) } });
  try {
    const img = await fetch(`${SITE}/bot-logo.jpg`);
    if (!img.ok) throw new Error(`logo ${img.status}`);
    const fd = new FormData();
    fd.append("photo", JSON.stringify({ type: "static", photo: "attach://logo" }));
    fd.append("logo", new Blob([await img.arrayBuffer()], { type: "image/jpeg" }), "logo.jpg");
    const r = await fetch(`https://api.telegram.org/bot${BOT}/setMyProfilePhoto`, { method: "POST", body: fd });
    const j = await r.json().catch(() => ({})); out.photo = { ok: !!j.ok, desc: j.description };
  } catch (e) { out.photo = { ok: false, desc: String((e as Error).message) }; }
  return new Response(JSON.stringify(out), { headers: { "content-type": "application/json" } });
});
