// Telegram buy/sell group reader, server side. A small job (tools/tg_reader.py, GitHub Actions) reads the groups with a spare Telegram account
// and sends each new photo post here. We read the photo with AI (many cards per photo, a price written on or next to each, crossed out = sold),
// and list the cards we're >= 75% sure of under a small account for the poster (like the price-list sheets). They stay up until sold, deleted or removed.
// A poster can take everything down by messaging the bot /remove from their own Telegram account (tgbot), which also stops future listings (tg_optout).
// Auth: x-run-token or x-hook-secret. Calls: {check:[{c,m}]} -> ids not seen yet; {post:{...}} -> read + list; {done:{...}} -> log one line.
import { allRows, likeExact, sameCard, isAuction, isAuctionHouse } from "../_shared/text.ts";
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import { findCard } from "../_shared/cardmatch.ts";

import { isPhotoPost, type List, newerList, postOf, repostedIn, type Row, urlOf } from "../_shared/tgposts.ts";
const URL_ = Deno.env.get("SUPABASE_URL")!;
const admin = createClient(URL_, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
const KEY = (Deno.env.get("ANTHROPIC_API_KEY") || "").trim().replace(/^["'`]+|["'`]+$/g, "").replace(/^ANTHROPIC_API_KEY\s*=\s*/, "").trim();
const MIN_CONF = 0.75, MAX_CARDS = 25, MAX_PRICE = 2000, STANDARD = ["H", "I", "J"];
const clean = (s: unknown, n: number) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, n);
// a set hint is a set name or code only: drop a hint that reads like reasoning ("X? No: Y"), and long notes in brackets
const setHint = (s: unknown) => { const t = clean(s, 120); if (!t || /\?|\bno:|\bmaybe\b|\bprobably\b|\bor\b.*\bera\b/i.test(t)) return ""; return clean(t.replace(/\s*\(([^)]{25,})\)?\s*$/, ""), 80); };

const TOOL = { name: "report_post", description: "Report the Pokemon TCG cards offered for sale in this chat post.", input_schema: { type: "object", properties: {
  visible_cards: { type: "integer", description: "how many separate cards you can count in the photo(s) - count carefully, this is checked against your list" },
  is_sale: { type: "boolean", description: "true if the post offers Pokemon TCG cards for sale with prices; false for wanted/buying posts, chatter, proof of purchase, memes, sealed product only, or non-Pokemon items" },
  cards: { type: "array", description: "every single card visible in the photo(s) that is offered for sale, one entry per card (cards listed in the caption but not in a photo also count)", items: { type: "object", properties: {
    where: { type: "string", description: "where this card is in the photo, e.g. 'photo 1, top row, 2nd from left'. Every card needs its own distinct position." },
    card_name: { type: "string", description: "English card name, e.g. 'Ninetales ex'. Japanese/Chinese cards: the English name." },
    number: { type: "string", description: "collector number as printed at the bottom of the card, e.g. '080/063'. Read it whenever it is legible, also on small cards in a multi-card photo; empty only if you really can't read it." },
    set_hint: { type: "string", description: "just the set name or set code, e.g. 'Surging Sparks' or 'SSP', if printed or you recognise it; else empty. Never write reasoning, guesses or question marks here." },
    lang: { type: "string", enum: ["EN", "JP", "CN", "KR", "OTHER"] },
    variant: { type: "string", description: "Normal, Holo, Reverse Holo, or empty" },
    photo: { type: "integer", description: "which photo (1, 2, 3...) this card is in" },
    slab: { type: "string", enum: ["yes", "no", "unsure"], description: "yes if the card is inside a graded slab (PSA/BGS/CGC plastic case with a label), no if it is a raw card (loose, sleeved, in a toploader or binder page), unsure if you cannot tell" },
    graded: { type: "string", description: "the grade if the card is in a graded slab, e.g. 'PSA 10'; empty otherwise" },
    condition: { type: "string", enum: ["NM", "LP", "MP", "HP", "DMG", ""], description: "only if the seller states it (caption or label); else empty" },
    price: { type: "number", description: "the price in S$ written on or next to THIS card, or the shared price the caption gives (e.g. 'all $2'). 0 if none." },
    price_from: { type: "string", enum: ["photo", "caption"], description: "photo if this price is written in the photo, caption if it comes from the post text" },
    crossed_out: { type: "boolean", description: "true if this card's price or the card itself is struck through, crossed out, circled as sold, or marked SOLD" },
    confidence: { type: "number", description: "0 to 1: how sure you are of the card name AND its price" } },
    required: ["where", "photo", "slab", "card_name", "price", "crossed_out", "confidence"] } } },
  required: ["visible_cards", "is_sale", "cards"] } };
const PROMPT = "These photos are from a Singapore Pokemon TCG buy/sell chat. Sellers often post one photo with several cards and a price written next to or on each card, and cross the price out (or write SOLD) once a card is bought. List each single card offered for sale with its price. Mark crossed-out / sold cards as crossed_out. Prices are in Singapore dollars. Only list a card you can actually see in the photo: never add cards from memory, from the caption alone, or because a set usually has them. Don't guess unreadable cards: leave them out. Read the whole card name including its suffix (V, VMAX, VSTAR, ex, GX): a VMAX is not a V. Ignore sleeves, hands and backgrounds. Answer by calling report_post.";

async function readPost(images: string[], caption: string, model: string, lessons = "") {
  const r = await fetch("https://api.anthropic.com/v1/messages", { method: "POST", headers: { "x-api-key": KEY, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({ model, max_tokens: 3500, tools: [TOOL], tool_choice: { type: "tool", name: TOOL.name }, messages: [{ role: "user", content: [
      ...images.slice(0, 4).map(d => ({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: d } })),
      { type: "text", text: `${PROMPT}${lessons}\nCaption: ${caption.slice(0, 800) || "(none)"}` }] }] }), signal: AbortSignal.timeout(100000) });
  const j = await r.json(); if (!r.ok) throw new Error(j?.error?.message || `AI ${r.status}`);
  const use = (j.content || []).find((c: { type: string }) => c.type === "tool_use");
  if (!use?.input) throw new Error("AI gave no reading");
  return { ...(use.input as { is_sale: boolean; visible_cards?: number; cards: Array<Record<string, any>> }), usage: { in: j.usage?.input_tokens || 0, out: j.usage?.output_tokens || 0 } };
}
// a cheap first look (small model): is this photo post cards for sale at all? Saves the full read on chat photos, memes, proof of purchase.
const GATE = { name: "gate", description: "Say whether this chat post shows Pokemon TCG cards offered for sale.", input_schema: { type: "object", properties: { for_sale: { type: "boolean", description: "true only if the photo shows Pokemon TCG cards (one or more) that the poster is selling, usually with prices or a sale caption. false for chat, memes, wanted/buying posts, pulls just shown off, proof of purchase, sealed product only, or non-Pokemon items." } }, required: ["for_sale"] } };
async function gate(images: string[], caption: string): Promise<{ ok: boolean; tok: number }> {
  try {
    const r = await fetch("https://api.anthropic.com/v1/messages", { method: "POST", headers: { "x-api-key": KEY, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({ model: "claude-haiku-5-5", max_tokens: 100, tools: [GATE], tool_choice: { type: "tool", name: GATE.name }, messages: [{ role: "user", content: [
        { type: "image", source: { type: "base64", media_type: "image/jpeg", data: images[0] } }, { type: "text", text: `Is this post selling Pokemon TCG cards? Caption: ${caption.slice(0, 400) || "(none)"}` }] }] }), signal: AbortSignal.timeout(40000) });
    const j = await r.json(); const use = (j.content || []).find((c: { type: string }) => c.type === "tool_use");
    return { ok: use?.input?.for_sale !== false, tok: (j.usage?.input_tokens || 0) + (j.usage?.output_tokens || 0) };   // if the check itself fails, do the full read
  } catch { return { ok: true, tok: 0 }; }
}
// confirm a card in the English database (shared lookup): name + number -> exact set; name + set hint when no number is readable
const match = (c: Record<string, any>) => findCard({ ...c, set_hint: setHint(c.set_hint) }).catch(() => null);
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
async function authed(req: Request) {
  const tok = req.headers.get("x-run-token"), sec = req.headers.get("x-hook-secret");
  if (tok) { const { data } = await admin.rpc("check_run_token", { t: tok }); if (data === true) return true; }
  if (sec) { const { data } = await admin.rpc("agent_hook_ok", { s: sec }); if (data === true) return true; }
  return false;
}
// every active listing from a group photo post, read in pages (one request returns at most 1000 rows)
async function activeTg() {
  const all: (Row & { price: number; variant: string | null })[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await admin.from("listings").select("id,card_name,card_number,variant,price,photos,post_url,source_name").eq("source", "tgphoto").eq("status", "active").order("id").range(from, from + 999);
    if (error) throw new Error(error.message);
    all.push(...(data || []));
    if ((data || []).length < 1000) return all;
  }
}
// the ones that came from one Telegram post, photo posts and text price lists alike
const fromPost = (rows: Awaited<ReturnType<typeof activeTg>>, c: number, m: number) => rows.filter(l => { const p = postOf(l); return p?.c === c && p.m === m; });
const b64bytes = (s: string) => Uint8Array.from(atob(s), c => c.charCodeAt(0));

async function handlePost(p: Record<string, any>) {
  const chat = +p.chat_id, msg = +p.msg_id, user = String(p.username || "").replace(/^@/, "");
  let use: { model?: string; in_tok?: number; out_tok?: number; gate_tok?: number } = {};
  const done = async (verdict: string) => { if (!p.dry) await admin.from("tg_seen").upsert({ chat_id: chat, msg_id: msg, verdict: verdict.slice(0, 120), at: new Date().toISOString(), ...use }); return { verdict, ...use }; };
  if (!chat || !msg) return { error: "bad post" };
  if (!/^[A-Za-z0-9_]{4,32}$/.test(user)) return done("poster has no public username");
  const { data: oo } = await admin.from("tg_optout").select("username").ilike("username", likeExact(user)).maybeSingle();
  if (oo) return done("poster asked to be removed");
  if (!p.recheck && (isAuction(String(p.caption || "")) || isAuctionHouse(String(p.chat_title || "")))) return done("auction, not a fixed price");   // before any AI cost
  // test hook: photos already in our storage can be named instead of uploaded
  const fromUrls: string[] = [];
  for (const u of (Array.isArray(p.image_urls) ? p.image_urls : []).slice(0, 4)) if (String(u).startsWith(`${URL_}/storage/v1/object/public/photos/`)) {
    const r = await fetch(String(u)); if (r.ok) { const buf = new Uint8Array(await r.arrayBuffer()); let t = ""; for (let i = 0; i < buf.length; i += 0x8000) t += String.fromCharCode(...buf.subarray(i, i + 0x8000)); fromUrls.push(btoa(t)); } }
  const images = [...(Array.isArray(p.images) ? p.images : []), ...fromUrls].filter((x: unknown) => typeof x === "string" && x.length > 1000).slice(0, 4) as string[];
  if (!images.length) return done("no photo");
  // Haiku only (cheap). A monthly spend cap (import_settings tg_budget, US$, default 1.5) stops reading until next month; nothing is marked seen so those posts are read later.
  const model = "claude-haiku-5-5";
  if (!p.dry) {
    const budget = +String((await admin.from("import_settings").select("value").eq("key", "tg_budget").maybeSingle()).data?.value ?? "1.5").replace(/"/g, "") || 1.5;
    const m0 = new Date(); m0.setUTCDate(1); m0.setUTCHours(0, 0, 0, 0);
    // every page of the month: one request stops at 1,000 posts, which kept the total under the cap however much was really spent
    const rows = await allRows((a, z) => admin.from("tg_seen").select("in_tok,out_tok,gate_tok").gte("at", m0.toISOString()).not("in_tok", "is", null).order("chat_id").order("msg_id").range(a, z));
    const spent = rows.reduce((t, r) => t + ((+r.in_tok || 0) * 0.1 + (+r.out_tok || 0) * 0.5 + (+r.gate_tok || 0) * 0.15) / 1e6, 0);
    if (spent >= budget) return { verdict: `monthly AI budget reached (US$${spent.toFixed(2)})`, budget: true };
  }
  if (!p.dry && !p.recheck) { const g = await gate(images, String(p.caption || "")); use.gate_tok = g.tok; if (!g.ok) return done("not a sale post (quick check)"); }
  // what the admin said about earlier listings they reviewed (review_feedback): a few recent corrections go into the prompt
  const { data: fb } = await admin.from("review_feedback").select("verdict,card_name,price,reason").eq("source", "tgphoto").not("reason", "is", null).order("at", { ascending: false }).limit(10);
  const lessons = fb?.length ? `\nCorrections from the site admin about earlier posts (apply them): ${fb.map(f => `${f.verdict === "approve" ? "accepted" : "rejected"} ${clean(f.card_name, 40)} S$${f.price}: ${clean(f.reason, 160)}`).join("; ")}.` : "";
  const ai = await readPost(images, String(p.caption || ""), model, lessons);
  use = { ...use, model, in_tok: ai.usage.in, out_tok: ai.usage.out };
  if (p.dry) return { model, usage: ai.usage, is_sale: ai.is_sale, visible_cards: ai.visible_cards, cards: (ai.cards || []).map(c => `p${c.photo} ${c.slab} | ${c.where} | ${c.card_name} ${c.number || ""} | $${c.price} | ${c.crossed_out ? "CROSSED" : "ok"} | ${c.confidence}`) };
  if (p.recheck) {   // the seller edited the post: any card of ours that now shows crossed out / SOLD at the same price is marked sold
    const mine = fromPost(await activeTg(), chat, msg);
    const gone = (mine || []).filter(l => (ai.cards || []).some(c => c.crossed_out && +c.price === +l.price && (String(c.card_name).toLowerCase().includes(String(l.card_name).toLowerCase().split(" ")[0]) || String(l.card_name).toLowerCase().includes(String(c.card_name).toLowerCase().split(" ")[0]))));
    if (gone.length) await admin.from("listings").update({ status: "sold", sold_reason: "struck_out", sold_note: "Crossed out in the edited Telegram post" }).in("id", gone.map(l => l.id));
    return done(`rechecked: ${gone.length} marked sold`);
  }
  if (!ai.is_sale) return done("not a sale post");
  const cards = Array.isArray(ai.cards) ? ai.cards : [];
  const sold = cards.filter(c => c.crossed_out).length;
  const isSlab = (c: Record<string, any>) => c.slab === "yes" || !!clean(c.graded, 20);   // graded slabs are not listed
  const slabs = cards.filter(c => !c.crossed_out && isSlab(c)).length;
  // grounding: no two cards in the same spot, and no more cards than the AI counted in the photo (the least sure ones go first)
  const spots = new Set<string>();
  let keep = cards.filter(c => !c.crossed_out && !isSlab(c) && +c.price > 0 && +c.price <= MAX_PRICE && +c.confidence >= MIN_CONF && clean(c.card_name, 120) && clean(c.where, 80))
    .filter(c => { const k = clean(c.where, 80).toLowerCase(); if (spots.has(k)) return false; spots.add(k); return true; });
  const seenCount = Math.max(+ai.visible_cards || 0, 0);
  if (seenCount && keep.length + sold + slabs > seenCount) keep = [...keep].sort((a, b) => +b.confidence - +a.confidence).slice(0, Math.max(seenCount - sold - slabs, 0));
  keep = keep.slice(0, MAX_CARDS);
  const unsure = cards.length - sold - slabs - keep.length;
  // posted again: cards we already have follow the newest post, so deleting the old copy doesn't take them down.
  // Every card seen in the photo counts here, even one we weren't sure enough of to list for the first time.
  const again = repostedIn(await activeTg(), user, chat, msg, cards.filter(c => !c.crossed_out && !isSlab(c) && +c.price > 0));
  for (let i = 0; i < again.length; i += 100) { const { error } = await admin.from("listings").update({ post_url: urlOf(chat, msg) }).in("id", again.slice(i, i + 100)); if (error) throw new Error(error.message); }
  if (!keep.length) return done(`0 listed (${sold} sold, ${slabs} slabs skipped, ${unsure} unsure)`);
  // photos: copy the post's photos to our storage once
  const photos: string[] = [];
  const idx = (c: Record<string, any>) => { const n = Math.round(+c.photo); return n >= 1 && n <= images.length ? n - 1 : -1; };
  const used = new Set(keep.map(idx).filter(i => i >= 0));
  if (!used.size) used.add(0);
  for (const [i, d] of images.entries()) {
    if (!used.has(i)) { photos.push(""); continue; }
    const path = `tgphoto/${user.toLowerCase()}/${chat}-${msg}-${i}.jpg`;
    const { error } = await admin.storage.from("photos").upload(path, b64bytes(d), { contentType: "image/jpeg", upsert: true });
    photos.push(error ? "" : admin.storage.from("photos").getPublicUrl(path).data.publicUrl);
  }
  if (!photos.some(Boolean)) return done("couldn't store the photo");
  const seller = await posterAccount(user), rows: Record<string, unknown>[] = [], seen = new Map<string, number>();
  // what this poster already has live, to skip a card posted again at the same price
  const live = await allRows((a, z) => admin.from("listings").select("card_name,card_number,price").eq("seller_id", seller).eq("source", "tgphoto").eq("status", "active").order("id").range(a, z));
  const listed = (name: unknown, number: unknown, price: number) => live.some(l => +l.price === price && sameCard({ name: l.card_name, number: l.card_number }, { name: String(name ?? ""), number }));
  for (const c of keep) {
    const k = `${String(c.card_name).toLowerCase()}|${String(c.number || "")}|${+c.price}`;
    if (seen.has(k)) { (rows[seen.get(k)!] as { qty: number }).qty++; continue; }
    if (listed(c.card_name, c.number, +c.price)) continue;
    const own = photos[idx(c) >= 0 ? idx(c) : 0] || photos.find(Boolean)!, m = await match(c), reg = String(m?.regulationMark || "").slice(0, 1), cond = ["NM", "LP", "MP", "HP", "DMG"].includes(String(c.condition)) ? c.condition : "UNK";
    if (m && listed(m.name, m.number || c.number, +c.price)) continue;   // stored under the database name, not the one read off the photo
    const code = String(m?.set_code || "");
    seen.set(k, rows.length);
    rows.push({ seller_id: seller, card_name: clean(m?.name || c.card_name, 120), set_name: clean(m?.set_name || setHint(c.set_hint), 80) || null, set_code: /^[A-Za-z0-9.-]{1,12}$/.test(code) ? code : null,
      card_number: clean(m?.number || c.number, 16) || null, ext_card_id: m ? clean(m.id, 40) : null, lang: ["EN", "JP", "CN", "KR", "OTHER"].includes(String(c.lang)) ? c.lang : "EN",
      condition: cond, variant: clean(c.variant || "Normal", 30) || "Normal", price: +c.price, qty: 1, supertype: ["Pokémon", "Trainer", "Energy"].includes(String(m?.supertype)) ? m.supertype : null,
      regulation_mark: /^[A-Z]$/.test(reg) ? reg : null, playable: STANDARD.includes(reg), image_url: m?.image || own, photos: [own],
      notes: `${cond === "UNK" ? "Condition not stated by the seller · " : ""}From a Telegram group post, price as written ${c.price_from === "caption" ? "in the post" : "on the photo"} · message @${user} to buy`.slice(0, 300),
      ...(c.slab === "unsure" ? { review_state: "held", mod_hold: true, review_reason: "Might be a graded slab - check the photo" } : !m && !(setHint(c.set_hint) && clean(c.number, 16)) && +c.confidence < 0.9 ? { review_state: "held", mod_hold: true, review_reason: "No set or card number - check the photo" } : { review_state: "ok", review_reason: null, mod_hold: false }), source: "tgphoto", source_url: null, source_name: `@${user}` });
  }
  if (!rows.length) return done("0 new (already listed)");
  const { error } = await admin.from("listings").insert(rows);
  if (error) throw new Error(error.message);
  const v = `listed ${rows.length} (${sold} sold, ${slabs} slabs skipped, ${unsure} unsure)`;
  await admin.from("agent_log").insert({ actor: "importer", kind: "import", action: "import_run", summary: `Telegram group "${clean(p.chat_title, 60)}": listed ${rows.length} card${rows.length === 1 ? "" : "s"} from @${user}'s photo post (${sold} crossed out, ${slabs} slabs skipped, ${unsure} unsure). They stay up until sold or deleted; @${user} can remove them with /remove on the bot.` });
  return done(v);
}

Deno.serve(async (req) => {
  if (!(await authed(req))) return json({ error: "no" }, 401);
  const b = await req.json().catch(() => ({}));
  try {
    if (Array.isArray(b.check)) {
      const by = new Map<number, number[]>(); for (const x of b.check) { const c = +x.c, m = +x.m; if (c && m) by.set(c, [...(by.get(c) || []), m]); }
      const fresh: { c: number; m: number }[] = [];
      for (const [c, ms] of by) for (let i = 0; i < ms.length; i += 100) {
        const part = ms.slice(i, i + 100), { data, error } = await admin.from("tg_seen").select("msg_id").eq("chat_id", c).in("msg_id", part);
        if (error) throw new Error(error.message); const have = new Set((data || []).map(x => +x.msg_id)); for (const m of part) if (!have.has(m)) fresh.push({ c, m });
      }
      return json({ fresh });
    }
    if (b.live) {   // the Telegram posts our active listings came from, with when we last read them (photo posts only: an edited one is read again by AI, a text list is not)
      const ids = new Map<string, { c: number; m: number }>(), pics = new Set<string>();
      for (const l of await activeTg()) { const p = postOf(l); if (p) { ids.set(`${p.c}:${p.m}`, p); if (isPhotoPost(l)) pics.add(`${p.c}:${p.m}`); } }
      // ask for 100 posts at a time per chat: one request per post ran the function out of time once there were hundreds
      const by = new Map<number, number[]>(); for (const v of ids.values()) by.set(v.c, [...(by.get(v.c) || []), v.m]);
      const at = new Map<string, string>();
      for (const [c, ms] of by) for (let i = 0; i < ms.length; i += 100) {
        const { data, error } = await admin.from("tg_seen").select("msg_id,at").eq("chat_id", c).in("msg_id", ms.slice(i, i + 100));
        if (error) throw new Error(error.message);
        for (const t of data || []) at.set(`${c}:${t.msg_id}`, t.at);
      }
      const out = [...ids.values()].map(v => ({ ...v, at: pics.has(`${v.c}:${v.m}`) && at.get(`${v.c}:${v.m}`) || "" }));
      return json({ live: out });
    }
    if (Array.isArray(b.gone)) {   // posts the seller deleted in Telegram: their listings come down
      let n = 0, moved = 0;
      const rows = await activeTg();   // read once, not once per deleted post
      const gone = new Set<string>(b.gone.map((x: { c: unknown; m: unknown }) => `${+x.c!}:${+x.m!}`)), lists: List[] = [];
      if (rows.some(l => { const p = postOf(l); return p && !isPhotoPost(l) && gone.has(`${p.c}:${p.m}`); })) for (let from = 0; ; from += 1000) {
        const { data, error } = await admin.from("import_settings").select("key,value").like("key", "textlist_text_%").order("key").range(from, from + 999);
        if (error) throw new Error(error.message);   // without the lists we can't tell a bumped list from a deleted one: take nothing down this time
        lists.push(...(data || [])); if ((data || []).length < 1000) break;
      }
      for (const x of b.gone.slice(0, 200)) {
        const c = +x.c, m = +x.m, ids: number[] = [], to = new Map<number, number[]>();
        for (const l of fromPost(rows, c, m)) { const nx = isPhotoPost(l) ? null : newerList(l, c, m, lists, gone);
          // the newer list may already have its own listing of this card (at a new price): then the old one comes down
          const again = nx && fromPost(rows, c, nx).some(r => r.card_name === l.card_name && r.card_number === l.card_number && r.variant === l.variant);
          if (nx && !again) to.set(nx, [...(to.get(nx) || []), l.id]); else ids.push(l.id); }
        for (const [nx, some] of to) { const { error } = await admin.from("listings").update({ post_url: urlOf(c, nx) }).in("id", some); if (error) throw new Error(error.message); moved += some.length; }
        if (ids.length) { const { error } = await admin.from("listings").update({ status: "sold" }).in("id", ids); if (error) throw new Error(error.message); n += ids.length; }
      }
      if (n) await admin.from("agent_log").insert({ actor: "importer", kind: "import", action: "import_run", summary: `Telegram: ${n} listing${n === 1 ? "" : "s"} taken down because the seller deleted the post.` });
      return json({ removed: n, moved });   // moved: still in a newer copy of the seller's list
    }
    if (b.post) return json(await handlePost(b.post));
    if (b.done) {
      const d = b.done; await admin.from("agent_log").insert({ actor: "importer", kind: "import", action: "import_run", summary: `Read ${+d.groups || 0} Telegram group${+d.groups === 1 ? "" : "s"}: ${+d.new || 0} new photo post${+d.new === 1 ? "" : "s"}, ${+d.listed || 0} listed${d.errors ? `, ${+d.errors} errors` : ""}` });
      return json({ ok: true });
    }
    return json({ error: "nothing to do" }, 400);
  } catch (e) {
    await admin.from("agent_log").insert({ actor: "importer", kind: "error", action: "error", summary: `Telegram photo reader failed: ${String((e as Error).message || e).slice(0, 200)}` });
    return json({ error: String((e as Error).message || e) }, 500);
  }
});
