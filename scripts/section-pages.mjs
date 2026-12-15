// Run at deploy (see .github/workflows/pages.yml, and netlify.toml for previews).
// Makes plain HTML copies of public/index.html that search engines can read without running the app:
//   - one per section (/sets/, /sell/, /deck/, /about/, /feedback/) with its own title, description, address and text
//   - /cards/ plus one page per busy set and per language, listing every live card with its price in SGD
//   - /card/<name>/: one small, fast page per card name on sale (what people type into Google), with price data for rich results
//   - /cheap-pokemon-cards/ and a where-to-buy guide, for the most common Singapore searches
// and writes sitemap.xml. The app itself is the same file; it opens the matching section from the address.
// If the database can't be reached, the section pages and sitemap are still written and the deploy goes on.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";

const BASE = "https://janksmarket.sg/";
const SET_PAGE_MIN = 8;   // a set gets its own page once it has this many live listings
const html = readFileSync("public/index.html", "utf8");
const esc = s => String(s ?? "").replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const slug = s => String(s).normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const today = new Date().toISOString().slice(0, 10);
const written = [""];

function write(path, { title, desc, body, data = {}, crumbs = [] }) {
  const url = BASE + path;
  const attrs = Object.entries(data).map(([k, v]) => ` data-${k}="${esc(v)}"`).join("");
  const ld = crumbs.length ? `<script type="application/ld+json">${JSON.stringify({
    "@context": "https://schema.org", "@type": "BreadcrumbList",
    itemListElement: [["Home", ""], ...crumbs].map(([name, p], i) => ({ "@type": "ListItem", position: i + 1, name, item: BASE + p })),
  }).replace(/</g, "\\u003c")}</script>\n` : "";
  const out = html
    .replace(/<title>[^<]*<\/title>/, () => `<title>${esc(title)}</title>`)
    .replace(/(<meta name="description" content=")[^"]*/, (_, a) => a + esc(desc))
    .replace(/(<link rel="canonical" href=")[^"]*/, (_, a) => a + url)
    .replace(/(<meta property="og:title" content=")[^"]*/, (_, a) => a + esc(title))
    .replace(/(<meta property="og:description" content=")[^"]*/, (_, a) => a + esc(desc))
    .replace(/(<meta property="og:url" content=")[^"]*/, (_, a) => a + url)
    .replace("</head>", () => ld + "</head>")
    .replace(/<div class="seo-static">[\s\S]*?<\/div><\/main>/, () => `<div class="seo-static"${attrs}>\n${body}\n</div></main>`);
  mkdirSync(`public/${path}`, { recursive: true });
  writeFileSync(`public/${path}index.html`, out);
  written.push(path);
}

const NAV = `<p><a href="/">Home</a> · <a href="/cards/">Cards for sale</a> · <a href="/sets/">Master set tracker</a> · <a href="/deck/">Deck checker</a> · <a href="/sell/">Sell for free</a> · <a href="/about/">About</a></p>`;

/* ---------- section pages ---------- */
const SECTIONS = {
  sets: ["Pokémon Master Set Tracker | Janks Market SG",
    "Track your Pokémon TCG master sets in English, Japanese and Chinese, and see which missing cards Singapore players are selling.",
    `<h1>Pokémon master set tracker</h1>
<p>Tick off the cards you own in any English, Japanese or Chinese Pokémon TCG set, including holos, reverse holos and secret rares. Import your collection from a spreadsheet or Dex CSV, and see which of your missing cards players in Singapore are selling right now.</p>`],
  sell: ["Sell Pokémon Cards in Singapore | Janks Market SG",
    "List your Pokémon TCG cards free in Singapore. Add photos and buyers message you directly. No fees.",
    `<h1>Sell your Pokémon cards in Singapore, free</h1>
<p>List cards one at a time with photos, or paste a whole binder, bulk list or spreadsheet and set prices as a percentage of TCGplayer market. There are no listing fees and no commission. Buyers message you on Telegram, WhatsApp or Carousell and you meet up or post the cards yourselves.</p>`],
  deck: ["Find Deck Cards from Singapore Sellers | Janks Market SG",
    "Paste a Pokémon TCG decklist and see which Singapore players have the cards you need.",
    `<h1>Find the cards for your deck in Singapore</h1>
<p>Paste a decklist from Pokémon TCG Live or Limitless. Janks Market SG finds which local players are selling each card, plans the cheapest buy or the fewest sellers, and writes one message per seller. For cards nobody has listed, it writes a want-to-buy post for local groups.</p>`],
  about: ["About Janks Market SG | Free Pokémon Card Marketplace",
    "How Janks Market SG works: free listings, no fees, buyers and sellers deal directly. Safety tips and privacy.",
    `<h1>About Janks Market SG</h1>
<p>Janks Market SG is a free, community-run marketplace for Pokémon TCG cards in Singapore. Anyone can list cards and nobody pays fees. The site never handles money: buyers and sellers talk directly and meet up or post the cards. This page has safety tips for meetups and payments, and how your data is kept.</p>`],
  feedback: ["Feedback | Janks Market SG", "Report a bug or suggest an idea for Janks Market SG.",
    `<h1>Feedback and ideas</h1>
<p>Found a bug or want a feature on Janks Market SG? Tell us here.</p>`],
};
for (const [s, [title, desc, body]] of Object.entries(SECTIONS)) write(s + "/", { title, desc, body: body + "\n" + NAV, crumbs: [[title.split(" | ")[0], s + "/"]] });

