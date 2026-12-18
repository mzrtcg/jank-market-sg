// Sourcing agent: bulk-lot leads. The Telegram reader forwards "WTS ... bulk/jank/lot" photo posts here (keyword match, no AI).
// For each new one, Haiku looks at the photo + caption once and fills in: is it really a bulk lot, the asking price, a rough card count,
// language and contents. Stored in `lots`, then handed to the Valuation agent over the bus. At most 10 lots a day (about US$0.002 each).
//   {check:[{c,m}]}                      -> which of these posts are new
//   {post:{chat_id,chat_title,topic,msg_id,username,caption,image}} -> record one
// Auth: x-run-token or x-hook-secret. Switched off from the control room (agent "sourcing").
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
const MODEL = Deno.env.get("LOT_MODEL") ?? "claude-haiku-5-5", DAILY_CAP = 10;
async function authed(req: Request) {
  const tok = req.headers.get("x-run-token"), sec = req.headers.get("x-hook-secret");
  if (tok) { const { data } = await admin.rpc("check_run_token", { t: tok }); if (data === true) return true; }
  if (sec) { const { data } = await admin.rpc("agent_hook_ok", { s: sec }); if (data === true) return true; }
  return false;
}
const clean = (s: unknown, n: number) => String(s ?? "").replace(/[\u0000-\u001f]+/g, " ").trim().slice(0, n);
const TOOL = {
  name: "lot", description: "Report what this Telegram sale post is.",
  input_schema: { type: "object", properties: {
    kind: { type: "string", enum: ["bulk_lot", "singles", "sealed", "slabs", "wanted", "other"], description: "bulk_lot = many low-value cards sold together (janks, commons, bulk). Singles/sealed/graded slabs/wanted posts are not bulk lots." },
    price: { type: "number", description: "Total asking price in SGD for the whole lot. 0 if not stated or there are several prices." },
    est_low: { type: "integer", description: "Low estimate of how many cards are in the lot, from the photo (trays, rows, stack heights) or the text. 0 if you cannot tell." },
    est_high: { type: "integer", description: "High estimate. 0 if you cannot tell." },
    confidence: { type: "string", enum: ["low", "medium", "high"], description: "high only if the seller states the count or weight. Photos of trays are usually low." },
    lang: { type: "string", enum: ["JP", "EN", "mixed", "unknown"] },
    contents: { type: "string", description: "Under 25 words: what is in it (language, eras or sets, any visible hits)." } },
    required: ["kind", "price", "est_low", "est_high", "confidence", "lang", "contents"] } };
const SYSTEM = "You help a Singapore Pokemon card bulk buyer. You get a seller's Telegram post (caption and maybe a photo). Decide if it is a bulk lot sale and fill in the fields. Be conservative with card counts. Never guess a price that is not written.";

Deno.serve(async (req) => {
  if (!(await authed(req))) return json({ error: "no" }, 401);
  const b = await req.json().catch(() => ({}));
  if (Array.isArray(b.check)) {
    const fresh: { c: number; m: number }[] = [];
    for (const x of b.check.slice(0, 50)) { const { data } = await admin.from("lots").select("id").eq("chat_id", +x.c).eq("msg_id", +x.m).maybeSingle(); if (!data) fresh.push({ c: +x.c, m: +x.m }); }
    return json({ fresh });
  }
  const ag = (await admin.from("agents").select("enabled").eq("key", "sourcing").maybeSingle()).data;
  if (ag && ag.enabled === false) return json({ paused: true });
  const p = b.post || {}, chat = +p.chat_id, mid = +p.msg_id;
  if (!chat || !mid) return json({ error: "need chat_id and msg_id" }, 400);
  if ((await admin.from("lots").select("id").eq("chat_id", chat).eq("msg_id", mid).maybeSingle()).data) return json({ dup: true });
  const day = new Date(Date.now() + 8 * 36e5).toISOString().slice(0, 10), capKey = `lot_day_${day}`;
  const used = +((await admin.from("import_settings").select("value").eq("key", capKey).maybeSingle()).data?.value || 0);
  if (used >= DAILY_CAP) return json({ skipped: "daily cap" });
  const KEY = Deno.env.get("ANTHROPIC_API_KEY"); if (!KEY) return json({ error: "no key" }, 500);
  const caption = clean(p.caption, 1500), content: any[] = [];
  if (typeof p.image === "string" && p.image.length > 100 && p.image.length < 2_500_000) content.push({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: p.image } });
  content.push({ type: "text", text: `<post>\n${caption}\n</post>` });
  let out: any;
  try {
    const r = await fetch("https://api.anthropic.com/v1/messages", { method: "POST", headers: { "x-api-key": KEY, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({ model: MODEL, max_tokens: 600, system: SYSTEM, tools: [TOOL], tool_choice: { type: "tool", name: "lot" }, messages: [{ role: "user", content }] }), signal: AbortSignal.timeout(60000) });
    if (!r.ok) throw new Error(`model ${r.status}`);
    out = (await r.json()).content?.find((c: any) => c.type === "tool_use")?.input;
    if (!out?.kind) throw new Error("no answer");
  } catch (e) { return json({ error: String((e as Error).message) }, 502 ); }
  await admin.from("import_settings").upsert({ key: capKey, value: String(used + 1) });
  const topic = +p.topic || 0, id = String(Math.abs(chat)).replace(/^100/, "");
  const row = { chat_id: chat, msg_id: mid, topic: topic || null, chat_title: clean(p.chat_title, 80), seller: clean(p.username, 40) || null,
    link: `https://t.me/c/${id}/${topic > 1 ? topic + "/" : ""}${mid}`, post_text: caption, price: out.price > 0 ? Math.round(out.price * 100) / 100 : null,
    est_low: out.est_low > 0 ? Math.round(out.est_low) : null, est_high: out.est_high > 0 ? Math.max(Math.round(out.est_high), Math.round(out.est_low)) : null,
    confidence: out.confidence, lang: out.lang, contents: clean(out.contents, 200), status: out.kind === "bulk_lot" ? "new" : "skipped" };
  const { data: lot, error } = await admin.from("lots").insert(row).select("id").single();
  if (error) return json({ error: error.message }, 500);
  if (row.status === "skipped") return json({ skipped: out.kind });
  await admin.from("agent_bus").insert({ from_agent: "sourcing", to_agent: "valuation", topic: "lot", payload: { lot: lot.id, title: row.contents } });
  await admin.from("agents").update({ last_run: new Date().toISOString(), last_summary: `Logged a bulk lot lead${row.seller ? " from @" + row.seller : ""}`, status: "idle", updated_at: new Date().toISOString() }).eq("key", "sourcing");
  const hdr: Record<string, string> = { "Content-Type": "application/json" }, sec = req.headers.get("x-hook-secret"), tok = req.headers.get("x-run-token");
  if (sec) hdr["x-hook-secret"] = sec; if (tok) hdr["x-run-token"] = tok;
  EdgeRuntime.waitUntil(fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/agenthub`, { method: "POST", headers: hdr, body: "{}", signal: AbortSignal.timeout(60000) }).catch(() => {}));
  return json({ ok: true, lot: lot.id });
});
