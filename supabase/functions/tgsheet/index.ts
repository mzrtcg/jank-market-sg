// Telegram groups: a seller posts a link to their Google Sheets price list ("janks and playables sheet").
// The reader (tools/tg_reader.py) sends every sheet link it sees in the last day; each sheet is announced to the admin once on the Telegram bot,
// so the admin can check it and give the go-ahead to import it (the sheet importer is run on request, never automatically).
// Auth: x-run-token or x-hook-secret. Body: {sheets:[{id,url,user,chat_title,msg_id,text}]}. Already-imported sheets and ones announced before are skipped.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });

// Owner feed (light split, Dec 2026): detail goes to bot_log, which the owner reads with /log in the bot or on the
// control page. Only "urgent" items also ping the owner's Telegram; everything else is summed up in the daily note.
async function ownerLog(level: "info" | "needs" | "urgent", title: string, body: string) {
  await admin.from("bot_log").insert({ biz: "market", agent: "tg_import", level, title: title.slice(0, 140), body: body.slice(0, 4000) }).then(() => {}, () => {});
  if (level !== "urgent") return true;
  const t = Deno.env.get("TG_BOT_TOKEN"), chat = Deno.env.get("TG_ADMIN_CHAT"); if (!t || !chat) return false;
  const r = await fetch(`https://api.telegram.org/bot${t}/sendMessage`, { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ chat_id: chat, text: title.slice(0, 500), disable_web_page_preview: true }), signal: AbortSignal.timeout(8000) }).catch(() => null);
  return !!r?.ok;
}

const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
const IMPORTED = ["18KgXXwbippPR0gjzVF7V5d1lMfTFuq5ZHsABIMDRefQ"];   // sheets already imported (@Josefuteo)
const clean = (s: unknown, n: number) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, n);

async function authed(req: Request) {
  const tok = req.headers.get("x-run-token"), sec = req.headers.get("x-hook-secret");
  if (tok) { const { data } = await admin.rpc("check_run_token", { t: tok }); if (data === true) return true; }
  if (sec) { const { data } = await admin.rpc("agent_hook_ok", { s: sec }); if (data === true) return true; }
  return false;
}
async function ping(text: string) { await ownerLog("needs", "A seller posted a price-list sheet", text); }

Deno.serve(async (req) => {
  if (!(await authed(req))) return json({ error: "no" }, 401);
  const b = await req.json().catch(() => ({}));
  const out = { new: 0, skipped: 0 };
  let autoStarted = 0;
  const queue: string[] = [];   // handled one after another, so two reposts of the same list can't both insert
  for (const x of (Array.isArray(b.sheets) ? b.sheets : []).slice(0, 20)) {
    if (x.kind === "text") {   // a long text price list posted in a buy/sell topic: announce once, list only on the admin's go-ahead (tglist)
      const tid = String(x.id || "").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 60), key = `text_seen_${tid}`;
      const { data: seen } = await admin.from("import_settings").select("key").eq("key", key).maybeSingle();
      if (tid && /^[A-Za-z0-9_]{4,32}$/.test(String(x.user || ""))) {   // keep the full text so it can be listed later without anyone pasting it
        const tk = `textlist_${tid}`, { data: have } = await admin.from("import_settings").select("key").eq("key", tk).maybeSingle();
        if (!have) {
          const imgs: string[] = [];   // the post's photos (sent by the reader), so the auto-lister can read set and number for name-only cards
          for (const [i, d] of (Array.isArray(x.images) ? x.images : []).slice(0, 4).entries()) {
            if (typeof d !== "string" || d.length < 1000 || d.length > 3_000_000) continue;
            try {
              const bytes = Uint8Array.from(atob(d), c => c.charCodeAt(0)), path = `imports/textlists/${tid}-${i}.jpg`;
              const { error } = await admin.storage.from("photos").upload(path, bytes, { contentType: "image/jpeg", upsert: true });
              if (!error) imgs.push(admin.storage.from("photos").getPublicUrl(path).data.publicUrl);
            } catch { /* keep going */ }
          }
          await admin.from("import_settings").upsert({ key: tk, value: JSON.stringify({ user: x.user, chat: clean(x.chat_title, 60), msg_id: x.msg_id, text: String(x.text ?? "").slice(0, 40000), imgs }) });
        }
      }
      if (!tid || !/^[A-Za-z0-9_]{4,32}$/.test(String(x.user || ""))) { out.skipped++; continue; }
      // auto-list it (tgauto: Haiku reads the text, code enforces the rules, reports to the admin). At most 3 per run; later runs pick up the rest.
      const { data: done } = await admin.from("import_settings").select("key").eq("key", `text_auto_${tid}`).maybeSingle();
      const { data: er } = await admin.from("import_settings").select("value").eq("key", `text_autoerr_${tid}`).maybeSingle();
      if (!done && +(er?.value || 0) < 2 && autoStarted < 3) {
        autoStarted++; queue.push(tid);
      }
      if (seen) { out.skipped++; continue; }
      await admin.from("import_settings").upsert({ key, value: "seen" });
      out.new++; continue;
    }
    const id = String(x.id || "").replace(/[^A-Za-z0-9_-]/g, "");
    if (id.length < 20 || IMPORTED.includes(id)) { out.skipped++; continue; }
    const key = `sheet_seen_${id}`;
    const { data: had } = await admin.from("import_settings").select("key").eq("key", key).maybeSingle();
    if (had) { out.skipped++; continue; }
    await admin.from("import_settings").upsert({ key, value: `https://docs.google.com/spreadsheets/d/${id}` });
    const who = /^[A-Za-z0-9_]{4,32}$/.test(String(x.user || "")) ? `@${x.user}` : "someone";
    await ping(`📄 Price-list sheet spotted\n${who} posted a Google Sheet in "${clean(x.chat_title, 60)}":\nhttps://docs.google.com/spreadsheets/d/${id}\n\n"${clean(x.text, 280)}"\n\nTake a look; if it's one you want, tell Claude to import it.`);
    await admin.from("agent_log").insert({ actor: "importer", kind: "import", action: "sheet_spotted", summary: `Sheet link from ${who} in "${clean(x.chat_title, 60)}": waiting for your go-ahead to import.` });
    out.new++;
  }
  const work = (async () => { for (const tid of queue) await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/tgauto`, { method: "POST", headers: { "content-type": "application/json", "x-run-token": req.headers.get("x-run-token") ?? "", "x-hook-secret": req.headers.get("x-hook-secret") ?? "" }, body: JSON.stringify({ tid }) }).then(r => r.text()).catch(() => {}); })();
  // @ts-ignore EdgeRuntime is provided by the Supabase runtime
  if (typeof EdgeRuntime !== "undefined") EdgeRuntime.waitUntil(work); else await work;
  return json(out);
});
