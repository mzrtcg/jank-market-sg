// Sell form helper: reads the card in a seller's own photo (same AI + card matching as the Telegram import agent in tgsync).
// Signed-in users only, at most 30 reads per seller per day.
// Body: { image: "data:image/jpeg;base64,...", caption?: "..." }  - read a photo the seller took
//    or { carousell: "https://www.carousell.sg/p/..." }            - the seller's own Carousell listing: fetched once, like a chat app's link
//      preview (title, price, description, its photos), photos copied to our storage, card read from the main photo + title
//    or { publish: { carousell: "...", row: {...} } }               - list it under the "Carousell listings" account, tagged Carousell,
//      with the Carousell seller's username in the notes (re-read from the page, never taken from the browser)
// The reading code below is copied from tgsync/index.ts - keep the two in step.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const URL_ = Deno.env.get("SUPABASE_URL")!;
const admin = createClient(URL_, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });
const PER_DAY = 30;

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
  meet_lines: { type: "array", items: { type: "string", enum: ["EW", "NS", "NE", "CC", "DT", "TE"] }, description: "Only for a seller's listing description: Singapore MRT lines of the meet-up / self-collect spots it names (e.g. Woodlands = NS + TE, Marsiling = NS, Tampines = EW + DT, Bishan = NS + CC, Serangoon = NE + CC). Empty if none named." },
  meet_region: { type: "string", enum: ["North", "North-East", "East", "West", "Central", ""], description: "Only for a seller's listing description: the Singapore region of those meet-up spots, if they're all in one; else empty" },
  meet_spots: { type: "string", description: "Only for a seller's listing description: the meet-up / self-collect places it names, comma-separated, under 100 characters, e.g. 'Marsiling MRT, Woodlands MRT, Causeway Point'. Empty if none." },
  confidence: { type: "number", description: "0 to 1: how sure you are of BOTH the card name and the number" },
  summary: { type: "string", description: "Only when the caption is a seller's listing description: under 200 characters for buyers, in plain words - the card's condition/flaws, grading, how it's protected, meet-up spots or delivery. Leave out prices, phone numbers, usernames, links, payment details, refund disclaimers and hashtags. Empty if the caption says nothing useful." } },
  required: ["is_card", "card_name", "number", "set_code", "lang", "confidence"] } };