/* ---------- card pages from live listings ---------- */
async function liveListings() {
  const url = html.match(/SUPABASE_URL:\s*"([^"]+)"/)?.[1], key = html.match(/SUPABASE_ANON_KEY:\s*"([^"]+)"/)?.[1];
  if (!url || !key) throw new Error("no database settings in index.html");
  const q = new URLSearchParams({
    select: "card_name,set_name,card_number,lang,condition,variant,price,created_at,image_url,playable",
    status: "eq.active", mod_hold: "eq.false", expires_at: "gt." + new Date().toISOString(),
    order: "set_name.asc,card_name.asc", limit: "5000",
  });
  const r = await fetch(`${url}/rest/v1/listings?${q}`, { headers: { apikey: key }, signal: AbortSignal.timeout(30000) });
  if (!r.ok) throw new Error(`database said ${r.status}`);
  return r.json();
}
const LANG = { EN: "English", JP: "Japanese", CN: "Chinese", KR: "Korean", OTHER: "Other" };
const money = n => "S$" + (+n).toFixed(2).replace(/\.00$/, "");
const table = (rows, withSet = false) => `<table><thead><tr><th>Card</th>${withSet ? "<th>Set</th>" : ""}<th>No.</th><th>Printing</th><th>Language</th><th>Condition</th><th>Price</th></tr></thead><tbody>
${rows.map(r => `<tr><td><a href="/card/${slug(r.card_name)}/">${esc(r.card_name)}</a></td>${withSet ? `<td>${esc(r.set_name || "")}</td>` : ""}<td>${esc(r.card_number)}</td><td>${esc(r.variant)}</td><td>${esc(LANG[r.lang] || r.lang)}</td><td>${r.condition === "UNK" ? "Not stated" : esc(r.condition)}</td><td>${money(r.price)}</td></tr>`).join("\n")}
</tbody></table>`;
const range = rows => { const p = rows.map(r => +r.price); return `${money(Math.min(...p))} to ${money(Math.max(...p))}`; };

let rows = [];
try { rows = await liveListings(); } catch (e) { console.warn("card pages skipped:", e.message); }

const bySet = new Map();
for (const r of rows) { const k = r.set_name || "Other cards"; if (!bySet.has(k)) bySet.set(k, []); bySet.get(k).push(r); }
const sets = [...bySet].sort((a, b) => b[1].length - a[1].length);
const big = sets.filter(([n, l]) => n !== "Other cards" && l.length >= SET_PAGE_MIN && slug(n) && !["japanese", "chinese"].includes(slug(n)));
const small = sets.filter(x => !big.includes(x));
const langPages = [["japanese", "JP"], ["chinese", "CN"]].map(([s, code]) => [s, code, rows.filter(r => r.lang === code)]).filter(x => x[2].length);

