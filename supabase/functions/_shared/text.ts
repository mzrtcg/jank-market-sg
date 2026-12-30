// Small text and paging helpers shared by the importers and bots. No imports, so tests/shared-text.test.mjs can run them in Node.

// Read every row: one request returns at most 1,000 however high .limit() is set, so a long table has to be read in pages.
// `page` must apply a stable .order(...) or rows can repeat or go missing between pages.
// deno-lint-ignore no-explicit-any
export async function allRows(page: (from: number, to: number) => PromiseLike<{ data: any[] | null; error: { message: string } | null }>, max = 50000): Promise<any[]> {
  const out: any[] = [];
  for (let from = 0; from < max; from += 1000) {
    const { data, error } = await page(from, from + 999);
    if (error) throw new Error(error.message);
    out.push(...(data || []));
    if ((data || []).length < 1000) break;
  }
  return out;
}

// For .ilike() used as "equals, any case": _ and % are wildcards there, and many usernames have an underscore.
export const likeExact = (s: string) => String(s).replace(/[\\%_]/g, "\\$&");

// "free to claim" / "giveaway" / "$0" posts are listed at S$0, which the site shows as "Free to claim" (owner's rule, 19 Dec 2026).
// "free mailing" / "free postage" alone doesn't count.
const FREE_WORDS = /free\s*(?:to\s*)?claim|\bgiv(?:e|ing)\s*away\b/i;
export const isFree = (t: string) => FREE_WORDS.test(t || "") || /(?:S?\$)\s*0(?:\.0+)?(?![\d.])/i.test(t || "");
const AMOUNT = "S?\\$\\s*(\\d{1,3}(?:,\\d{3})+(?!\\d)|\\d+)(\\.\\d{1,2})?";
// the spend a free card asks for ("free to claim with any $5 purchase", "min spend $10") is not the card's price
const SPEND = new RegExp(`(?:${AMOUNT}\\s*(?:\\+|and (?:above|up)|or (?:more|above)|worth of)?\\s*(?:min(?:imum)?\\s*)?(?:purchases?|orders?|spend(?:ing)?)\\b)|(?:\\b(?:spend(?:ing)?|purchases?|orders?|buy)\\s*(?:of|over|above|min(?:imum)?|at least)?\\s*${AMOUNT})`, "gi");
export function priceOf(t: string): number | null {
  const s = FREE_WORDS.test(t || "") ? String(t).replace(SPEND, " ") : String(t || "");
  const m = s.match(new RegExp(AMOUNT, "i"));
  return m ? +(m[1].replace(/,/g, "") + (m[2] || "")) : isFree(t) ? 0 : null;
}