const PROMPT = "Identify the single Pokemon TCG card in this sales photo (ignore sleeves, hands, toploaders, price stickers). Read the printed name, the collector number and the set code at the bottom of the card. Also give the condition - from the seller's words if they describe it, otherwise only from clearly visible wear.";
const b64 = (buf: ArrayBuffer) => { let s = ""; const u = new Uint8Array(buf); for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000)); return btoa(s); };
async function readCard(bytes: ArrayBuffer, mime: string, caption: string, maxCaption = 500) {
  if (!KEY) return null;
  const r = await fetch("https://api.anthropic.com/v1/messages", { method: "POST", headers: { "x-api-key": KEY, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({ model: "claude-haiku-5-5", max_tokens: 800, tools: [TOOL], tool_choice: { type: "tool", name: TOOL.name }, messages: [{ role: "user", content: [
      { type: "image", source: { type: "base64", media_type: /png|webp/.test(mime) ? mime : "image/jpeg", data: b64(bytes) } },
      { type: "text", text: `${PROMPT}\nThe seller's caption (may name the card): ${caption.slice(0, maxCaption) || "(none)"}` }] }] }) });
  const j = await r.json(); if (!r.ok) return { error: j?.error?.message || `AI ${r.status}` };
  const use = (j.content || []).find((c: { type: string }) => c.type === "tool_use");
  if (!use?.input) return { error: "AI gave no reading" };
  const out: Record<string, unknown> = { ...use.input };
  out.tokens = (j.usage?.input_tokens || 0) + (j.usage?.output_tokens || 0);
  await matchCard(out);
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

const CAROUSELL_RE = /^https:\/\/(www\.)?carousell\.(sg|com\.my|com\.hk|ph|com)\/p\/[A-Za-z0-9._~%-]+\/?$/;
const unhtml = (s: string) => s.replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#x27;|&#0?39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
const meta = (html: string, prop: string) => { const m = html.match(new RegExp(`<meta[^>]*content="([^"]*)"[^>]*(?:property|name)="${prop}"`)) || html.match(new RegExp(`<meta[^>]*(?:property|name)="${prop}"[^>]*content="([^"]*)"`)); return m ? unhtml(m[1]) : ""; };
async function peek(url: string) {
  const r = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0 (compatible; JankMarketSG link preview)" }, signal: AbortSignal.timeout(15000) });
  if (r.status === 404 || r.status === 410) throw new Error("That Carousell listing is sold or removed");
  if (!r.ok) throw new Error(`Carousell didn't answer (${r.status}) - try again, or add a photo instead`);
  const html = await r.text(), title = meta(html, "og:title"), desc = meta(html, "og:description"), og = meta(html, "og:image");
  if (!title || !/^https:\/\/media\.karousell\.com\//.test(og)) throw new Error("Couldn't read that listing - add a photo instead");
  const seller = (html.match(/"seller":\{"username":"([A-Za-z0-9._-]{1,40})"/) || [])[1] || "";   // the listing's seller (other usernames on the page are reviewers)
  return { html, title, desc, og, seller };
}
// the "Carousell listings" system account: made on first use (no password, nobody can sign in as it)
async function carousellAccount(): Promise<string> {
  const { data } = await admin.from("import_settings").select("value").eq("key", "carousell_id").maybeSingle();
  if (data?.value) return String(data.value).replace(/"/g, "");
  const email = "carousell-listings@janksmarket.sg";
  let id = (await admin.auth.admin.createUser({ email, email_confirm: true })).data?.user?.id;
  if (!id) { const { data: l } = await admin.auth.admin.listUsers({ perPage: 1000 }); id = l?.users?.find(u => u.email === email)?.id; }
  if (!id) throw new Error("Couldn't set up the Carousell account");
  const { error } = await admin.from("profiles").upsert({ id, display_name: "Carousell listings", is_system: true,
    bio: "Cards that Singapore sellers have up on Carousell. Tap Claim on Carousell to buy from the seller there." });
  if (error) throw new Error(error.message);
  await admin.from("import_settings").upsert({ key: "carousell_id", value: id });
  return id;
}
const OUR_PHOTOS = `${URL_}/storage/v1/object/public/photos/`;
const CARD_IMG = /^https:\/\/(images\.pokemontcg\.io|assets\.tcgdex\.net|limitlesstcg\.nyc3\.cdn\.digitaloceanspaces\.com|[a-z0-9.-]*tcgcollector\.com)\//;
async function publishCarousell(url: string, raw: Record<string, unknown>, uid: string) {
  const { data: sanction } = await admin.rpc("active_sanction", { uid });   // the listing goes under the system account, so check the poster here
  if (sanction) throw new Error(`Your account is ${sanction === "ban" ? "suspended" : "muted"} - you can't add listings right now. See My listings to appeal.`);
  const { count } = await admin.from("listings").select("id", { count: "exact", head: true }).eq("posted_by", uid).gte("created_at", new Date(Date.now() - 864e5).toISOString());
  if ((count ?? 0) >= 30) throw new Error("That's 30 Carousell listings today - try again tomorrow");
  const { data: dup } = await admin.from("listings").select("id").eq("source_url", url).eq("status", "active").limit(1);
  if (dup?.length) throw new Error("That Carousell listing is already up here");
  const { seller } = await peek(url);
  if (!seller) throw new Error("Couldn't find the seller on that Carousell listing");
  const pick = ["card_name", "set_name", "set_code", "card_number", "lang", "condition", "variant", "price", "qty", "ext_card_id", "market_usd", "supertype", "regulation_mark", "playable"];
  const LINES = ["EW", "NS", "NE", "CC", "DT", "TE"], REG = ["North", "North-East", "East", "West", "Central"];
  const row: Record<string, unknown> = Object.fromEntries(pick.filter(k => raw[k] !== undefined).map(k => [k, raw[k]]));
  const photos = (Array.isArray(raw.photos) ? raw.photos : []).map(String).filter(u => u.startsWith(OUR_PHOTOS)).slice(0, 4);
  const img = String(raw.image_url || "");
  row.photos = photos.length ? photos : null;
  row.image_url = photos[0] || (CARD_IMG.test(img) ? img : null);
  const ml = [...new Set((Array.isArray(raw.meet_lines) ? raw.meet_lines : []).map(String).filter(x => LINES.includes(x)))];
  row.meet_lines = ml.length ? ml : null;
  row.meet_region = REG.includes(String(raw.meet_region)) ? raw.meet_region : null;
  row.meet_spots = String(raw.meet_spots || "").replace(/\s+/g, " ").trim().slice(0, 120) || null;
  const extra = String(raw.notes || "").trim();
  row.notes = `Carousell seller: @${seller}${extra ? ` · ${extra}` : ""}`.slice(0, 300);
  Object.assign(row, { source: "carousell", source_url: url, source_name: `@${seller}`, seller_id: await carousellAccount(), posted_by: uid });
  const { data, error } = await admin.from("listings").insert(row).select("id").single();
  if (error) throw new Error(error.message);
  return { id: data.id, seller };
}
async function fromCarousell(url: string, uid: string) {
  const { html, title, desc, og, seller } = await peek(url);
  const price = (desc.match(/^S\$\s*([\d,]+(?:\.\d{1,2})?)/) || [])[1];
  // the listing's own photos: the preview image plus its full-size siblings (same upload), main photo first
  const prefix = og.replace(/_[0-9a-f]{6,}$/i, "_"), esc = prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const full = [...new Set([...html.matchAll(new RegExp(`${esc}[0-9a-f]{6,}_progressive`, "gi"))].map(m => m[0]))];
  const main = full.find(u => u.startsWith(og)) || og, srcs = [main, ...full.filter(u => u !== main)].slice(0, 4);
  const id = (url.match(/-(\d{6,})\/?$/) || [])[1] || String(Date.now());
  const photos: string[] = []; let first: { bytes: ArrayBuffer; mime: string } | null = null;
  for (const [i, src] of srcs.entries()) {
    try {
      const img = await fetch(src, { signal: AbortSignal.timeout(15000) }); if (!img.ok) continue;
      const bytes = await img.arrayBuffer(), mime = img.headers.get("content-type") || "image/jpeg"; if (bytes.byteLength > 8e6) continue;
      if (!first) first = { bytes, mime };
      const path = `carousell/${uid}/${id}-${i}.jpg`;
      const { error } = await admin.storage.from("photos").upload(path, bytes, { contentType: mime, upsert: true });
      if (!error) photos.push(admin.storage.from("photos").getPublicUrl(path).data.publicUrl);
    } catch { /* skip that photo */ }
  }
  if (!first) throw new Error("Couldn't load the listing's photos - add a photo instead");
  return { first, listing: { url, title, price: price ? +price.replace(/,/g, "") : null, description: desc.replace(/^S\$[^|]*\|\s*/, "").slice(0, 2000), photos, seller } };
}

Deno.serve(async req => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  const jwt = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  const { data: who } = await admin.auth.getUser(jwt);
  const uid = who?.user?.id; if (!uid || who.user.is_anonymous) return json({ error: "Log in to use photo reading" }, 401);
  const b = await req.json().catch(() => ({}));
  if (b.publish) {   // not a photo read: doesn't count toward the daily reads
    const url = String(b.publish.carousell || "").trim().replace(/[?#].*$/, "").replace(/^https:\/\/carousell\./, "https://www.carousell.");
    if (!CAROUSELL_RE.test(url)) return json({ error: "That doesn't look like a Carousell listing link (carousell.sg/p/...)" }, 400);
    try { return json(await publishCarousell(url, b.publish.row || {}, uid)); } catch (e) { return json({ error: String((e as Error).message || e) }, 422); }
  }
  const since = new Date(Date.now() - 864e5).toISOString();
  const { count } = await admin.from("card_reads").select("id", { count: "exact", head: true }).eq("user_id", uid).gte("at", since);
  if ((count ?? 0) >= PER_DAY) return json({ error: `That's ${PER_DAY} photo reads today - fill this one in by hand or try again tomorrow` }, 429);
  if (b.carousell) {
    const url = String(b.carousell).trim().replace(/[?#].*$/, "").replace(/^https:\/\/carousell\./, "https://www.carousell.");
    if (!CAROUSELL_RE.test(url)) return json({ error: "That doesn't look like a Carousell listing link (carousell.sg/p/...)" }, 400);
    await admin.from("card_reads").insert({ user_id: uid });
    try {
      const { first, listing } = await fromCarousell(url, uid);
      const ai = await readCard(first.bytes, first.mime, `${listing.title}\n${listing.description}`, 2100);
      if (ai && !("error" in ai)) { ai.summary = String(ai.summary || "").replace(/\s+/g, " ").trim().slice(0, 240); ai.meet_spots = String(ai.meet_spots || "").replace(/\s+/g, " ").trim().slice(0, 120); }
      if (!ai) return json({ error: "Photo reading isn't set up" }, 503);
      return json({ ...ai, listing });
    } catch (e) { return json({ error: String((e as Error).message || e) }, 422); }
  }
  const m = String(b.image || "").match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/);
  if (!m || m[2].length > 6_000_000) return json({ error: "Send one photo (JPEG, PNG or WebP, under ~4 MB)" }, 400);
  await admin.from("card_reads").insert({ user_id: uid });
  const bytes = Uint8Array.from(atob(m[2]), c => c.charCodeAt(0)).buffer;
  const ai = await readCard(bytes, m[1], String(b.caption || "").slice(0, 500));
  if (!ai) return json({ error: "Photo reading isn't set up" }, 503);
  return json(ai);
});