for (const [name, list] of big) {
  const s = `cards/${slug(name)}/`;
  write(s, {
    title: `${name} Pokémon Cards for Sale in Singapore | Janks Market SG`,
    desc: `${list.length} ${name} cards listed by Singapore players, ${range(list)}. Free to list, no fees, buy direct from local sellers.`,
    data: { q: name },
    crumbs: [["Cards for sale", "cards/"], [name, s]],
    body: `<h1>${esc(name)} cards for sale in Singapore</h1>
<p>${list.length} ${esc(name)} cards listed by local players, from ${range(list)}. Tap a card to see photos and message the seller. Listings change daily.</p>
${table(list)}\n${NAV}`,
  });
}
for (const [s, code, list] of langPages) {
  const lang = LANG[code];
  write(`cards/${s}/`, {
    title: `${lang} Pokémon Cards for Sale in Singapore | Janks Market SG`,
    desc: `${list.length} ${lang} Pokémon TCG cards listed by Singapore players, ${range(list)}. Free to list, no fees, buy direct.`,
    data: { lang: code },
    crumbs: [["Cards for sale", "cards/"], [`${lang} cards`, `cards/${s}/`]],
    body: `<h1>${lang} Pokémon cards for sale in Singapore</h1>
<p>${list.length} ${lang} cards listed by local players, from ${range(list)}.</p>
${table(list)}\n${NAV}`,
  });
}
write("cards/", {
  title: "Pokémon Cards for Sale in Singapore | Janks Market SG",
  desc: rows.length ? `${rows.length} Pokémon TCG cards for sale from Singapore players: English, Japanese and Chinese, janks to chase cards. Free to list, no fees.`
    : "Pokémon TCG cards for sale from Singapore players: English, Japanese and Chinese. Free to list, no fees.",
  crumbs: [["Cards for sale", "cards/"]],
  body: `<h1>Pokémon cards for sale in Singapore</h1>
<p>${rows.length ? `${rows.length} cards` : "Cards"} listed by local players and collectors, from cheap janks and playables to chase cards and slabs. Prices are in Singapore dollars and you buy straight from the seller.</p>
${big.length || langPages.length ? `<h2>By set and language</h2>\n<ul>\n${big.map(([n, l]) => `<li><a href="/cards/${slug(n)}/">${esc(n)}</a> (${l.length})</li>`).join("\n")}
${langPages.map(([s, code, l]) => `<li><a href="/cards/${s}/">${LANG[code]} cards</a> (${l.length})</li>`).join("\n")}\n</ul>` : ""}
${small.map(([n, l]) => `<h2>${esc(n)}</h2>\n${table(l)}`).join("\n")}\n${NAV}`,
});

/* ---------- small standalone pages: fast to load, no app, for card-name and guide searches ---------- */
const GC = `<script data-goatcounter="https://amzartcg.goatcounter.com/count" async src="https://gc.zgo.at/count.js"></script>`;
const ldTag = o => `<script type="application/ld+json">${JSON.stringify(o).replace(/</g, "\\u003c")}</script>`;
const crumbLd = crumbs => ({ "@context": "https://schema.org", "@type": "BreadcrumbList",
  itemListElement: [["Home", ""], ...crumbs].map(([name, p], i) => ({ "@type": "ListItem", position: i + 1, name, item: BASE + p })) });
function writeLight(path, { title, desc, body, crumbs = [], ld = [] }) {
  const url = BASE + path;
  const out = `<!doctype html>
<html lang="en-SG"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(desc)}">
<link rel="canonical" href="${url}">
<meta property="og:type" content="website"><meta property="og:site_name" content="Janks Market SG">
<meta property="og:title" content="${esc(title)}"><meta property="og:description" content="${esc(desc)}">
<meta property="og:url" content="${url}"><meta property="og:locale" content="en_SG"><meta property="og:image" content="${BASE}og.jpg">
<style>:root{color-scheme:light dark}body{font:16px/1.6 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;max-width:780px;margin:0 auto;padding:16px}
a{color:#2563eb}@media(prefers-color-scheme:dark){body{background:#111;color:#eee}a{color:#7aa7ff}}
header a{font-weight:700;text-decoration:none}table{border-collapse:collapse;width:100%;font-size:14px}th,td{text-align:left;padding:6px 8px;border-bottom:1px solid rgba(127,127,127,.25)}
.cta{display:inline-block;margin:8px 8px 8px 0;padding:10px 14px;border-radius:8px;background:#2563eb;color:#fff;text-decoration:none}.cta.alt{background:transparent;color:inherit;border:1px solid rgba(127,127,127,.5)}
img.card{float:right;width:150px;margin:0 0 12px 16px;border-radius:8px}small{opacity:.75}</style>
${[crumbs.length ? crumbLd(crumbs) : null, ...ld].filter(Boolean).map(ldTag).join("\n")}
${GC}
</head><body>
<header><a href="/">Janks Market SG</a> <small>Free Pokémon card marketplace for Singapore</small></header>
<main>
${body}
</main>
<footer>${NAV}</footer>
</body></html>
`;
  mkdirSync(`public/${path}`, { recursive: true });
  writeFileSync(`public/${path}index.html`, out);
  written.push(path);
}

