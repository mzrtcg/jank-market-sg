// Overseas completed-sale prices (ungraded) from PokeInvest for one card, cached 7 days in overseas_prices. Free key = 1,000 calls a month, so only cards
// people actually open are fetched. Public: {ext: "me06-136"} -> {ok, data}. Run token: {ext, raw:true} returns PokeInvest's raw answer (for checking its shape).
// Secret: POKEINVEST_API_KEY. Attribution ("Prices by PokeInvest", linking https://www.pokeinvest.io) is shown on the page.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const KEY = Deno.env.get("POKEINVEST_API_KEY") || "";
const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-run-token", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });
const WEEK = 7 * 864e5;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });
  try {
    const b = await req.json().catch(() => ({}));
    const ext = String(b.ext || "").slice(0, 60);
    if (!/^[A-Za-z0-9_\/.-]+$/.test(ext)) return json({ ok: false, error: "bad card" }, 400);
    let raw = false;
    if (b.raw) {
      const { data: ok } = await db.rpc("check_run_token", { t: req.headers.get("x-run-token") || "" });
      if (ok !== true) return json({ error: "forbidden" }, 403);
      raw = true;
    }
    if (!KEY) return json({ ok: false, error: "not configured" });
    if (!raw) {
      const { data: c } = await db.from("overseas_prices").select("data,fetched_at").eq("ext_card_id", ext).maybeSingle();
      if (c && Date.now() - +new Date(c.fetched_at) < WEEK) return json({ ok: true, data: c.data, cached: true });
    }
    const { data: t } = await db.from("tcg_prices").select("url").eq("ext_card_id", ext).maybeSingle();
    const pid = String(t?.url || "").match(/product\/(\d+)/)?.[1];
    if (!pid) return json({ ok: true, data: null });
    const r = await fetch(`https://www.pokeinvest.io/api/prices/${pid}`, { headers: { "X-API-Key": KEY }, signal: AbortSignal.timeout(15000) });
    const j = await r.json().catch(() => null);
    if (raw) return json({ status: r.status, pid, body: j });
    if (!r.ok || !j) return json({ ok: false, error: `source ${r.status}` });
    await db.from("overseas_prices").upsert({ ext_card_id: ext, data: j, fetched_at: new Date().toISOString() });
    return json({ ok: true, data: j });
  } catch (e) { return json({ ok: false, error: String((e as Error).message || e) }, 500); }
});
