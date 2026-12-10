// Pulls the latest posts from public Telegram channels listed in public.import_sources (kind = 'telegram')
// via Telegram's public web preview (https://t.me/s/<channel> - no account or API keys needed for public channels).
// Posts with a photo and a price ("$6", "S$6") go into public.import_inbox for an admin to tag and publish.
// Photos are copied into our storage (photos/imports/...) because Telegram's image links expire.
// Each new post's photo is read by Claude Haiku (if ANTHROPIC_API_KEY is set): card name, printed number, set, language,
// then checked against pokemontcg.io so the admin only has to confirm. ?reread=1 re-reads inbox items with no AI result yet.
// ?check=1 only re-checks imported posts for claims / SOLD edits (pg_cron runs it every 20 min).
// Only admins can run it (checked with the caller's own login), or a short-lived run token (x-run-token) for scheduled runs.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const URL_ = Deno.env.get("SUPABASE_URL")!;
const admin = createClient(URL_, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info", "Access-Control-Allow-Methods": "POST, GET, OPTIONS" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });
const unesc = (s: string) => s.replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, "").replace(/&#036;/g, "$").replace(/&#33;/g, "!").replace(/&amp;/g, "&").replace(/&quot;/g, '"')
  .replace(/&#0?39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&nbsp;/g, " ").replace(/[ \t]+/g, " ").trim();

function parse(html: string, handle: string) {
  const out: { id: string; url: string; text: string; images: string[]; date: string }[] = [];
  for (const seg of html.split("tgme_widget_message_wrap js-widget_message_wrap").slice(1)) {
    const post = seg.match(/data-post="([^"]+\/(\d+))"/); if (!post) continue;
    const t = seg.match(/class="tgme_widget_message_text[^"]*"[^>]*>([\s\S]*?)<\/div>/);
    const images = [...seg.matchAll(/tgme_widget_message_photo_wrap[^>]*background-image:url\('([^']+)'\)/g)].map(m => m[1]);
    const d = seg.match(/datetime="([^"]+)"/);
    out.push({ id: post[2], url: `https://t.me/${handle}/${post[2]}`, text: t ? unesc(t[1]) : "", images, date: d ? d[1] : "" });
  }
  return out;
}
const priceOf = (t: string) => { const m = t.match(/(?:S\$|\$)\s*(\d+(?:\.\d{1,2})?)/i); return m ? +m[1] : null; };
const KEY = (Deno.env.get("ANTHROPIC_API_KEY") || "").trim().replace(/^["'`]+|["'`]+$/g, "").replace(/^ANTHROPIC_API_KEY\s*=\s*/, "").trim();
const PROMPT = `You are reading a photo from a Pokemon TCG sales post. Identify the single card shown (ignore sleeves, hands, toploaders, price stickers).
Reply with ONLY a JSON object, no prose:
{"is_card": true|false, "card_name": "exact English card name as printed, e.g. Flying Pikachu VMAX (if the card is Japanese/Chinese, give the English name)",
 "number": "collector number exactly as printed at the bottom, e.g. 007/025 or TG05/TG30 or SWSH020, or empty",
 "set_hint": "set name or set code if you can tell (e.g. Celebrations, CEL, sv8, SV2a), or empty",
 "lang": "EN|JP|CN|KR|OTHER", "variant": "Normal|Holo|Reverse Holo|other or empty",
 "graded": "e.g. PSA 10, or empty", "confidence": 0.0-1.0 for how sure you are of name AND number}`;
const b64 = (buf: ArrayBuffer) => { let s = ""; const u = new Uint8Array(buf); for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000)); return btoa(s); };
async function readCard(bytes: ArrayBuffer, mime: string, caption: string) {
  if (!KEY) return null;
  const r = await fetch("https://api.anthropic.com/v1/messages", { method: "POST", headers: { "x-api-key": KEY, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({ model: "claude-haiku-5-5", max_tokens: 300, messages: [{ role: "user", content: [
      { type: "image", source: { type: "base64", media_type: /png|webp/.test(mime) ? mime : "image/jpeg", data: b64(bytes) } },
      { type: "text", text: `${PROMPT}\nPost caption (may help): ${caption.slice(0, 300)}` }] }] }) });
  const j = await r.json(); if (!r.ok) return { error: j?.error?.message || `AI ${r.status}` };
  const txt = (j.content || []).map((c: { text?: string }) => c.text || "").join(""), m = txt.match(/\{[\s\S]*\}/);
  let out: Record<string, unknown> = {}; try { out = m ? JSON.parse(m[0]) : {}; } catch { return { error: "AI reply wasn't JSON" }; }
  out.tokens = (j.usage?.input_tokens || 0) + (j.usage?.output_tokens || 0);
  await matchCard(out);
  return out;
}
// confirm an AI reading against the card databases (English cards): name + number -> exact set.
// pokemontcg.io first; TCGdex when it's down or has nothing.
async function matchCard(out: Record<string, unknown>) {
  delete out.match; delete out.candidates;
  const name = String(out.card_name || "").replace(/["*\\]/g, "").trim(), raw = String(out.number || "").split("/")[0].trim(), num = raw.replace(/^0+(?=\d)/, "");
  if (!name || !num || (out.lang || "EN") !== "EN") return out;
  const hint = String(out.set_hint || "").toLowerCase(), hit = (xs: string[]) => !!hint && xs.some(x => x && x.toLowerCase() === hint);
  try {
    const q = encodeURIComponent(`name:"${name}" number:${num}`);
    const r = await fetch(`https://api.pokemontcg.io/v2/cards?q=${q}&pageSize=10&select=id,name,number,set,images,supertype,regulationMark`, { signal: AbortSignal.timeout(8000) });
    if (r.ok) {
      const hits = (await r.json())?.data || [];
      const best = hits.find((c: { set: { name: string; ptcgoCode?: string; id: string } }) => hit([c.set.name, c.set.ptcgoCode || "", c.set.id])) || (hits.length === 1 ? hits[0] : null);
      if (best) { out.match = { id: best.id, name: best.name, number: best.number, set_name: best.set.name, set_code: best.set.ptcgoCode || "", image: best.images?.small || "", supertype: best.supertype, regulationMark: best.regulationMark || null }; return out; }
      if (hits.length) { out.candidates = hits.slice(0, 5).map((c: { id: string; set: { name: string; ptcgoCode?: string } }) => ({ id: c.id, set_name: c.set.name, set_code: c.set.ptcgoCode || "" })); return out; }
    }
  } catch { /* down - try TCGdex */ }
  try {
    const ids = new Set<string>();
    for (const n of new Set([num, raw])) {
      const r = await fetch(`https://api.tcgdex.net/v2/en/cards?name=eq:${encodeURIComponent(name)}&localId=${encodeURIComponent(n)}`, { signal: AbortSignal.timeout(8000) });   // localId "eq:" misses plain numbers, so filter here
      if (r.ok) for (const c of await r.json()) if (String(c.localId).replace(/^0+(?=\d)/, "").toLowerCase() === num.toLowerCase()) ids.add(c.id);
    }
    const full = await Promise.all([...ids].slice(0, 6).map(async id => (await fetch(`https://api.tcgdex.net/v2/en/cards/${encodeURIComponent(id)}`, { signal: AbortSignal.timeout(8000) })).json()));
    const best = full.find(c => hit([c.set?.name, c.set?.id])) || (full.length === 1 ? full[0] : null);
    const SUP: Record<string, string> = { Pokemon: "Pokémon", Trainer: "Trainer", Energy: "Energy" };
    if (best) out.match = { id: best.id, name: best.name, number: String(best.localId).replace(/^0+(?=\d)/, ""), set_name: best.set?.name || "", set_code: "", image: best.image ? `${best.image}/low.webp` : "", supertype: SUP[best.category] || best.category || null, regulationMark: best.regulationMark || null, via: "tcgdex" };
    else if (full.length) out.candidates = full.map(c => ({ id: c.id, set_name: c.set?.name || "", set_code: "" }));
  } catch { /* keep the AI reading */ }
  return out;
}
// ---- claim checker: is a Telegram post still for sale? ----
// SOLD / $OLD / claimed in the post (sellers edit it), a deleted post, or a "claim" comment the seller answered ("yours", "confirmed"...).
const SOLD_RE = /(\$old|\bs[o0]ld(?:\s*out)?\b|\bclaimed\b|\bno longer available\b|\bunavailable\b|\bout of stock\b|\boos\b)/i;
const CLAIM_RE = /\b(claim(?:ed|ing)?|dibs|mine|i(?:'| wi)?ll take(?: it)?|take it)\b/i;
const OK_RE = /\b(yours|confirm(?:ed)?|noted|sold|ok(?:ay|ies)?|done|deal|got it|pm(?:ed)?|dm(?:ed)?|ty|thanks?|will pm|check pm)\b/i;
const pid = (u: string) => { const m = u.match(/t\.me\/([A-Za-z0-9_]+)\/(\d+)/); return m ? { h: m[1], id: m[2] } : null; };
async function tgPage(url: string) { const r = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0 (JankMarketSG claim check)" }, signal: AbortSignal.timeout(12000) }); if (!r.ok) throw new Error(`telegram ${r.status}`); return r.text(); }
type Claim = { state: "available" | "pending" | "sold" | "gone"; note: string };
async function postState(url: string): Promise<Claim | null> {
  const p = pid(url); if (!p) return null;
  const post = await tgPage(`https://t.me/${p.h}/${p.id}?embed=1`);
  if (/tgme_widget_message_error/.test(post) && /not found/i.test(post)) return { state: "gone", note: "Post was deleted from the channel" };
  const tm = post.match(/class="tgme_widget_message_text js-message_text"[^>]*>([\s\S]*?)<\/div>/), text = tm ? unesc(tm[1]) : "";
  if (SOLD_RE.test(text)) return { state: "sold", note: `Post now says: "${text.replace(/\s+/g, " ").slice(0, 80)}"` };
  if (tm && /<(s|del|strike)>[\s\S]*?(\$|&#036;)/i.test(tm[1])) return { state: "sold", note: "Price was struck out in the post" };
  // comments (the channel's linked discussion)
  let disc = ""; try { disc = await tgPage(`https://t.me/${p.h}/${p.id}?embed=1&discussion=1&comments_limit=50`); } catch { return { state: "available", note: "" }; }
  const cs = disc.split("tgme_widget_message_wrap js-widget_message_wrap").slice(1).map(seg => {
    const id = (seg.match(/data-post-id="(\d+)"/) || [])[1] || "";
    const who = unesc((seg.match(/tgme_widget_message_author_name"[^>]*>(?:<span[^>]*>)?([^<]+)/) || [])[1] || "");
    const to = (seg.match(/js-reply_to"\s+data-reply-to="(\d+)"/) || [])[1] || "";
    const t = seg.match(/class="tgme_widget_message_text js-message_text"[^>]*>([\s\S]*?)<\/div>/);
    return { id, who, to, text: t ? unesc(t[1]) : "" };
  }).filter(c => c.id);
  const ask = (t: string) => /\?\s*$/.test(t);
  const claims = cs.filter(c => CLAIM_RE.test(c.text) && !ask(c.text) && c.text.length < 60);
  for (const cl of claims) {
    const ok = cs.find(c => c.to === cl.id && c.who !== cl.who && OK_RE.test(c.text) && !ask(c.text));
    if (ok) return { state: "sold", note: `${cl.who || "Someone"} claimed it and ${ok.who || "the seller"} replied "${ok.text.slice(0, 30)}"` };
  }
  const said = cs.find(c => SOLD_RE.test(c.text) && !ask(c.text) && !claims.some(cl => cl.who === c.who));
  if (said) return { state: "sold", note: `${said.who || "Seller"} commented "${said.text.slice(0, 40)}"` };
  if (claims.length) return { state: "pending", note: `${claims[0].who || "Someone"} commented "${claims[0].text.slice(0, 30)}" - no reply from the seller yet` };
  return { state: "available", note: "" };
}
async function checkClaims() {
  const out = { checked: 0, sold: 0, pending: 0 };
  const [{ data: inbox }, { data: live }] = await Promise.all([
    admin.from("import_inbox").select("id, source_url, claim_state").eq("status", "new").eq("source", "telegram").limit(120),
    admin.from("listings").select("id, source_url, claim_state").eq("status", "active").eq("source", "telegram").limit(300)]);
  const jobs: { kind: "inbox" | "listing"; id: number; url: string; was: string | null }[] = [
    ...(inbox ?? []).map(x => ({ kind: "inbox" as const, id: x.id, url: x.source_url, was: x.claim_state })),
    ...(live ?? []).map(x => ({ kind: "listing" as const, id: x.id, url: x.source_url, was: x.claim_state }))];
  for (let i = 0; i < jobs.length; i += 6) await Promise.all(jobs.slice(i, i + 6).map(async j => {
    let st: Claim | null = null; try { st = await postState(j.url); } catch { return; }   // Telegram hiccup: try again next run
    if (!st) return; out.checked++;
    const done = st.state === "sold" || st.state === "gone", now = new Date().toISOString();
    if (done) out.sold++; else if (st.state === "pending") out.pending++;
    const claim_state = st.state === "available" ? null : st.state;
    if (j.kind === "inbox") await admin.from("import_inbox").update({ claim_state, claim_note: st.note || null, checked_at: now, ...(done ? { status: "sold" } : {}) }).eq("id", j.id);
    else await admin.from("listings").update({ claim_state, source_checked_at: now, ...(done ? { status: "sold" } : {}) }).eq("id", j.id);
  }));
  return out;
}
const qtyOf = (t: string) => { const m = t.match(/(\d+)\s*(?:pcs|pieces|copies|x\b|available|left)/i); return m ? Math.min(+m[1], 99) : null; };

Deno.serve(async req => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  // admins only (or a valid run token)
  const tok = req.headers.get("x-run-token");
  let ok = false;
  if (tok) { const { data } = await admin.rpc("check_run_token", { t: tok }); ok = data === true; }
  if (!ok) {
    const auth = req.headers.get("Authorization") || "";
    const userClient = createClient(URL_, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: auth } }, auth: { persistSession: false } });
    const { data: isAdmin } = await userClient.rpc("is_admin"); ok = isAdmin === true;
  }
  if (!ok) return json({ error: "admins only" }, 403);
  const reread = new URL(req.url).searchParams.get("reread");
  if (new URL(req.url).searchParams.get("check")) return json({ ok: true, claims: await checkClaims() });   // scheduled every 20 min
  // re-check AI readings that have no card match yet against the card databases (no AI cost)
  const rematch = async () => { const { data: todo } = await admin.from("import_inbox").select("id, ai").eq("status", "new").not("ai", "is", null).limit(60);
    const list = (todo ?? []).filter(x => !x.ai?.error && x.ai?.is_card !== false && !x.ai?.match); let n = 0;
    for (let i = 0; i < list.length; i += 6) await Promise.all(list.slice(i, i + 6).map(async it => { const ai = await matchCard({ ...it.ai }); if (ai.match) { n++; await admin.from("import_inbox").update({ ai }).eq("id", it.id); } }));
    return n; };
  if (reread) {   // read photos of inbox items that have no AI result yet
    const { data: todo } = await admin.from("import_inbox").select("id, text, images").eq("status", "new").or("ai.is.null,ai->>error.not.is.null").limit(25);
    let n = 0;
    await Promise.all((todo ?? []).map(async it => { const u = (it.images || [])[0]; if (!u) return;
      const img = await fetch(u); if (!img.ok) return; const ai = await readCard(await img.arrayBuffer(), img.headers.get("content-type") || "image/jpeg", it.text || "");
      if (ai) { await admin.from("import_inbox").update({ ai }).eq("id", it.id); n++; } }));
    const matched = await rematch();
    return json({ ok: true, reread: n, matched, ai: !!KEY, key_shape: KEY ? `${KEY.slice(0, 7)}… (${KEY.length} chars)` : "missing" });
  }

  const { data: sources } = await admin.from("import_sources").select("handle, label").eq("kind", "telegram").eq("active", true);
  const report: Record<string, { seen: number; added: number; skipped: number; note?: string }> = {};
  for (const s of sources ?? []) {
    const r = await fetch(`https://t.me/s/${encodeURIComponent(s.handle)}`, { headers: { "User-Agent": "Mozilla/5.0 (JankMarketSG importer)" } });
    if (!r.ok) { report[s.handle] = { seen: 0, added: 0, skipped: 0 }; continue; }
    const html = await r.text();
    if (!html.includes("tgme_widget_message_wrap")) {   // groups and preview-disabled channels only show a join page
      report[s.handle] = { seen: 0, added: 0, skipped: 0, note: /\d[\d ,]*members/.test(html) ? "group" : "no_preview" }; continue;
    }
    const posts = parse(html, s.handle), rep = report[s.handle] = { seen: posts.length, added: 0, skipped: 0 };
    const urls = posts.map(p => p.url);
    const { data: have } = await admin.from("import_inbox").select("source_url").in("source_url", urls);
    const known = new Set((have ?? []).map(x => x.source_url));
    const todo = posts.filter(p => { const ok = !known.has(p.url) && p.images.length && priceOf(p.text) !== null && !SOLD_RE.test(p.text); if (!ok) rep.skipped++; return ok; });   // only new, priced, unsold posts with a photo
    const one = async (p: typeof posts[number]) => {
      const price = priceOf(p.text);
      const stored: string[] = []; let first: { bytes: ArrayBuffer; mime: string } | null = null;
      for (const [i, src] of p.images.slice(0, 4).entries()) {
        try {
          const img = await fetch(src); if (!img.ok) continue;
          const bytes = await img.arrayBuffer(), mime = img.headers.get("content-type") || "image/jpeg"; if (!first) first = { bytes, mime };
          const path = `imports/telegram/${s.handle}/${p.id}-${i}.jpg`;
          const { error } = await admin.storage.from("photos").upload(path, bytes, { contentType: mime, upsert: true });
          if (!error) stored.push(admin.storage.from("photos").getPublicUrl(path).data.publicUrl);
        } catch { /* keep going */ }
      }
      let ai = null; try { if (first) ai = await readCard(first.bytes, first.mime, p.text); } catch (e) { ai = { error: String(e) }; }
      const { error } = await admin.from("import_inbox").insert({ source: "telegram", source_name: `@${s.handle}`, source_url: p.url, posted_at: p.date || null,
        text: p.text.slice(0, 1000), price, qty: qtyOf(p.text), images: stored, ai });
      if (!error) rep.added++;
    };
    for (let i = 0; i < todo.length; i += 5) await Promise.all(todo.slice(i, i + 5).map(one));   // 5 at a time
  }
  const claims = await checkClaims();   // new and old posts: anything claimed or sold since?
  return json({ ok: true, report, claims, ai: !!KEY });
});
