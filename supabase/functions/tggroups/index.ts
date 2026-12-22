// Telegram groups found by the Facebook scan (table tg_group_finds) -> the Telegram reader.
//  {list:true}  -> { groups: [chat ids of groups already joined and approved], todo: [{url}] up to 2 public buy/sell or claims groups still to join }
//  {mark:{url, status, chat_id?, title?}} -> records the outcome.
//  {usernames:[{chat_id, username}]} -> public @usernames of the groups being read (table tg_chats), so the site can link to the original post.
// Only public groups (t.me/<username>) are ever offered; invite links and personal profiles are ignored.
// Auth: x-run-token (the reader's INGEST_TOKEN).
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
const PUBLIC = /^https:\/\/t\.me\/[A-Za-z][A-Za-z0-9_]{4,31}$/;

Deno.serve(async (req) => {
  const tok = req.headers.get("x-run-token");
  if (!tok) return json({ error: "no" }, 401);
  const { data: ok } = await admin.rpc("check_run_token", { t: tok });
  if (ok !== true) return json({ error: "no" }, 401);
  const b = await req.json().catch(() => ({}));
  if (Array.isArray(b.usernames)) {
    const rows = b.usernames.slice(0, 300).filter((x: any) => Number.isSafeInteger(x?.chat_id) && /^[A-Za-z][A-Za-z0-9_]{4,31}$/.test(String(x?.username || "")))
      .map((x: any) => ({ chat_id: x.chat_id, username: String(x.username), at: new Date().toISOString() }));
    if (rows.length) await admin.from("tg_chats").upsert(rows);
    return json({ saved: rows.length });
  }
  if (b.mark) {
    const m = b.mark, st = ["added", "rejected", "new"].includes(m.status) ? m.status : null;
    if (!st || typeof m.url !== "string") return json({ error: "bad" }, 400);
    await admin.from("tg_group_finds").update({ status: st, chat_id: typeof m.chat_id === "number" ? m.chat_id : null, title: m.title ? String(m.title).slice(0, 120) : undefined }).eq("url", m.url);
    return json({ ok: true });
  }
  const { data: have } = await admin.from("tg_group_finds").select("chat_id").eq("status", "added").not("chat_id", "is", null).limit(200);
  const { data: fresh } = await admin.from("tg_group_finds").select("url").eq("status", "new").in("kind", ["buy_sell", "claims"]).order("at").limit(20);
  const todo = (fresh || []).filter(x => PUBLIC.test(x.url)).slice(0, 2).map(x => ({ url: x.url }));
  return json({ groups: (have || []).map(x => x.chat_id), todo });
});
