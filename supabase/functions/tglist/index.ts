// Admin-approved listing of a seller's text price-list post from a Telegram group ("WTS ... $2 tier ... #208 [3x]").
// The admin pastes the post to Claude, Claude turns it into rows and calls this once. Listings go under the seller's small account
// (like tgphoto): source 'tgphoto', @handle shown, message-the-seller / /remove note, up until sold or removed (the database ignores `days`: listings_stay_on.sql). No photos: Japanese cards use the
// official card picture from the set code + number (limitlesstcg), others none. Safe to re-run: a card already listed by this seller (same name, number, variant, price) is skipped.
// Auth: x-hook-secret. Body: {user, set:{code,name}, lang, condition, days, hold, post, rows:[{n:name, no:number, p:price, q:qty, v:variant, r:rarity, note, c:condition, l:lang, s:set code, sn:set name}]}  (hold:true = no set/number known: listed as held for the admin to identify)
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
const clean = (s: unknown, n: number) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, n);

async function posterAccount(user: string): Promise<string> {
  const key = `tgposter_${user.toLowerCase()}`;
  const { data } = await admin.from("import_settings").select("value").eq("key", key).maybeSingle();
  if (data?.value) return String(data.value).replace(/"/g, "");
  const email = `tg-${user.toLowerCase()}@janksmarket.sg`;
  let id = (await admin.auth.admin.createUser({ email, email_confirm: true })).data?.user?.id;
  if (!id) { const { data: l } = await admin.auth.admin.listUsers({ perPage: 1000 }); id = l?.users?.find(u => u.email === email)?.id; }
  if (!id) throw new Error("Couldn't set up the poster account");
  const { error } = await admin.from("profiles").upsert({ id, display_name: user, telegram: user, is_system: true,
    bio: "Posts cards for sale in a Singapore Telegram group - we mirror them here. Add cards to your basket, copy the message and DM them on Telegram. Are you this seller? Message our bot /remove from your Telegram account to take everything down." });
  if (error) throw new Error(error.message);
  await admin.from("import_settings").upsert({ key, value: id });
  return id;
}

Deno.serve(async (req) => {
  const { data: ok } = await admin.rpc("agent_hook_ok", { s: req.headers.get("x-hook-secret") ?? "" });
  let allowed = ok === true;
  const tok = req.headers.get("x-run-token");
  if (!allowed && tok) allowed = (await admin.rpc("check_run_token", { t: tok })).data === true;   // tgauto forwards the reader's token
  if (!allowed) return json({ error: "no" }, 401);
  try {
    const b = await req.json();
    const user = String(b.user || "").replace(/^@/, "");
    if (!/^[A-Za-z0-9_]{4,32}$/.test(user)) return json({ error: "bad username" }, 400);
    const { data: oo } = await admin.from("tg_optout").select("username").ilike("username", user).maybeSingle();
    if (oo) return json({ error: "that seller asked to be removed" }, 400);
    const code = clean(b.set?.code, 12), setName = clean(b.set?.name, 80), lang = ["EN", "JP", "CN", "KR"].includes(b.lang) ? b.lang : "JP";
    const cond = ["NM", "LP", "MP", "HP", "DMG"].includes(b.condition) ? b.condition : "UNK";
    const seller = await posterAccount(user), exp = new Date(Date.now() + (+b.days || 14) * 864e5).toISOString();
    const { data: have } = await admin.from("listings").select("card_name,card_number,variant,price,notes").eq("seller_id", seller).eq("source", "tgphoto").eq("status", "active");
    const norm = (t: string) => t.toLowerCase().replace(/\b(hisuian|ex|gx)\b/g, "").replace(/[^a-z0-9]/g, "");   // "Terapagos ex" = "Terapagos", "Espeon-GX" = "Espeon GX"
    const same = (a: string, b: string) => a === b || (Math.min(a.length, b.length) >= 4 && (a.startsWith(b) || b.startsWith(a)));   // "Ralts" = "Ralts (1st Ed Holo)"
    const had = new Set<string>();   // within this call; cards already listed are checked against `have` (the note tells apart e.g. two different reverse-holo patterns of the same card)
    const rows: Record<string, unknown>[] = [], from = /^text_-100(\d+)_(\d+)$/.exec(String(b.post || ""));
    const postUrl = from ? `https://t.me/c/${from[1]}/${from[2]}` : null;   // the cards come down when this post is deleted (tgphoto); without it the database looks for it
    for (const x of (Array.isArray(b.rows) ? b.rows : []).slice(0, 400)) {
      const name = clean(x.n, 120), no = clean(x.no, 16), price = +x.p, variant = clean(x.v || "Normal", 30), qty = Math.max(1, Math.min(99, Math.round(+x.q || 1)));
      const note = clean(x.note, 60), key = `${name}|${no}|${variant}|${price}|${note}`, rcode = clean(x.s, 12) || code, rsn = clean(x.sn, 80) || (clean(x.s, 12) ? "" : setName), rc = ["NM", "LP", "MP", "HP", "DMG"].includes(x.c) ? x.c : cond, rl = ["EN", "JP", "CN", "KR"].includes(x.l) ? x.l : lang;
      if (!name || !(price > 0) || price > 2000 || had.has(key) || (have || []).some(l => +l.price === price && same(norm(l.card_name), norm(name))) || (have || []).some(l => l.card_name === name && l.card_number === (no || null) && l.variant === variant && +l.price === price && String(l.notes || "").includes(note))) continue;
      had.add(key);
      const n = no.split("/")[0].replace(/^0+(?=\d)/, "");
      rows.push({ seller_id: seller, card_name: name, set_name: rsn || null, set_code: /^[A-Za-z0-9.-]{1,12}$/.test(rcode) ? rcode : null, card_number: no || null, lang: rl, condition: rc, variant, price, qty,
        image_url: rl === "JP" && rcode && n ? `https://limitlesstcg.nyc3.cdn.digitaloceanspaces.com/tpc/${encodeURIComponent(rcode)}/${encodeURIComponent(rcode)}_${n}_R_JP_SM.png` : null,
        photos: [], notes: [clean(x.r, 10) ? `${clean(x.r, 10)} · ` : "", clean(x.note, 60) ? `${clean(x.note, 60)} · ` : "", "From a Telegram group post, price as written there · message @" + user + " to buy"].join("").slice(0, 300),
        source: "tgphoto", source_url: null, post_url: postUrl, source_name: `@${user}`, expires_at: exp, review_state: b.hold ? "held" : "ok", review_reason: b.hold ? "No set or card number - from the seller's text list" : null, mod_hold: !!b.hold });
    }
    let ids: number[] = [];
    for (let i = 0; i < rows.length; i += 100) {
      const { data, error } = await admin.from("listings").insert(rows.slice(i, i + 100)).select("id");
      if (error) throw new Error(error.message);
      ids = ids.concat((data || []).map(r => r.id));
    }
    // the admin approved this import, so the card-database check ("name not found", JP cards) doesn't send them to the To-check queue
    for (let i = 0; i < ids.length; i += 100) await admin.from("listings").update(b.hold ? { review_state: "held", review_reason: "No set or card number - from the seller's text list", mod_hold: true } : { review_state: "ok", review_reason: null }).in("id", ids.slice(i, i + 100));
    if (ids.length) await admin.from("agent_log").insert({ actor: "importer", kind: "import", action: "import_run", summary: `Listed ${ids.length} cards from @${user}'s Telegram group price-list post (admin approved). They stay up until sold or removed; @${user} can remove them with /remove on the bot.` });
    return json({ listed: ids.length, skipped: (b.rows?.length || 0) - ids.length });
  } catch (e) {
    return json({ error: String((e as Error).message || e) }, 500);
  }
});
