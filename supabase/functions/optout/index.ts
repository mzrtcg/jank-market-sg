// "Remove my Carousell listing": public request form -> the agent hides every listing we show for that Carousell seller,
// blocks them from being listed again (carousell_optout), and pings the admin on Telegram (agent_log -> tgbot) so a wrong or abusive request can be undone.
// Accepts a listing link (carousell.sg/p/...), a profile link (carousell.sg/u/name) or just the username.
// Ownership is proved in two steps so a stranger can't take someone else's listings down: step 1 gives a short code for that seller; the seller pastes it
// into their Carousell bio or into one of their listings' descriptions (only they can edit those); step 2 (verify:true) fetches those pages, and only if the code is there are the listings hidden.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import { likeExact } from "../_shared/text.ts";

const URL_ = Deno.env.get("SUPABASE_URL")!;
const admin = createClient(URL_, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });

const UA = "Mozilla/5.0 (compatible; JankMarketSG; +https://janksmarket.sg)";
// a short code that only this server can work out for a given seller
async function codeFor(user: string) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode("optout:" + user)));
  return "JM-" + [...sig.slice(0, 3)].map(x => x.toString(16).padStart(2, "0")).join("").toUpperCase();
}
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  const b = await req.json().catch(() => ({})), raw = String(b.link || "").trim().slice(0, 300);
  if (!raw) return json({ error: "Paste your Carousell listing link or your username" }, 400);
  const { count } = await admin.from("optout_requests").select("id", { count: "exact", head: true }).gte("at", new Date(Date.now() - 36e5).toISOString());
  if ((count ?? 0) >= 40) return json({ error: "Lots of requests right now - please try again in an hour" }, 429);

  let user = "", url = "";
  const prof = raw.match(/carousell\.[a-z.]+\/u\/([A-Za-z0-9._-]{1,40})/i), lst = raw.match(/^https:\/\/(?:www\.)?carousell\.[a-z.]+\/p\/([A-Za-z0-9._~%-]+?)\/?(?:[?#].*)?$/i);
  if (prof) user = prof[1];
  else if (lst) {
    url = `https://www.carousell.sg/p/${lst[1]}`;
    const { data } = await admin.from("listings").select("source_name").eq("source", "carousell").eq("source_url", url).limit(1);
    user = String(data?.[0]?.source_name || "").replace(/^@/, "");
  } else if (/^@?[A-Za-z0-9._-]{1,40}$/.test(raw)) user = raw.replace(/^@/, "");
  user = user.toLowerCase();
  if (!user) {
    await admin.from("optout_requests").insert({ link: raw, result: "no match" });
    return json({ ok: false, error: "We couldn't find that listing on our site. Paste your Carousell username (or profile link) and we'll remove everything of yours." }, 404);
  }
  const code = await codeFor(user);
  if (!b.verify) {
    await admin.from("optout_requests").insert({ link: raw, result: `code asked for @${user}` });
    return json({ ok: true, step: "verify", seller: user, code, listings: await liveCount(user) });
  }
  // step 2: look for the code on the seller's profile or on listings of theirs that we show (the one they pasted counts too)
  const { data: mine } = await admin.from("listings").select("source_url").eq("source", "carousell").ilike("source_name", likeExact(`@${user}`)).not("source_url", "is", null).limit(4);
  const pages = [...new Set([`https://www.carousell.sg/u/${user}/`, url, ...(mine || []).map(x => x.source_url)].filter(Boolean))] as string[];
  let proven = false;
  for (const pg of pages) {
    try { const r = await fetch(pg, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(15000) }); if (r.ok && (await r.text()).toUpperCase().includes(code)) { proven = true; break; } } catch { /* next page */ }
  }
  if (!proven) {
    await admin.from("optout_requests").insert({ link: raw, result: `not verified for @${user}` });
    await admin.from("agent_log").insert({ actor: "agent", kind: "optout", action: "optout_request", summary: `Removal request for Carousell seller @${user} could not be verified yet (code ${code} not found on their profile or listings). Their listings are still up. To approve by hand: insert @${user} into carousell_optout and hide their listings.` });
    return json({ ok: false, step: "verify", seller: user, code, error: "We couldn't see the code yet. Add it to your Carousell bio or to the description of one of your listings, save, wait a minute and try again." }, 200);
  }
  const { data: hid } = await admin.from("listings").update({ status: "hidden" }).eq("source", "carousell").ilike("source_name", likeExact(`@${user}`)).in("status", ["active", "sold"]).select("id");
  await admin.from("carousell_optout").upsert({ username: user, listing_url: url || null, note: raw.slice(0, 200) });
  await admin.from("optout_requests").insert({ link: raw, result: `verified, hid ${hid?.length || 0} for @${user}` });
  await admin.from("agent_log").insert({ actor: "agent", kind: "optout", action: "optout_request",
    summary: `Verified removal request for Carousell seller @${user}: hid ${hid?.length || 0} listing${hid?.length === 1 ? "" : "s"}, won't list them again. (Undo: delete their row in carousell_optout and unhide.)`, detail: { link: raw, listing_ids: (hid || []).map(x => x.id) } });
  return json({ ok: true, step: "done", seller: user, hidden: hid?.length || 0 });
});
async function liveCount(user: string) { const { count } = await admin.from("listings").select("id", { count: "exact", head: true }).eq("source", "carousell").ilike("source_name", likeExact(`@${user}`)).eq("status", "active"); return count ?? 0; }
