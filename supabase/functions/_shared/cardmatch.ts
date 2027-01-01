// One card lookup for all three importers: Telegram claims channels (tgsync), Telegram buy/sell groups (tgphoto)
// and Carousell / the Sell form (cardread, which the Carousell scout calls). Fix a matching problem here once and all three get it.
// English cards: pokemontcg.io, then TCGdex when it's down or has nothing. Japanese: Limitless via cardsrc. Chinese: tcgcollector via cardsrc.
// Every match is a flat object: { id, name, number, set_name, set_code, image, supertype, regulationMark, rarity?, via? }.
import { fixJpName, parseJp, hasSpecies } from "./jpnames.ts";
const URL_ = Deno.env.get("SUPABASE_URL")!;
const DEX = "https://api.tcgdex.net/v2/en";
const SUP: Record<string, string> = { Pokemon: "Pokémon", Trainer: "Trainer", Energy: "Energy" };
const lc = (x: unknown) => String(x ?? "").trim().toLowerCase();
const bareNum = (x: unknown) => String(x ?? "").split("/")[0].trim().replace(/^0+(?=\d)/, "").toLowerCase();
// What a photo reader may write as a set name: a plain name or code. Its notes, guesses and either/or answers are dropped.
// Same rule as setLabel in public/index.html (tests/labels.test.mjs checks they agree).
export function setHint(name: unknown) {
  const t = String(name ?? "").replace(/\s+/g, " ").trim()
    .replace(/\s*\(([^()]*)(\)?)$/, (all, inside, closed) => closed && inside.length <= 24 && !/[\/,;?]|japan|chinese|\bera\b|series/i.test(inside) ? all : "").trim();
  return t.length > 60 || /[?;]|\s\/\s|promo\/set|\bno\. ?\d|\b(?:maybe|probably|possibly|likely|unknown|unclear|unsure|appears|looks like|equivalent|copyright|illus|holo from|with the|era|style)\b/i.test(t) ? "" : t;
}
const ptcgFlat = (b: any) => ({ id: b.id, name: b.name, number: b.number, set_name: b.set?.name || "", set_code: b.set?.ptcgoCode || "", image: b.images?.small || "",
  supertype: b.supertype, regulationMark: b.regulationMark || null, rarity: b.rarity || "" });
const dexFlat = (b: any) => ({ id: b.id, name: b.name, number: String(b.localId).replace(/^0+(?=\d)/, ""), set_name: b.set?.name || "", set_code: "",
  image: b.image ? `${b.image}/low.webp` : "", supertype: SUP[b.category] || b.category || null, regulationMark: b.regulationMark || null, rarity: b.rarity || "", via: "tcgdex" });
// ---- 30th Celebration: Classic Collection ----
// These reprints keep the old card's name and number; what tells them apart is the 30th anniversary Pikachu stamp on the art.
// The stamp alone isn't enough: the new 30th Celebration cards (153/128 and so on) carry it too. So all three must agree:
// the reader saw a stamp, the name and number are one of the 30 reprints, and the number isn't out of 128 (the new set).
// The small digits are often misread (a real "30" read as "25"), so either counts, except for Charizard 4: it is the one card
// that was also reprinted for the 25th anniversary, so there the reader must have seen "30".
// The reader field that reports the stamp, shared by all three importers:
export const STAMP_FIELD = { type: "string", enum: ["30", "25", ""], description: "Anniversary stamp: a yellow Pikachu head printed on top of the artwork with two large digits on its cheeks. '30' if the digits are 3 and 0, '25' if 2 and 5. Empty if the card has no such stamp. Report only what you can see on this card." };
const REPRINTS: [string, string][] = [["charizard", "4"], ["pikachu", "58"], ["misty", "18"], ["jigglypuff", "69"], ["sneasel", "25"], ["celebi", "106"], ["lugia", "149"],
  ["delcatty", "5"], ["tyranitar", "19"], ["metagross", "11"], ["scizor", "108"], ["uxie", "43"], ["palkia", "106"], ["crobat", "47"], ["gengar", "94"],
  ["darkrai", "99"], ["darkrai", "100"], ["n", "101"], ["rayquaza", "85"], ["genesect", "11"], ["gardevoir", "106"], ["greninja", "41"], ["solgaleo", "89"],
  ["buzzwole", "57"], ["zekrom", "33"], ["zacian", "138"], ["raikou", "50"], ["mew", "114"], ["arceus", "123"], ["magikarp", "203"]];
