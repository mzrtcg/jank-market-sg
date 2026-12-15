// Run at deploy (see .github/workflows/pages.yml, and netlify.toml for previews).
// Makes plain HTML copies of public/index.html that search engines can read without running the app:
//   - one per section (/sets/, /sell/, /deck/, /about/, /feedback/) with its own title, description, address and text
//   - /cards/ plus one page per busy set and per language, listing every live card with its price in SGD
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
    select: "card_name,set_name,card_number,lang,condition,variant,price,created_at",
    status: "eq.active", mod_hold: "eq.false", expires_at: "gt." + new Date().toISOString(),
    order: "set_name.asc,card_name.asc", limit: "5000",
  });
  const r = await fetch(`${url}/rest/v1/listings?${q}`, { headers: { apikey: key }, signal: AbortSignal.timeout(30000) });
  if (!r.ok) throw new Error(`database said ${r.status}`);
  return r.json();
}
const LANG = { EN: "English", JP: "Japanese", CN: "Chinese", KR: "Korean", OTHER: "Other" };
const money = n => "S$" + (+n).toFixed(2).replace(/\.00$/, "");
const table = rows => `<table><thead><tr><th>Card</th><th>No.</th><th>Printing</th><th>Language</th><th>Condition</th><th>Price</th></tr></thead><tbody>
${rows.map(r => `<tr><td><a href="/#browse?q=${encodeURIComponent(r.card_name)}">${esc(r.card_name)}</a></td><td>${esc(r.card_number)}</td><td>${esc(r.variant)}</td><td>${esc(LANG[r.lang] || r.lang)}</td><td>${r.condition === "UNK" ? "Not stated" : esc(r.condition)}</td><td>${money(r.price)}</td></tr>`).join("\n")}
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
console.log(`pages: ${written.length - 1} (${rows.length} live listings, ${big.length} set pages)`);
