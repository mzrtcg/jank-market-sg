// "Remove my Carousell listing": public request form -> the agent hides every listing we show for that Carousell seller,
// blocks them from being listed again (carousell_optout), and pings the admin on Telegram (agent_log -> tgbot) so a wrong or abusive request can be undone.
// Accepts a listing link (carousell.sg/p/...), a profile link (carousell.sg/u/name) or just the username. Can't prove ownership - the admin ping is the safety net.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const URL_ = Deno.env.get("SUPABASE_URL")!;
const admin = createClient(URL_, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });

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
  const { data: hid } = await admin.from("listings").update({ status: "hidden" }).eq("source", "carousell").ilike("source_name", `@${user}`).in("status", ["active", "sold"]).select("id");
  await admin.from("carousell_optout").upsert({ username: user, listing_url: url || null, note: raw.slice(0, 200) });
  await admin.from("optout_requests").insert({ link: raw, result: `hid ${hid?.length || 0} for @${user}` });
  await admin.from("agent_log").insert({ actor: "agent", kind: "optout", action: "optout_request",
    summary: `Removal request for Carousell seller @${user}: hid ${hid?.length || 0} listing${hid?.length === 1 ? "" : "s"}, won't list them again. (Undo: delete their row in carousell_optout and unhide.)`, detail: { link: raw, listing_ids: (hid || []).map(x => x.id) } });
  return json({ ok: true, seller: user, hidden: hid?.length || 0 });
});
