// Procurement (supplies mode): turns the latest supply_prices rows (written by the twice-weekly supplies scan) into one short message for the Janks Control group:
// the cheapest per-unit price for each watched item, with the next best and a link. Draft only: it never buys anything.
// Auth: x-hook-secret (agent_hook_ok). Secrets: TG_BOT_TOKEN, TG_ADMIN_CHAT.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const BOT = Deno.env.get("TG_BOT_TOKEN") || "", ADMIN = String(Deno.env.get("TG_ADMIN_CHAT") || "");
const money = (v: number) => v >= 1 ? `S$${v.toFixed(2)}` : `${(v * 100).toFixed(1)}c`;

Deno.serve(async (req) => {
  const { data: ok } = await db.rpc("agent_hook_ok", { s: req.headers.get("x-hook-secret") ?? "" });
  if (ok !== true) return new Response("forbidden", { status: 403 });
  const since = new Date(Date.now() - 10 * 864e5).toISOString();
  const [{ data: items }, { data: rows }] = await Promise.all([
    db.from("supply_watch").select("key,label,per").eq("active", true).order("sort"),
    db.from("supply_prices").select("item,source,title,url,seller,price,qty,unit_price,at").gte("at", since).gt("qty", 0).order("unit_price")]);
  const lines: string[] = ["🛍 Supplies watch: cheapest per unit this week (draft only, you buy)", ""];
  let found = 0;
  for (const it of items || []) {
    const r = (rows || []).filter(x => x.item === it.key);
    if (!r.length) { lines.push(`• ${it.label}: nothing found this week`); continue; }
    found++;
    const b = r[0], alt = r.find(x => x.source !== b.source);
    const desc = (x: any) => `${money(+x.unit_price)} per ${it.per} (S$${(+x.price).toFixed(2)} for ${+x.qty}) on ${x.source}${x.seller ? " · " + x.seller : ""}`;
    lines.push(`• ${it.label}: ${desc(b)}${b.url ? "\n  " + b.url : ""}`, alt ? `  next: ${desc(alt)}` : "");
  }
  const text = lines.filter(l => l !== "").join("\n").slice(0, 3900);
  if (BOT && ADMIN && (new URL(req.url).searchParams.get("quiet") !== "1")) {
    await fetch(`https://api.telegram.org/bot${BOT}/sendMessage`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ chat_id: ADMIN, text, disable_web_page_preview: true }) });
  }
  await db.from("agent_log").insert({ actor: "procurement", kind: "supplies", action: "supplies_report", summary: `Supplies watch: priced ${found} of ${(items || []).length} items.` }).then(() => {}, () => {});
  return Response.json({ ok: true, found, text });
});
