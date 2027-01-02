// Reading auction posts: when bidding ends, and what it ended on. Auctions are never listed on the site; their final bids are
// kept as price history (table auction_posts). No imports, so tests/auction.test.mjs can run it in Node.

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const SGT = 8 * 36e5;
const money = (s: string) => +s.replace(/,/g, "");
const AMT = "(?:S?\\$\\s*)?(\\d{1,3}(?:,\\d{3})+|\\d+)(\\.\\d{1,2})?";
const labelled = (text: string, label: string) => { const m = text.match(new RegExp(`(?:${label})\\s*[:=\u2013-]?\\s*(?:(?:S?\\$\\s*)?(free)\\b|${AMT})`, "i")); return !m ? null : m[1] ? 0 : money(m[2] + (m[3] || "")); };

// "Sunday, 03 Jan @ 22:01", "25th Dec 9pm", "25 Dec 2026, 8:30PM" - on a line that says when it ends. Singapore time.
export function endsAt(text: string, postedAt: string): string | null {
  const posted = Date.parse(postedAt) || Date.now();
  for (const line of String(text || "").split("\n")) {
    if (!/\b(?:end(?:s|ing)?|clos(?:es|ing))\b/i.test(line)) continue;
    const d = line.match(/\b(\d{1,2})(?:st|nd|rd|th)?\s*(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?(?:\s*,?\s*(20\d\d))?/i);
    if (!d) continue;
    const rest = line.slice(d.index! + d[0].length).replace(/\([^)]*\)/g, " ");
    const t = rest.match(/\b(\d{1,2})(?:[:.](\d\d))?\s*([ap])\.?m\b/i) || rest.match(/\b([01]?\d|2[0-3])[:.]?([0-5]\d)\s*(?:h|hrs?)?(?![\d%])/i);
    if (!t) continue;
    let h = +t[1]; const min = +(t[2] || 0);
    if (t[3]) h = (h % 12) + (t[3].toLowerCase() === "p" ? 12 : 0);
    const month = MONTHS.indexOf(d[2].toLowerCase()), day = +d[1];
    let year = d[3] ? +d[3] : new Date(posted + SGT).getUTCFullYear();
    let at = Date.UTC(year, month, day, h, min) - SGT;
    if (!d[3] && at < posted - 2 * 864e5) at = Date.UTC(++year, month, day, h, min) - SGT;   // posted in Dec, ends in Jan
    return new Date(at).toISOString();
  }
  return null;
}

// "5-min Anti-Snipe", "+3mins antisnipe", "anti snipe: 5 min"
export function snipeMins(text: string): number {
  const t = String(text || "");
  const m = t.match(/(\d{1,2})[\s-]*min(?:ute)?s?\.?[\s-]*anti[\s-]*snip/i) || t.match(/anti[\s-]*snip\w*\D{0,12}?(\d{1,2})[\s-]*min/i);
  return m ? Math.min(30, +m[1]) : 0;
}

const GRADE = /\b(PSA|BGS|CGC|TAG|ACE|SGC)\s*(10|[1-9](?:\.5)?)\b/i;
export type Auction = { title: string; grade: string; startBid: number | null; currentBid: number | null; endsAt: string | null; snipe: number };
export function parseAuction(text: string, postedAt: string): Auction {
  const t = String(text || "");
  const grade = t.match(GRADE);
  // a round-up of "current bids" for many cards is not an auction of its own
  const roundUp = /\bcurrent\s+bids\b/i.test(t) && (t.match(/^.+:\s*\$[\d.-]/gm)?.length ?? 0) > 1;
  // the card is named on the first line that isn't a heading, a price or a rule
  const line = t.split("\n").map(l => l.replace(/^[^\p{L}\p{N}]+/u, "").trim())
    .find(l => /\p{L}/u.test(l) && !/^(?:(?:live |mini )?auction\b|SB\b|S\.B|start|current|bid|min|end|clos|rules?\b|no rp\b|BIN\b|BO\b|RP\b)/i.test(l)) || "";
  const title = roundUp ? "" : line.replace(/^\d{1,3}\s*[.)\]]\s*/, "").replace(new RegExp(`\\s*[-\u2013|(\\[]*\\s*${GRADE.source}\\s*[)\\]]*`, "i"), "").trim().slice(0, 120);
  return { title, grade: grade ? `${grade[1].toUpperCase()} ${grade[2]}` : "",
    startBid: labelled(t, "\\bSB\\b|\\bS\\.B\\.?|start(?:ing)?\\s*b(?:id|et)"), currentBid: labelled(t, "(?:current|highest|winning|final)\\s*bid"),
    endsAt: endsAt(t, postedAt), snipe: snipeMins(t) };
}

// A comment is a bid only when it is just a number ("18.5", "$20", "bid 25") or "sb" (I bid the starting bid):
// chat like "pm 5 min" never counts.
export function bidOf(text: string, startBid: number | null = null): number | null {
  if (/^sb\s*[!.]*$/i.test(String(text || "").trim())) return startBid || null;
  const m = String(text || "").trim().match(new RegExp(`^(?:bid\\s*)?${AMT}\\s*(?:sgd)?\\s*[!.]*$`, "i"));
  return m ? money(m[1] + (m[2] || "")) : null;
}

export type Comment = { who: string; text: string; at: string; seller?: boolean };
export type Result = { state: "open" | "ended" | "no_bids" | "unclear"; price: number | null; bids: number; confirmed: boolean; end: string };
// What the auction ended on. Bids are walked in time order: a higher bid inside the anti-snipe window pushes the end back, and
// anything after the end doesn't count. The price the seller wrote into the post wins; comments fill in when the post has none
// (or is a little behind them).
export function finalBid(a: Auction & { endsAt: string }, comments: Comment[], now = Date.now(), nobody = false): Result {
  let end = Date.parse(a.endsAt), top = 0, bids = 0;
  const sorted = [...comments].sort((x, y) => Date.parse(x.at) - Date.parse(y.at));
  for (const c of sorted) {
    const at = Date.parse(c.at), n = bidOf(c.text, a.startBid);
    if (c.seller || n === null || !at || at > end + 59_000 || n <= top || n < (a.startBid ?? 0)) continue;   // +59s: "ends 9pm" includes the 9:00 minute
    top = n; bids++;
    if (a.snipe && end - at < a.snipe * 6e4) end = at + a.snipe * 6e4;
  }
  const confirmed = sorted.some(c => c.seller && Date.parse(c.at) >= end - 6e4 && /\b(yours|confirm(?:ed)?|sold|congrat\w*)\b/i.test(c.text));
  const out = (state: Result["state"], price: number | null): Result => ({ state, price, bids, confirmed, end: new Date(end).toISOString() });
  if (now < end) return out("open", null);
  const posted = a.currentBid;
  // a post still showing the starting bid with nobody bidding is not a sale
  if (posted && posted > 0 && (bids > 0 || posted > (a.startBid ?? 0))) return out("ended", top > posted && top <= posted * 1.5 ? top : posted);
  if (top > 0) return out("ended", top);
  // comments that never loaded (no times, or none at all) can't prove nobody bid
  return out(nobody || (comments.length && comments.every(c => Date.parse(c.at))) ? "no_bids" : "unclear", null);
}