export function reprint30(c: Record<string, any>) {
  const [num, total] = String(c.number ?? "").split("/").map(x => x.trim().replace(/^0+(?=\d)/, ""));
  if ((c.stamp !== "30" && c.stamp !== "25") || !num || total === "128") return null;
  const name = String(c.card_name || "").replace(/\s+/g, " ").trim(), words = name.toLowerCase().split(/[^a-z]+/);
  const hit = REPRINTS.find(([who, n]) => n === num && words.includes(who));
  if (!hit || (hit[0] === "charizard" && c.stamp !== "30")) return null;
  return { id: "", name, number: num, set_name: "30th Celebration: Classic Collection", set_code: "30C", image: "", supertype: null, regulationMark: null, via: "30th stamp" };
}
// confirm an AI reading against the card databases (English cards): name + number -> exact set.
// pokemontcg.io first; TCGdex when it's down or has nothing.
export async function matchCard(out: Record<string, unknown>) {
  delete out.match; delete out.candidates;
  fixJpName(out);
  const cc = reprint30(out);
  if (cc) { out.match = cc; out.variant = "Holo"; return out; }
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
      if (best) { out.match = ptcgFlat(best); return out; }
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
    if (best) out.match = dexFlat(best);
    else if (full.length) out.candidates = full.map(c => ({ id: c.id, set_name: c.set?.name || "", set_code: "" }));
  } catch { /* keep the AI reading */ }
  return out;
}
// ---- the seller's caption often names the set even when the photo's number can't be read ----
// "[21] Roserade TG\n(SWSH Lost Origin)", "[26] Hisuian Samurott V GG\n(SWSH Crown Zenith)", "Giratina V #185 Lost Origin".
// "[21]" is the seller's post index and "#26" alone (no set) is usually their stock number, so neither is used as a card number.
const SUBSET: Record<string, string> = { TG: "Trainer Gallery", GG: "Galarian Gallery" };
export function captionCard(caption: string) {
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
// TCGdex's set list, fetched once per run
let DEXSETS: Promise<{ id: string; name: string }[]> | null = null;
const dexSets = () => DEXSETS ??= fetch(`${DEX}/sets`, { signal: AbortSignal.timeout(8000) }).then(r => r.ok ? r.json() : []).catch(() => { DEXSETS = null; return []; });
// every print of this name in this set (a set name, or a set code like PAL); tag TG / GG = that subset; num narrows it down
export async function cardsInSet(name: string, set: string, tag = "", num = "") {
  name = name.replace(/["*\\]/g, "").trim(); set = set.replace(/["*\\]/g, "").trim(); if (!name || !set) return [];
  const full = SUBSET[tag] ? `${set} ${SUBSET[tag]}` : set, code = /^[A-Za-z0-9.-]{2,6}$/.test(set) && /\d|^[A-Z]{3}$/.test(set) ? set : "";
  const inSet = (x: { set_name: string; set_code: string }) => lc(x.set_name) === lc(full) || (!!code && lc(x.set_code) === lc(code));
  const narrow = (xs: any[]) => xs.filter(inSet).filter(x => !SUBSET[tag] || String(x.number).toUpperCase().startsWith(tag)).filter(x => !num || bareNum(x.number) === bareNum(num));
  try {
    const q = encodeURIComponent(`name:"${name}" ${code ? `set.ptcgoCode:${code}` : `set.name:"${full}"`}`);
    const r = await fetch(`https://api.pokemontcg.io/v2/cards?q=${q}&pageSize=30&select=id,name,number,rarity,set,images,supertype,regulationMark`, { signal: AbortSignal.timeout(8000) });
    if (r.ok) { const pool = narrow(((await r.json())?.data || []).map(ptcgFlat)); if (pool.length) return pool; }
  } catch { /* down - try TCGdex */ }
  try {
    const want = [lc(full), lc(set)], sets = (await dexSets()).filter(s => want.includes(lc(s.name)) || (!!code && lc(s.id) === lc(code)));
    if (!sets.length) return [];
    const r = await fetch(`${DEX}/cards?name=eq:${encodeURIComponent(name)}`, { signal: AbortSignal.timeout(8000) }); if (!r.ok) return [];
    const briefs = ((await r.json()) || []).filter((b: { id: string; localId: string }) => sets.some(s => String(b.id).startsWith(`${s.id}-`))
      && (!SUBSET[tag] || String(b.localId).toUpperCase().startsWith(tag)) && (!num || bareNum(b.localId) === bareNum(num)));
    const full2 = await Promise.all(briefs.slice(0, 8).map((b: { id: string }) => fetch(`${DEX}/cards/${encodeURIComponent(b.id)}`, { signal: AbortSignal.timeout(8000) }).then(x => x.ok ? x.json() : null).catch(() => null)));
    return full2.filter(Boolean).map(dexFlat);
  } catch { return []; }
}
// several prints fit: "AA" takes the later one (SWSH alt arts are numbered right after the full art); "lowest" takes the regular print
const numOf = (x: { number: string }) => parseInt(String(x.number).replace(/\D/g, ""), 10) || 0;
function pickPrint(pool: any[], tag: string, fallback: "lowest" | "none") {
  if (tag === "AA" || tag === "FA") pool = pool.filter(x => /ultra|secret|special|illustration/i.test(x.rarity || ""));
  if (pool.length === 1) return pool[0];
  if (pool.length > 1 && tag === "AA") return { ...[...pool].sort((a, b) => numOf(b) - numOf(a))[0], note: "alt art: took the later print" };
  if (pool.length > 1 && fallback === "lowest") return [...pool].sort((a, b) => numOf(a) - numOf(b))[0];
  return null;
}
// name + the set the caption names -> one card. Used only after name + number found nothing.
export async function matchByCaption(out: Record<string, unknown>, caption: string) {
  if (out.match || ((out.lang || "EN") !== "EN")) return out;
  const c = captionCard(caption); if (!c.set) return out;
  const names = [...new Set([c.name, String(out.card_name || "")].map(x => x.replace(/["*\\]/g, "").trim()).filter(x => x && x.length < 60))];
  for (const name of names) {
    const pool = await cardsInSet(name, c.set, c.tag, c.num), best = pickPrint(pool, c.tag, "none");
    if (best) { out.match = { ...best, via: best.via ? `caption set, ${best.via}` : "caption set", from_caption: true }; delete out.candidates; return out; }
    if (pool.length) { out.candidates = pool.slice(0, 5).map(x => ({ id: x.id, set_name: `${x.set_name} ${x.number}`, set_code: x.set_code })); return out; }
  }
  return out;
}
// for readers that see many cards at once (tgphoto): name, number and set hint as read -> one card or null
export async function findCard(c: Record<string, any>) {
  const cc = reprint30(c);
  if (cc) return cc;
  if ((c.lang || "EN") !== "EN") return null;
  const name = String(c.card_name || "").replace(/["*\\]/g, "").trim(), hint = String(c.set_hint || "").trim(); if (!name) return null;
  if (bareNum(c.number)) { const o: Record<string, any> = { card_name: name, number: c.number, set_hint: hint, set_code: c.set_code, lang: "EN" }; await matchCard(o); if (o.match) return o.match; }
  return hint ? pickPrint(await cardsInSet(name, hint, "", bareNum(c.number)), "", "lowest") : null;
}
// Japanese cards: set code + number -> the card in Limitless' Japanese list (via our cached cardsrc proxy)
export const firstWord = (x: string) => x.toLowerCase().replace(/[^a-z0-9 ]/g, " ").trim().split(/\s+/)[0] || "";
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
    const jp = parseJp(c.name);
    if (jp && !hasSpecies(name, jp)) out.candidates = [{ id: m.id, set_name: `${set.name}: ${c.name}`, set_code: set.code }];   // the card at that number is another Pokemon
    else if (/[^\x00-\x7F]/.test(c.name)) out.match = { ...m, name, jp_name: c.name };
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
