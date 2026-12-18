// Pulls the latest posts from public Telegram channels listed in public.import_sources (kind = 'telegram')
// via Telegram's public web preview (https://t.me/s/<channel> - no account or API keys needed for public channels).
// Posts with a photo and a price ("$6", "S$6") go into public.import_inbox for an admin to tag and publish.
// Photos are copied into our storage (photos/imports/...) because Telegram's image links expire.
// Each new post's photo is read by Claude Haiku (if ANTHROPIC_API_KEY is set): card name, printed number, set, language,
// then checked against pokemontcg.io so the admin only has to confirm. ?reread=1 re-reads inbox items with no AI result yet.
// The scheduled run (pg_cron, every 4 hours) does all of it: fetch, read, claim check, list the sure ones (>= 90% + matched), ping the admin on Telegram about the rest.
// ?publish=1 / ?unlist=1: admin actions from the Imports tab. ?check=1 only re-checks imported posts for claims / SOLD edits (on demand).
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
// The AI answers by filling in this form (tool use), so its reply is always valid data.
const TOOL = { name: "report_card", description: "Report which Pokemon TCG card the sales photo shows.", input_schema: { type: "object", properties: {
  is_card: { type: "boolean", description: "true if the photo shows one Pokemon TCG card (raw or graded) for sale; false for bundles, boxes, many cards, or no card" },
  card_name: { type: "string", description: "English card name, e.g. 'Ninetales ex', 'Flying Pikachu VMAX'. Japanese/Chinese cards: give the English name. If the caption names the card, use it to confirm." },
  number: { type: "string", description: "collector number exactly as printed at the bottom, e.g. '080/063', 'TG05/TG30', 'SWSH020'. Empty if unreadable." },
  set_code: { type: "string", description: "set code printed at the bottom-left next to the regulation mark, e.g. 'M2a', 'SV7a', 'SV2a', 'sv8', 'PAL', 'MEW'; Simplified Chinese cards print codes like 'CSV9.5C', 'CSV8C', 'CSV10.6C'. Empty if unreadable." },
  set_hint: { type: "string", description: "set name if you know it, e.g. 'Celebrations', 'Terastal Festival ex'" },
  lang: { type: "string", enum: ["EN", "JP", "CN", "KR", "OTHER"] },
  rarity: { type: "string", description: "rarity printed or recognisable, e.g. AR, SAR, SR, UR, IR, SIR, RR, Holo; empty if unsure" },
  variant: { type: "string", description: "Normal, Holo, Reverse Holo, or empty" },
  graded: { type: "string", description: "grade if slabbed, e.g. 'PSA 10'; empty otherwise" },
  condition: { type: "string", enum: ["NM", "LP", "MP", "HP", "DMG", ""], description: "card condition. Go by the seller's own words first: mint / pack fresh / straight to sleeve / NM = NM; LP / light play / lightly played / binder condition / slight or minor whitening / small edge wear = LP; MP / moderately played / visible whitening or scratches = MP; HP / heavily played = HP; damaged / crease / bend / water damage = DMG. If the text says nothing, judge from the photo only when wear is clearly visible; a graded slab = NM. Singapore sellers often hyphenate conditions, even right after the card number: 'N-M' = NM, 'L-P' = LP (e.g. '029/L-P' is card 029, Lightly Played), 'M-P' = MP, 'H-P' = HP. But longer promo codes like 'SM-P', 'S-P', 'SV-P', 'XY-P', 'BW-P', 'DP-P' are set codes, not conditions. Empty if you can't tell." },
  confidence: { type: "number", description: "0 to 1: how sure you are of BOTH the card name and the number" } },
  required: ["is_card", "card_name", "number", "set_code", "lang", "confidence"] } };