// one page per card name on sale
const byName = new Map();
for (const r of rows) { const k = slug(r.card_name); if (!k) continue; if (!byName.has(k)) byName.set(k, []); byName.get(k).push(r); }
const setPage = new Map(big.map(([n]) => [n, `/cards/${slug(n)}/`]));
for (const [k, list] of byName) {
  const name = list[0].card_name, p = list.map(r => +r.price), lo = Math.min(...p), hi = Math.max(...p);
  const inSets = [...new Set(list.map(r => r.set_name).filter(Boolean))];
  const img = (list.find(r => /^https:\/\/images\.(pokemontcg\.io|scrydex\.com)\//.test(r.image_url || "")) || list.find(r => /^https:\/\//.test(r.image_url || "")))?.image_url;   // prefer the official card scan over a seller photo
  const q = "/#browse?q=" + encodeURIComponent(name);
  const n = list.length, cards = n === 1 ? "1 copy" : `${n} copies`;
  writeLight(`card/${k}/`, {
    title: `${name} Pokémon Card for Sale in Singapore${lo ? ` from ${money(lo)}` : ""} | Janks Market SG`,
    desc: `${name}: ${cards} listed by Singapore players, ${lo === hi ? money(lo) : range(list)}. Buy direct from local sellers, meet up or mail. Free to list, no fees.`,
    crumbs: [["Cards for sale", "cards/"], [name, `card/${k}/`]],
    ld: [{ "@context": "https://schema.org", "@type": "Product", name: `${name} (Pokémon TCG)`, ...(img ? { image: img } : {}),
      brand: { "@type": "Brand", name: "Pokémon TCG" }, category: "Trading cards",
      offers: { "@type": "AggregateOffer", priceCurrency: "SGD", lowPrice: lo.toFixed(2), highPrice: hi.toFixed(2), offerCount: n, availability: "https://schema.org/InStock", url: BASE + `card/${k}/` } }],
    body: `${img ? `<img class="card" src="${esc(img)}" alt="${esc(name)} Pokémon card" loading="lazy" width="150" height="209">` : ""}
<h1>${esc(name)} for sale in Singapore</h1>
<p>${cards} of ${esc(name)} listed by players in Singapore right now, ${lo === hi ? `at ${money(lo)}` : `from ${money(lo)} to ${money(hi)}`}${inSets.length ? `. Sets: ${inSets.map(s => setPage.has(s) ? `<a href="${setPage.get(s)}">${esc(s)}</a>` : esc(s)).join(", ")}` : ""}. Prices are in Singapore dollars and you deal with the seller directly, with no fees.</p>
<p><a class="cta" href="${q}">See photos and message the seller</a><a class="cta alt" href="/sell/">Sell yours free</a></p>
${table(list, true)}
<p><small>Listings change daily. This page was updated ${today}.</small></p>
<p><a href="/cheap-pokemon-cards/">Cheap Pokémon cards and janks under S$1</a> · <a href="/guides/where-to-buy-pokemon-cards-singapore/">Where to buy Pokémon cards in Singapore</a></p>`,
  });
}

// cheap playables, the searches janks are for
const cheap = rows.filter(r => r.playable && +r.price > 0 && +r.price <= 1).sort((a, b) => a.price - b.price || a.card_name.localeCompare(b.card_name));
writeLight("cheap-pokemon-cards/", {
  title: "Cheap Pokémon Cards in Singapore: Janks Under S$1 | Janks Market SG",
  desc: `${cheap.length || "Hundreds of"} playable Pokémon TCG cards under S$1 from Singapore sellers. Cheap trainers, Pokémon and deck staples. Free to list, no fees.`,
  crumbs: [["Cards for sale", "cards/"], ["Cheap Pokémon cards", "cheap-pokemon-cards/"]],
  body: `<h1>Cheap Pokémon cards in Singapore: janks under S$1</h1>
<p>Building a deck does not have to cost much. These ${cheap.length} playable cards are listed by players in Singapore for S$1 or less. "Janks" is local slang for cheap cards that still see play. Tap a card to see every copy for sale, then message the seller to meet up or mail.</p>
<p><a class="cta" href="/deck/">Paste a decklist to find all your cards</a><a class="cta alt" href="/sell/">Sell your janks free</a></p>
${cheap.length ? table(cheap, true) : "<p>No cards under S$1 right now. <a href=\"/cards/\">See every card for sale</a>.</p>"}
<p><small>Updated ${today}.</small></p>`,
});

// where-to-buy guide: evergreen, no dates that go stale
writeLight("guides/where-to-buy-pokemon-cards-singapore/", {
  title: "Where to Buy Pokémon Cards in Singapore (Shops, Card Shows, Online) | Janks Market SG",
  desc: "Where to buy Pokémon TCG cards in Singapore: local card shops and play spaces, card shows, Telegram groups, Carousell and Janks Market SG, plus tips to avoid scams.",
  crumbs: [["Where to buy Pokémon cards", "guides/where-to-buy-pokemon-cards-singapore/"]],
  ld: [{ "@context": "https://schema.org", "@type": "Article", headline: "Where to buy Pokémon cards in Singapore", dateModified: today,
    author: { "@type": "Organization", name: "Janks Market SG", url: BASE }, publisher: { "@type": "Organization", name: "Janks Market SG", url: BASE } }],
  body: `<h1>Where to buy Pokémon cards in Singapore</h1>
<p>Singapore has three good places to buy Pokémon TCG cards: card shops that also run play nights, weekend card shows, and online groups where players sell singles. Which one suits you depends on whether you want sealed packs, a specific single, or cheap cards for a deck.</p>
<h2>Card shops and play spaces</h2>
<p>Local game stores sell booster packs and boxes, and many have binders of singles. Shops that run weekly battles or tournaments are also the best place to trade and meet players. Pokémon's own <a href="https://asia.pokemon-card.com/sg/">Singapore event search</a> lists the shops running official events near you, including beginner sessions.</p>
<ul>
<li><strong>Play spaces</strong> such as Rowell TCG at *SCAPE and Card Arena at Suntec City run regular battles and tournaments.</li>
<li><strong>Singles shops</strong> such as ConceptCity in Jalan Besar buy and sell singles and graded cards.</li>
<li><strong>Pokémon Center Singapore</strong> at Jewel Changi Airport focuses on merchandise and may not have cards in stock.</li>
</ul>
<p>Opening hours and stock change, so check each shop's own page before you go.</p>
<h2>Card shows</h2>
<p>Trade shows with dozens of sellers' tables run most months at venues like Suntec City, Singapore EXPO and The Centrepoint, and many are free to enter. They are good for chase cards and slabs, and for meeting sellers who also sell online.</p>
<h2>Online: Telegram, Carousell and Janks Market SG</h2>
<p>Most singles in Singapore change hands in Telegram buy and sell groups and on Carousell. The trouble is finding one card in hundreds of messages. <a href="/cards/">Janks Market SG</a> puts cards from Singapore sellers in one search, with prices in SGD and the MRT line each seller meets at. It is free to list, takes no fees and never handles your money: you message the seller directly.</p>
<p><a class="cta" href="/cards/">Browse cards for sale</a><a class="cta alt" href="/cheap-pokemon-cards/">Cheap cards under S$1</a></p>
<h2>Avoiding scams</h2>
<ul>
<li>Meet in a public place, like an MRT station or mall, and check the card before you pay.</li>
<li>For mailed cards, be careful with sellers who have no history, and with prices far below the market.</li>
<li>Pay with PayNow only once you are sure who you are dealing with. Avoid paying a deposit to hold a card from a stranger.</li>
<li>Check that the name on the PayNow account matches the seller.</li>
</ul>
<p><small>Updated ${today}.</small></p>`,
});

/* ---------- English set list snapshot, so the set tracker opens without waiting on pokemontcg.io ---------- */
try {
  const r = await fetch("https://api.pokemontcg.io/v2/sets?pageSize=250&select=id,name,series,ptcgoCode,releaseDate,printedTotal,total", { signal: AbortSignal.timeout(60000) });
  if (!r.ok) throw new Error(`pokemontcg.io said ${r.status}`);
  const d = (await r.json()).data || []; if (d.length < 100) throw new Error(`only ${d.length} sets`);
  mkdirSync("public/data", { recursive: true }); writeFileSync("public/data/sets.json", JSON.stringify(d));
  console.log(`sets snapshot: ${d.length} sets`);
} catch (e) { console.warn("sets snapshot skipped:", e.message); }

writeFileSync("public/sitemap.xml", `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${written.map(p => `  <url><loc>${BASE}${p}</loc><lastmod>${today}</lastmod></url>`).join("\n")}
</urlset>
`);
console.log(`pages: ${written.length - 1} (${rows.length} live listings, ${big.length} set pages, ${byName.size} card pages)`);