// Auction posts ("SB FREE", "min increments of $0.50", "+3mins antisnipe") are not fixed-price sales: the first amount in them is a
// starting bid or a bid step. No importer lists them (owner's report, 26 Dec 2026). Words a plain claim sale also uses
// ("starting from $0.50", "RP", an end date) don't count on their own.
const AUCTION = [
  /\bstart(?:ing|s)?\s+bet\b/i,
  /\banti[\s-]*snip(?:e[ds]?|ing)?\b/i,
  /\bmin(?:imum)?\.?\s*(?:bid\s*)?(?:inc|incr|increments?|increase)\b/i,
  /\bbid\s*(?:increments?|steps?)\b/i,
  /\b(?:start(?:ing|s)?|current|highest|winning|opening)\s+(?:valid\s+)?bid(?:s|der)?\b/i,
  /\b(?:place|post)\s+(?:your|ur)\s+bids?\b/i,
  /\bS\.?B\.?\s*[:=\u2013-]?\s*(?:free\b|s?\$\s*\d)/i,                 // SB = starting bid: "SB FREE", "SB: S$1"
  /\bauction\s*(?:ends?|ending|closes?|closing|starts?|rules?|#\s*\d)|#auction/i,
  /(?:^|\n)[^a-z0-9\n]*(?:(?:live|mini)\s+)?auction[^a-z0-9\n]*(?=\n|$)/i,   // a heading line that only says Auction
];
export const isAuction = (t: string) => AUCTION.some(re => re.test(t || ""));
// A group that is an auction house: its lot photos carry the current bid, often with no caption saying so.
export const isAuctionHouse = (title: string) => /\bauction\s*(?:house|room)\b/i.test(title || "");

// Was the price crossed out in a Telegram post (its HTML)? A new price next to the crossed-out one is a price cut, not a sale.
export function struckOut(html: string): boolean {
  const cur = /\$|&#0?36;/;
  let struck = false;
  const rest = html.replace(/<(s|del|strike)>([\s\S]*?)<\/\1>/gi, (_, _t, inner) => { if (cur.test(inner)) struck = true; return " "; });
  if (!struck) return false;
  const still = rest.split(/<br\s*\/?>|\n/i).filter(l => !/\b(?:mail(?:ing)?|post(?:age)?|deliver(?:y)?|ship(?:ping)?|courier)\b/i.test(l)).join("\n");
  return !/(?:\$|&#0?36;)\s*\d/.test(still);
}

// Alert words the way the site's own search makes them (searchQuery in index.html), so "raikou 025" and "raikou jp" can match.
const LANG_WORDS: Record<string, string> = { jp: "JP", jpn: "JP", japanese: "JP", en: "EN", eng: "EN", english: "EN", cn: "CN", chinese: "CN", kr: "KR", korean: "KR" };
export function alertWords(q: string): { words: string[]; lang: string | null } {
  let lang: string | null = null;
  const words = String(q || "").replace(/★/g, " star ").replace(/(\d+)\s*\/\s*\d+/g, "$1").toLowerCase().replace(/é/g, "e").replace(/[^a-z0-9]+/g, " ").trim().split(" ")
    .filter(w => { if (LANG_WORDS[w]) { lang ??= LANG_WORDS[w]; return false; } return !!w; })
    .flatMap(w => w === "goldstar" ? ["gold", "star"] : [w.replace(/^0+(?=\d)/, "")]);
  return { words: [...new Set(words)].slice(0, 8), lang };
}

// Is a card we are about to list the one already listed at the same price? Names may differ by how much was written
// ("Ralts" / "Ralts (1st Ed Holo)"), but a different card number, or a V / VMAX / VSTAR on one side only, is another card.
const cardNum = (n: unknown) => String(n ?? "").split("/")[0].trim().toLowerCase().replace(/^0+(?=\d)/, "");
const KIND = /\b(vmax|vstar|v-?union|v|break|lv\.?\s?x)\b/gi;
const kinds = (s: string) => (s.match(KIND) || []).map(x => x.toLowerCase().replace(/[^a-z]/g, "")).sort().join();
const bare = (s: string) => s.toLowerCase().replace(/\b(hisuian|ex|gx)\b/g, "").replace(/[^a-z0-9\u3040-\u30ff\u4e00-\u9fff]/g, "");
export function sameCard(a: { name: string; number?: unknown }, b: { name: string; number?: unknown }): boolean {
  const na = cardNum(a.number), nb = cardNum(b.number);
  if (na && nb && na !== nb) return false;
  if (kinds(a.name) !== kinds(b.name)) return false;
  const x = bare(a.name), y = bare(b.name);
  return !!x && (x === y || (Math.min(x.length, y.length) >= 4 && (x.startsWith(y) || y.startsWith(x))));
}

// The top price in an alert ("charizard ex under $1,200", "umbreon <50"), and the text without it.
const TOP_PRICE = /(?:\b(?:under|below|max|less than|up to|at most)|<=?|≤)\s*(?:s?\$)?\s*(\d{1,3}(?:,\d{3})+(?!\d)|\d+)(\.\d+)?/i;
export function alertPrice(q: string): { max: number | null; rest: string } {
  const m = TOP_PRICE.exec(q);
  return m ? { max: +(m[1].replace(/,/g, "") + (m[2] || "")), rest: q.replace(m[0], " ") } : { max: null, rest: q };
}