const PROMPT = "Identify the single Pokemon TCG card in this sales photo (ignore sleeves, hands, toploaders, price stickers). Read the printed name, the collector number and the set code at the bottom of the card. Also give the condition - from the seller's words if they describe it, otherwise only from clearly visible wear.";
const b64 = (buf: ArrayBuffer) => { let s = ""; const u = new Uint8Array(buf); for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000)); return btoa(s); };
async function readCard(bytes: ArrayBuffer, mime: string, caption: string) {
  if (!KEY) return null;
  const r = await fetch("https://api.anthropic.com/v1/messages", { method: "POST", headers: { "x-api-key": KEY, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({ model: "claude-haiku-5-5", max_tokens: 500, tools: [TOOL], tool_choice: { type: "tool", name: TOOL.name }, messages: [{ role: "user", content: [
      { type: "image", source: { type: "base64", media_type: /png|webp/.test(mime) ? mime : "image/jpeg", data: b64(bytes) } },
      { type: "text", text: `${PROMPT}\nThe seller's caption (may name the card): ${caption.slice(0, 500) || "(none)"}` }] }] }) });
  const j = await r.json(); if (!r.ok) return { error: j?.error?.message || `AI ${r.status}` };
  const use = (j.content || []).find((c: { type: string }) => c.type === "tool_use");
  if (!use?.input) return { error: "AI gave no reading" };
  const out: Record<string, unknown> = { ...use.input };
  out.tokens = (j.usage?.input_tokens || 0) + (j.usage?.output_tokens || 0);
  await matchCard(out);
  if (!out.match) await matchByCaption(out, caption);
  return out;
}
// confirm an AI reading against the card databases (English cards): name + number -> exact set.
// pokemontcg.io first; TCGdex when it's down or has nothing.
async function matchCard(out: Record<string, unknown>) {
  delete out.match; delete out.candidates;
  const name = String(out.card_name || "").replace(/["*\\]/g, "").trim(), raw = String(out.number || "").split("/")[0].trim(), num = raw.replace(/^0+(?=\d)/, "");
  if (!name || !num) return out;
  if ((out.lang || "EN") === "JP") return jpMatch(out, name, num);
  if ((out.lang || "EN") === "CN") return cnMatch(out, name, num);
  if ((out.lang || "EN") !== "EN") return out;
  const hints = [out.set_hint, out.set_code].map(x => String(x || "").toLowerCase()).filter(Boolean), hit = (xs: string[]) => xs.some(x => x && hints.includes(x.toLowerCase()));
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
// ---- the seller's caption often names the set even when the photo's number can't be read ----
// "[21] Roserade TG\n(SWSH Lost Origin)", "[26] Hisuian Samurott V GG\n(SWSH Crown Zenith)", "Giratina V #185 Lost Origin".
// "[21]" is the seller's post index and "#26" alone (no set) is usually their stock number, so neither is used as a card number.
const SUBSET: Record<string, string> = { TG: "Trainer Gallery", GG: "Galarian Gallery" };
function captionCard(caption: string) {
  const lines = String(caption || "").split("\n").map(l => l.trim()).filter(Boolean);
  const first = (lines[0] || "").replace(/^\[\d+\]\s*/, "").replace(/\s*-\s*free to claim!?\s*$/i, "");
  const tagM = first.match(/\s(TG|GG|AA|FA)\s*$/i), tag = tagM ? tagM[1].toUpperCase() : "";
  let set = ((caption || "").match(/\(([^)]{3,60})\)/) || [])[1] || "";
  set = set.replace(/^(SWSH|SV|SM|XY|BW|S&V|Sword\s*(?:&|and)\s*Shield|Scarlet\s*(?:&|and)\s*Violet)\s*[:-]?\s*/i, "").trim();
  const numM = first.match(/#\s*(\d{1,3})\b\s*([A-Za-z][A-Za-z &'-]{2,40})?\s*$/);
  if (!set && numM?.[2]) set = numM[2].trim();
  const num = numM && set ? numM[1] : "";
  const name = (tagM ? first.slice(0, tagM.index) : first).replace(/\s*#.*$/, "").trim();
  return { name, set, tag, num };
}
// name + the set the caption names -> one card. Used only after name + number found nothing.
async function matchByCaption(out: Record<string, unknown>, caption: string) {
  if (out.match || ((out.lang || "EN") !== "EN")) return out;
  const c = captionCard(caption); if (!c.set) return out;
  const setName = SUBSET[c.tag] ? `${c.set} ${SUBSET[c.tag]}` : c.set;
  const names = [...new Set([c.name, String(out.card_name || "")].map(x => x.replace(/["*\\]/g, "").trim()).filter(x => x && x.length < 60))];
  for (const name of names) {
    try {
      const q = encodeURIComponent(`name:"${name}" set.name:"${setName}"${c.num ? ` number:${c.num}` : ""}`);
      const r = await fetch(`https://api.pokemontcg.io/v2/cards?q=${q}&pageSize=20&select=id,name,number,rarity,set,images,supertype,regulationMark`, { signal: AbortSignal.timeout(8000) });
      if (!r.ok) continue;
      let pool = ((await r.json())?.data || []).filter((x: any) => String(x.set?.name || "").toLowerCase() === setName.toLowerCase());
      if (c.tag === "AA" || c.tag === "FA") pool = pool.filter((x: any) => /ultra|secret|special|illustration/i.test(x.rarity || ""));
      const byNum = (x: any) => parseInt(String(x.number).replace(/\D/g, ""), 10) || 0;
      // SWSH alternate arts are printed right after the matching full art, so "AA" takes the later of the two
      const best = pool.length === 1 ? pool[0] : c.tag === "AA" && pool.length > 1 ? [...pool].sort((a: any, b: any) => byNum(b) - byNum(a))[0] : null;
      if (best) {
        out.match = { id: best.id, name: best.name, number: best.number, set_name: best.set.name, set_code: best.set.ptcgoCode || "", image: best.images?.small || "",
          supertype: best.supertype, regulationMark: best.regulationMark || null, via: "caption set", from_caption: true, ...(pool.length > 1 ? { note: "alt art: took the later print" } : {}) };
        delete out.candidates; return out;
      }
      if (pool.length) { out.candidates = pool.slice(0, 5).map((x: any) => ({ id: x.id, set_name: `${x.set.name} ${x.number}`, set_code: x.set.ptcgoCode || "" })); return out; }
    } catch { /* keep the AI reading */ }
  }
  return out;
}
// Japanese cards: set code + number -> the card in Limitless' Japanese list (via our cached cardsrc proxy)
const firstWord = (x: string) => x.toLowerCase().replace(/[^a-z0-9 ]/g, " ").trim().split(/\s+/)[0] || "";
async function jpMatch(out: Record<string, unknown>, name: string, num: string) {
  const code = String(out.set_code || "").trim(); if (!code) return out;
  try {
    const src = `${URL_}/functions/v1/cardsrc`, get = async (q: string) => (await fetch(`${src}?${q}`, { signal: AbortSignal.timeout(20000) })).json();
    const idx = await get("jpindex=1"), k = (x: string) => x.toLowerCase().replace(/-/g, ""), set = Array.isArray(idx) ? idx.find((x: { code: string }) => k(x.code) === k(code)) : null;   // promos print SM-P, Limitless files SMP
    if (!set) return out;
    const list = await get(`jpset=${encodeURIComponent(set.code)}`);
    const c = Array.isArray(list) ? list.find((x: { num: string }) => String(x.num).replace(/^0+(?=\d)/, "").toLowerCase() === num.toLowerCase()) : null;
    if (!c) return out;
    const n = String(c.num).replace(/^0+(?=\d)/, ""), m = { id: `jp/${set.code}-${n}`, name: c.name, number: n, set_name: set.name, set_code: set.code, lang: "JP",
      image: `https://limitlesstcg.nyc3.cdn.digitaloceanspaces.com/tpc/${set.code}/${set.code}_${n}_R_JP_SM.png`, supertype: null, regulationMark: null, via: "limitless" };
    // Limitless lists Japanese names (コダック): the printed set code + number already pins the card, so keep the AI's English name
    if (/[^\x00-\x7F]/.test(c.name)) out.match = { ...m, name, jp_name: c.name };
    else if (firstWord(c.name) === firstWord(name)) out.match = m;
    else out.candidates = [{ id: m.id, set_name: `${set.name}: ${c.name}`, set_code: set.code }];   // number fits but the name doesn't - let a human look
  } catch { /* keep the AI reading */ }
  return out;
}
// Simplified Chinese cards: set code + number -> tcgcollector's mainland list (English names), via cardsrc.
// The AI often misreads Chinese set codes (SV8 for CSV9.5C), so when the code doesn't fit, look for name + number in the newest sets.
async function cnMatch(out: Record<string, unknown>, name: string, num: string) {
  const code = String(out.set_code || "").trim();
  try {
    const src = `${URL_}/functions/v1/cardsrc`, get = async (q: string) => (await fetch(`${src}?${q}`, { signal: AbortSignal.timeout(25000) })).json();
    const idx = await get("cnindex=1"); if (!Array.isArray(idx)) return out;
    type S = { code: string; name: string; tid: string; slug: string };
    const cards = async (set: S) => { const l = await get(`cnset=${encodeURIComponent(set.tid)}&slug=${encodeURIComponent(set.slug)}`).catch(() => []); return Array.isArray(l) ? l : []; };
    const sameNum = (x: { num: string }) => String(x.num).replace(/^0+(?=\d)/, "").toLowerCase() === num.toLowerCase();
    const found = (set: S, c: { name: string; img?: string }) => ({ id: `cn/${set.code}-${num}`.slice(0, 40), name: c.name, number: num, set_name: set.name, set_code: set.code, lang: "CN", image: c.img || "", supertype: null, regulationMark: null, via: "tcgcollector" });
    // 1. the printed code (CSV8C, or misread as SV8 / sv9.5C)
    if (code) {
      const bare = code.toUpperCase().replace(/^C(?=SV|SM|S\d)/, "").replace(/C$/, ""), tries = [code.toUpperCase(), `C${bare}C`, `${bare}C`, `C${bare}`];
      const set = tries.map(t => (idx as S[]).find(x => x.code && x.code.toUpperCase() === t)).find(Boolean);
      if (set) { const c = (await cards(set)).find(x => sameNum(x) && firstWord(x.name) === firstWord(name)); if (c) { out.match = found(set, c); return out; } }
    }
    // 2. name + number in the 30 newest mainland sets
    const hits: { set: S; c: { name: string; img?: string } }[] = [], recent = (idx as S[]).filter(x => x.code).slice(0, 30);
    for (let i = 0; i < recent.length; i += 6) await Promise.all(recent.slice(i, i + 6).map(async set => {
      const c = (await cards(set)).find(x => sameNum(x) && firstWord(x.name) === firstWord(name)); if (c) hits.push({ set, c }); }));
    if (hits.length === 1) out.match = { ...found(hits[0].set, hits[0].c), note: `set code read as ${code || "?"}, found by name + number` };
    else if (hits.length) out.candidates = hits.map(h => ({ id: `cn/${h.set.code}-${num}`, set_name: `${h.set.name}: ${h.c.name}`, set_code: h.set.code }));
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
// ---- autopilot: the agent lists what it's sure of, skips what isn't a card, and pings the admin about the rest ----
const SITE = Deno.env.get("SITE_URL") || "https://mzrtcg.github.io/jank-market-sg/";
const AUTO_MIN = 0.9, STANDARD = ["H", "I", "J"];
let IMPORTER = "";
async function importerId() {   // imported listings belong to a "Telegram claims" account, not to the admin
  if (IMPORTER) return IMPORTER;
  const { data } = await admin.from("import_settings").select("value").eq("key", "importer_id").maybeSingle();
  if (data?.value) return IMPORTER = data.value;
  const { data: u, error } = await admin.auth.admin.createUser({ email: "telegram-claims@janksmarket.sg", email_confirm: true, user_metadata: { system: "importer" } });
  if (error) throw error;
  await admin.from("profiles").upsert({ id: u.user.id, display_name: "Telegram claims",
    bio: "Cards spotted in Singapore Telegram claim channels. Tap Claim on Telegram to buy from the seller there - first to claim gets it." });
  await admin.from("import_settings").upsert({ key: "importer_id", value: u.user.id });
  return IMPORTER = u.user.id;
}
type Item = { id: number; source: string; source_url: string; source_name: string | null; text: string | null; price: number | null; qty: number | null; images: string[] | null; ai: Record<string, any> | null; claim_state: string | null };
const ITEM = "id, source, source_url, source_name, text, price, qty, images, ai, claim_state";
const clean = (v: unknown, n: number) => { const t = String(v ?? "").trim().slice(0, n); return t || null; };
async function publishItem(it: Item, f?: Record<string, any>, auto = false) {
  const ai = it.ai || {}, mt = ai.match || {}, imgs = (it.images || []).filter(u => /^https:\/\//.test(u)).slice(0, 4);
  const pick = (k: string, d: unknown) => f && f[k] !== undefined && f[k] !== "" ? f[k] : d;
  const reg = clean(pick("regulation_mark", mt.regulationMark), 1);
  const row: Record<string, unknown> = {
    seller_id: await importerId(), card_name: clean(pick("card_name", mt.name || ai.card_name), 120),
    set_code: (x => x && /^[A-Za-z0-9.-]{1,12}$/.test(x) ? x : null)(clean(pick("set_code", mt.set_code || ai.set_code), 12)),
    card_number: clean(pick("card_number", mt.number || String(ai.number || "").split("/")[0].replace(/^0+(?=\d)/, "")), 16),
    set_name: clean(pick("set_name", mt.set_name || ai.set_hint), 80), ext_card_id: clean(pick("ext_card_id", mt.id), 40),
    lang: (x => ["EN", "JP", "CN", "KR", "OTHER"].includes(x) ? x : "EN")(String(pick("lang", mt.lang || ai.lang || "EN"))),
    condition: (x => ["NM", "LP", "MP", "HP", "DMG", "UNK"].includes(x) ? x : "UNK")(String(pick("condition", ai.condition || "UNK"))),   // UNK = the post doesn't say
    variant: clean(pick("variant", ai.variant || "Normal"), 30) || "Normal", price: Math.max(0, Math.min(100000, +pick("price", it.price) || 0)),
    qty: Math.max(1, Math.min(999, +pick("qty", it.qty || 1) || 1)), image_url: imgs[0] || (/^https:\/\//.test(mt.image || "") ? mt.image : null), photos: imgs,
    notes: clean([it.text, ai.graded].filter(Boolean).join(" · "), 280),
    supertype: (x => ["Pokémon", "Trainer", "Energy"].includes(x) ? x : null)(String(pick("supertype", mt.supertype || ""))),
    regulation_mark: reg && /^[A-Z]$/.test(reg) ? reg : null, source: it.source, source_url: it.source_url, source_name: clean(it.source_name, 60) };
  row.playable = STANDARD.includes(String(row.regulation_mark));
  if (!row.card_name) throw new Error("Which card is it? Fill in the card name");
  if (!(+row.price! > 0)) throw new Error("Set a price");
  const { data, error } = await admin.from("listings").insert(row).select("id").single(); if (error) throw error;
  await admin.from("import_inbox").update({ status: "published", listing_id: data.id, auto, agent_note: auto ? `Listed by itself: ${Math.round((+ai.confidence || 0) * 100)}% sure, ${mt.name ? `matched ${mt.set_name || "the card database"}` : "the seller's caption names the same card and number"}` : "Published by admin" }).eq("id", it.id);
  return data.id;
}
// the seller's own caption names the card and its number (e.g. "Marshadow Promo 155/SM-P") - counts as confirmation
function captionConfirms(it: Item) {
  const ai = it.ai || {}, cap = String(it.text || "").toLowerCase(), fw = firstWord(String(ai.card_name || ""));
  const num = String(ai.number || "").split("/")[0].replace(/^0+(?=\d)/, "").toLowerCase();
  if (!fw || fw.length < 3 || !num || !new RegExp(`(^|[^a-z])${fw}([^a-z]|$)`).test(cap)) return false;
  return (cap.match(/[a-z]*\d+[a-z]*/g) || []).map(x => x.replace(/^0+(?=\d)/, "")).includes(num);
}
function verdict(it: Item): { do: "list" | "skip" | "ask"; why: string } {
  const ai = it.ai, conf = +(ai?.confidence || 0);
  if (!ai) return { do: "ask", why: "The AI hasn't read the photo yet" };
  if (ai.error) return { do: "ask", why: `Couldn't read the photo (${String(ai.error).slice(0, 60)})` };
  if (ai.is_card === false) return { do: "skip", why: "Not a single card (bundle, box or no card)" };
  if (!(it.images || []).some(u => /^https:\/\//.test(u))) return { do: "ask", why: "No photo of the actual card - never listed by itself" };
  if (it.claim_state) return { do: "ask", why: "Someone already commented Claim" };
  if (!(+(it.price || 0) > 0)) return { do: "ask", why: "No price in the post" };
  if (ai.match?.from_caption) return { do: "list", why: "" };   // the seller's caption named the card and its set, and the card database has exactly that card
  if (!ai.match && conf >= AUTO_MIN && captionConfirms(it)) return { do: "list", why: "" };
  if (!ai.match) return { do: "ask", why: ai.candidates?.length ? (ai.candidates.length === 1 ? `The number fits ${ai.candidates[0].set_name}, but the name doesn't - check it` : `Could be ${ai.candidates.length} different cards - pick one`) : `Read as ${ai.card_name || "?"} ${ai.number || ""} but couldn't confirm it in the card database` };
  if (conf < AUTO_MIN) return { do: "ask", why: `Only ${Math.round(conf * 100)}% sure it's ${ai.match.name}` };
  return { do: "list", why: "" };
}
async function notify(text: string) {
  const t = Deno.env.get("TG_BOT_TOKEN"), chat = Deno.env.get("TG_ADMIN_CHAT"); if (!t || !chat) return false;
  const r = await fetch(`https://api.telegram.org/bot${t}/sendMessage`, { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ chat_id: chat, text, disable_web_page_preview: true }), signal: AbortSignal.timeout(10000) }).catch(() => null);
  return !!r?.ok;
}
async function autopilot() {
  const out = { listed: 0, skipped: 0, ask: 0, pinged: false };
  const { data } = await admin.from("import_inbox").select(ITEM + ", notified").eq("status", "new").limit(100);
  const fresh: string[] = [];
  for (const it of (data ?? []) as (Item & { notified: boolean })[]) {
    const v = verdict(it);
    if (v.do === "list") { try { await publishItem(it, undefined, true); out.listed++; continue; } catch (e) { v.do = "ask"; v.why = `Couldn't list it: ${String((e as Error).message || e).slice(0, 80)}`; } }
    if (v.do === "skip") { await admin.from("import_inbox").update({ status: "skipped", agent_note: `Skipped by itself: ${v.why}` }).eq("id", it.id); out.skipped++; continue; }
    out.ask++; await admin.from("import_inbox").update({ agent_note: v.why }).eq("id", it.id);
    if (!it.notified) fresh.push(`• ${it.ai?.match?.name || it.ai?.card_name || "?"} ${it.price ? "$" + it.price : ""} (${it.source_name}) - ${v.why}\n  ${it.source_url}`);
  }
  if (fresh.length || out.listed) {
    const msg = `🃏 Jank Market imports\n${out.listed ? `Listed ${out.listed} by itself.\n` : ""}${fresh.length ? `${fresh.length} need you:\n${fresh.slice(0, 10).join("\n")}\n\nReview: ${SITE}#admin` : ""}`;
    out.pinged = await notify(msg);
    if (out.pinged && fresh.length) await admin.from("import_inbox").update({ notified: true }).eq("status", "new").eq("notified", false);
  }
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
  const qp = new URL(req.url).searchParams;
  if (qp.get("check")) return json({ ok: true, claims: await checkClaims() });
  if (qp.get("publish")) {   // admin pressed Publish on an inbox row: list it under the Telegram claims account
    const b = await req.json().catch(() => ({}));
    const { data: it } = await admin.from("import_inbox").select(ITEM).eq("id", +b.id).eq("status", "new").maybeSingle();
    if (!it) return json({ error: "That post is gone or already handled" }, 404);
    try { return json({ ok: true, listing_id: await publishItem(it as Item, b.row || {}) }); } catch (e) { return json({ error: String((e as Error).message || e) }, 400); }
  }
  if (qp.get("unlist")) {   // admin disagrees with something the agent listed
    const b = await req.json().catch(() => ({}));
    const { data: it } = await admin.from("import_inbox").select("id, listing_id").eq("id", +b.id).maybeSingle();
    if (!it) return json({ error: "not found" }, 404);
    if (it.listing_id) await admin.from("listings").update({ status: "hidden" }).eq("id", it.listing_id);
    await admin.from("import_inbox").update({ status: b.back ? "new" : "skipped", auto: false, listing_id: null, notified: true, agent_note: "Taken down by admin" }).eq("id", it.id);
    return json({ ok: true });
  }
  // re-check AI readings that have no card match yet against the card databases (no AI cost)
  const rematch = async () => { const { data: todo } = await admin.from("import_inbox").select("id, ai, text").eq("status", "new").not("ai", "is", null).limit(60);
    const list = (todo ?? []).filter(x => !x.ai?.error && x.ai?.is_card !== false && !x.ai?.match); let n = 0;
    for (let i = 0; i < list.length; i += 6) await Promise.all(list.slice(i, i + 6).map(async it => { const ai = await matchCard({ ...it.ai }); if (!ai.match) await matchByCaption(ai, it.text || ""); if (ai.match) { n++; await admin.from("import_inbox").update({ ai }).eq("id", it.id); } }));
    return n; };
  if (reread) {   // read photos of inbox items that have no AI result yet
    const { data: todo } = await admin.from("import_inbox").select("id, text, images").eq("status", "new").or("ai.is.null,ai->>error.not.is.null,ai->>card_name.is.null").limit(25);
    let n = 0;
    await Promise.all((todo ?? []).map(async it => { const u = (it.images || [])[0]; if (!u) return;
      const img = await fetch(u); if (!img.ok) return; const ai = await readCard(await img.arrayBuffer(), img.headers.get("content-type") || "image/jpeg", it.text || "");
      if (ai) { await admin.from("import_inbox").update({ ai }).eq("id", it.id); n++; } }));
    const matched = await rematch(), auto = await autopilot();
    return json({ ok: true, reread: n, matched, auto, ai: !!KEY, key_shape: KEY ? `${KEY.slice(0, 7)}… (${KEY.length} chars)` : "missing" });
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
  const auto = await autopilot();       // list what it's sure of, ping about the rest
  // one line in the Agent log per run, so Admin shows the importer is alive even when the channels are quiet
  const chans = Object.values(report), added = chans.reduce((n, r) => n + r.added, 0), off = Object.entries(report).filter(([, r]) => r.note).map(([h]) => h);
  const bits = [`Checked ${chans.length} channel${chans.length === 1 ? "" : "s"}, ${added} new post${added === 1 ? "" : "s"}`, `${claims.checked} claims checked${claims.sold ? `, ${claims.sold} sold` : ""}`,
    auto.listed ? `listed ${auto.listed}` : "", auto.ask ? `${auto.ask} waiting for you` : "", off.length ? `can't read ${off.join(", ")}` : ""].filter(Boolean);
  await admin.from("agent_log").insert({ actor: "importer", kind: "import", action: "import_run", summary: bits.join(" · "), detail: { report, claims, auto } }).then(() => {}, () => {});
  return json({ ok: true, report, claims, auto, ai: !!KEY });
});
