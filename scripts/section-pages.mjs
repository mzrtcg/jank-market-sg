// Run at deploy (see .github/workflows/pages.yml, and netlify.toml for previews).
// Makes plain HTML copies of public/index.html that search engines can read without running the app:
//   - one per section (/sets/, /sell/, /deck/, /about/, /feedback/) with its own title, description, address and text
//   - /cards/ plus one page per busy set and per language, listing every live card with its price in SGD
//   - /card/<name>/: one small, fast page per card name on sale (what people type into Google), with price data for rich results
//   - /pokemon/<name>/: one page per Pokémon with 2+ different cards on sale (all the Pikachu cards in one place), with
//     its artwork and facts, in the visitor's chosen site theme; plus a /pokemon/ index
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

const NAV = `<p><a href="/">Home</a> · <a href="/cards/">Cards for sale</a> · <a href="/pokemon/">Cards by Pokémon</a> · <a href="/sets/">Master set tracker</a> · <a href="/deck/">Deck checker</a> · <a href="/sell/">Sell for free</a> · <a href="/about/">About</a></p>`;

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
  if (process.env.LISTINGS_JSON) return JSON.parse(readFileSync(process.env.LISTINGS_JSON, "utf8"));   // local test builds
  const url = html.match(/SUPABASE_URL:\s*"([^"]+)"/)?.[1], key = html.match(/SUPABASE_ANON_KEY:\s*"([^"]+)"/)?.[1];
  if (!url || !key) throw new Error("no database settings in index.html");
  const q = new URLSearchParams({
    select: "card_name,set_name,card_number,lang,condition,variant,price,created_at,image_url,playable,supertype",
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

/* ---------- which Pokémon each card is of, for the /pokemon/<name>/ pages ---------- */
const POKE_MIN = 2;   // a Pokémon gets a page once this many different cards of it are on sale (a one-card page would only repeat its card page)
let DEX = [];         // facts per species, made by tools/pokemon-data.mjs from PokéAPI's open data
try { DEX = JSON.parse(readFileSync("scripts/pokemon-data.json", "utf8")); } catch (e) { console.warn("pokemon pages skipped:", e.message); }
const dexById = new Map(DEX.map(p => [p.id, p]));
const words = s => String(s).replace(/♀/g, " f ").replace(/♂/g, " m ").normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[’']/g, "").split(/[^a-z0-9]+/).filter(Boolean);
const dexIndex = new Map();
for (const p of DEX) { const w = words(p.name); if (!dexIndex.has(w[0])) dexIndex.set(w[0], []); dexIndex.get(w[0]).push([w, p]); }
// A card is of the Pokémon whose name is inside the card name: "Flying Pikachu VMAX", "Team Rocket's Mewtwo ex" and
// "Alolan Ninetales GX" count for Pikachu, Mewtwo and Ninetales. The longest name wins ("Porygon-Z" over "Porygon"),
// tag teams ("Mewtwo & Mew GX") count for each, and Trainer and Energy cards count for none even when named after one.
const NOT_A_POKEMON = /\b(energy|spirit link|cap|doll|plush|bag|band|helmet|feather|fossil|ball|candy|stadium|tool)\b/i;
function pokemonIn(name, kinds) {
  if (kinds.size && [...kinds].every(k => k === "Trainer" || k === "Energy")) return [];
  if (!kinds.has("Pokémon") && NOT_A_POKEMON.test(name)) return [];
  const w = words(name), hits = [];
  for (let i = 0; i < w.length; i++) for (const [pw, p] of dexIndex.get(w[i]) || []) if (pw.every((x, j) => w[i + j] === x)) hits.push({ i, n: pw.length, p });
  hits.sort((a, b) => a.i - b.i || b.n - a.n);
  const out = []; let end = -1;
  for (const h of hits) { if (h.i < end || out.includes(h.p)) continue; out.push(h.p); end = h.i + h.n; }
  return / & /.test(name) ? out : out.slice(0, 1);
}
const byPokemon = new Map();
for (const [k, list] of byName) {
  for (const p of pokemonIn(list[0].card_name, new Set(list.map(r => r.supertype).filter(Boolean)))) {
    if (!byPokemon.has(p.id)) byPokemon.set(p.id, { p, cards: new Map() });
    byPokemon.get(p.id).cards.set(k, list);
  }
}
const pokePages = [...byPokemon.values()].filter(x => x.cards.size >= POKE_MIN).sort((a, b) => a.p.id - b.p.id);
const pokeLinks = new Map();   // card page -> its Pokémon pages
for (const { p, cards } of pokePages) for (const k of cards.keys()) { if (!pokeLinks.has(k)) pokeLinks.set(k, []); pokeLinks.get(k).push(p); }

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
<p>${(pokeLinks.get(k) || []).map(p => `<a href="/pokemon/${p.slug}/">All ${esc(p.name)} cards</a> · `).join("")}<a href="/cheap-pokemon-cards/">Cheap Pokémon cards and janks under S$1</a> · <a href="/guides/where-to-buy-pokemon-cards-singapore/">Where to buy Pokémon cards in Singapore</a></p>`,
  });
}

/* ---------- Pokémon pages: small like the card pages, but in the site's own themes ---------- */
// The theme colours are copied from index.html at build time, so a theme added or changed there shows up here too.
// The page opens in the theme and font the visitor picked on the site (saved in the browser), or light/dark from the device.
const THEME_CSS = (html.match(/^:root(?:\[[^\]]+\])*\{[^}]*\}/gm) || []).join("\n");
const THEMES = [["dark", "Dark"], ["light", "Light"], ["pokeball", "Poké Ball"], ["masterball", "Master Ball"], ["dreamball", "Dream Ball"],
  ["greatball", "Great Ball"], ["ultraball", "Ultra Ball"], ["premierball", "Premier Ball"], ["luxuryball", "Luxury Ball"], ["duskball", "Dusk Ball"]];
const BALL_RE = THEMES.slice(2).map(t => t[0]).join("|");
const THEME_JS = `(function(){var d=document.documentElement,t,f;try{t=localStorage.getItem("jm_theme");f=localStorage.getItem("jm_font")}catch(e){}
var F={nunito:"Nunito:wght@400..800",outfit:"Outfit:wght@400..800",fredoka:"Fredoka:wght@400..700",jakarta:"Plus+Jakarta+Sans:wght@400..800",grotesk:"Space+Grotesk:wght@400..700"};
window.jmTheme=function(t){delete d.dataset.theme;delete d.dataset.skin;delete d.dataset.ball;if(t!=="dark")d.dataset.theme="light";if(/^(${BALL_RE})$/.test(t)){d.dataset.skin=t;d.dataset.ball=""}};
if(t||f){f=f||"nunito";if(F[f]){var l=document.createElement("link");l.rel="stylesheet";l.href="https://fonts.googleapis.com/css2?family="+F[f]+"&display=swap";document.head.appendChild(l);d.style.setProperty("--font",'"'+decodeURIComponent(F[f].split(":")[0]).replace(/\\+/g," ")+'",')}}
jmTheme(t||(matchMedia("(prefers-color-scheme: light)").matches?"light":"dark"))})()`;
const POKE_CSS = `${THEME_CSS}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.55 var(--font,) system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
a{color:var(--acc)}.wrap{max-width:880px;margin:0 auto;padding:0 16px}main.wrap{padding-bottom:8px}
.top{background:var(--card);border-bottom:1px solid var(--line);position:relative}.top .wrap{display:flex;align-items:center;gap:4px;min-height:56px}
.brand{display:inline-flex;align-items:center;gap:8px;font-weight:800;font-size:18px;letter-spacing:-.02em;text-decoration:none;color:var(--ink);margin-right:auto}
.brand svg{width:26px;height:26px;flex:none}.brand b{color:var(--acc)}.top nav a{color:var(--ink2);text-decoration:none;font-weight:700;font-size:14px;padding:6px 10px;border-radius:8px}
:root[data-ball] .top{background:var(--topbg);border-bottom:6px solid #111}
:root[data-ball] .top::after{content:"";position:absolute;left:50%;bottom:-17px;width:20px;height:20px;transform:translateX(-50%);border-radius:50%;background:#fff;border:6px solid #111;box-shadow:0 0 0 3px #fff inset}
:root[data-ball] .brand,:root[data-ball] .brand b,:root[data-ball] .top nav a{color:#fff}:root[data-ball] .brand svg rect{fill:#fff}:root[data-ball] .brand svg path{fill:var(--top)}
:root[data-skin=premierball] .top{border-bottom-color:#d62828}:root[data-skin=premierball] .top::after{border-color:#d62828}
:root[data-skin=premierball] .brand,:root[data-skin=premierball] .brand b,:root[data-skin=premierball] .top nav a{color:#161616}:root[data-skin=premierball] .brand svg rect{fill:#d62828}:root[data-skin=premierball] .brand svg path{fill:#fff}
:root[data-skin=ultraball] .top .wrap{padding:0 42px}:root[data-skin=luxuryball] .top .wrap{min-height:68px;align-items:flex-start;padding-top:6px}
.crumb{font-size:13px;color:var(--mut);margin:22px 0 0}.crumb a{color:inherit}
h1{font-size:28px;line-height:1.2;letter-spacing:-.02em;margin:4px 0 6px}h2{font-size:19px;margin:26px 0 10px}.lead{color:var(--ink2);margin:0}
.panel{background:var(--card);border:1px solid var(--line);border-radius:var(--r);padding:18px;margin:16px 0}
:root[data-ball] .panel{border:2px solid #111;box-shadow:0 4px 0 #111}
.dex{display:grid;grid-template-columns:230px 1fr;gap:22px;align-items:start}
.art{aspect-ratio:1;border-radius:50%;display:grid;place-items:center;background:radial-gradient(circle at 50% 42%,color-mix(in srgb,var(--t1) 60%,transparent),color-mix(in srgb,var(--t2) 22%,transparent) 60%,transparent 70%)}
.art img{width:86%;height:auto;filter:drop-shadow(0 8px 12px rgba(0,0,0,.28))}
.no{color:var(--mut);font-weight:800;font-size:14px;letter-spacing:.04em}.dex h2{margin:2px 0 0;font-size:26px}.genus{color:var(--ink2);margin:0}
.tys{display:flex;gap:6px;flex-wrap:wrap;margin:10px 0}.ty{padding:3px 12px;border-radius:99px;font-size:13px;font-weight:800;text-transform:capitalize;background:var(--c);color:var(--fg)}
.rank{padding:3px 10px;border-radius:99px;font-size:13px;font-weight:800;border:1px solid var(--acc);color:var(--acc)}
.facts{display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin:12px 0 16px}.facts div{background:var(--card2);border-radius:10px;padding:8px 10px;font-weight:700}
.facts b{display:block;font-size:11px;color:var(--mut);text-transform:uppercase;letter-spacing:.06em}
.stats{display:grid;grid-template-columns:max-content 30px 1fr;gap:5px 10px;align-items:center;font-size:13px}.stats .k{color:var(--mut);font-weight:700}.stats .v{font-weight:800;text-align:right}
.bar{height:9px;border-radius:99px;background:var(--card2);overflow:hidden}.bar i{display:block;height:100%;border-radius:99px;background:var(--c)}
.evo{display:flex;align-items:center;gap:4px;flex-wrap:wrap;margin-top:16px}.evo .st{display:flex;flex-wrap:wrap}.evo .ar{color:var(--mut);font-weight:800}
.evo a,.evo span.m{display:flex;flex-direction:column;align-items:center;font-size:12px;font-weight:700;text-decoration:none;color:var(--ink2);padding:2px 6px 6px;border-radius:10px;min-width:64px}
.evo a{color:var(--acc)}.evo img{width:60px;height:60px;image-rendering:pixelated}.evo .cur{color:var(--ink);background:var(--card2)}
.vers{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:10px}
.ver{display:flex;gap:12px;align-items:center;background:var(--card);border:1px solid var(--line);border-radius:var(--r);padding:10px;text-decoration:none;color:var(--ink2);font-size:13px}
.ver:hover{border-color:var(--acc)}.ver img,.ver .ph{width:62px;height:86px;border-radius:5px;flex:none;object-fit:cover;background:var(--card2)}
.ver .ph{display:grid;place-items:center}.ver .ph img{width:56px;height:56px;border-radius:0;background:none;image-rendering:pixelated}
.ver .ph{background:linear-gradient(150deg,color-mix(in srgb,var(--t1) 55%,var(--card2)),color-mix(in srgb,var(--t2) 35%,var(--card2)))}
.ver b{display:block;color:var(--acc);font-size:15px}.ver .pr{display:block;color:var(--ink);font-weight:800}
.tw{overflow-x:auto}table{border-collapse:collapse;width:100%;font-size:14px}th,td{text-align:left;padding:7px 8px;border-bottom:1px solid var(--line);white-space:nowrap}th{color:var(--mut);font-size:12px;text-transform:uppercase;letter-spacing:.05em}
.cta{display:inline-block;margin:12px 8px 0 0;padding:10px 16px;border-radius:10px;background:var(--acc);color:var(--bg);font-weight:800;text-decoration:none}.cta.alt{background:transparent;color:var(--ink);border:1px solid var(--line)}
.pgrid{display:grid;grid-template-columns:repeat(auto-fill,minmax(130px,1fr));gap:10px}.pgrid a{display:flex;flex-direction:column;align-items:center;background:var(--card);border:1px solid var(--line);border-radius:var(--r);padding:8px;text-decoration:none;color:var(--ink);font-weight:800;font-size:14px}
.pgrid img{width:72px;height:72px;image-rendering:pixelated}.pgrid small{color:var(--mut);font-weight:600}
small,.muted{color:var(--mut)}footer{border-top:1px solid var(--line);margin-top:28px;padding:10px 0 24px;font-size:14px;color:var(--ink2)}
footer label{display:inline-flex;gap:8px;align-items:center}footer select{font:inherit;color:var(--ink);background:var(--card) var(--ball) right 7px center/18px no-repeat;border:1px solid var(--line);border-radius:8px;padding:4px 32px 4px 8px;appearance:none;-webkit-appearance:none;image-rendering:pixelated}
@media(max-width:640px){h1{font-size:23px}.dex{grid-template-columns:1fr;gap:10px}.art{width:200px;margin:0 auto}.dex .head{text-align:center}.tys{justify-content:center}
.facts{grid-template-columns:repeat(2,1fr)}.facts div:last-child{grid-column:span 2}.top nav a.opt{display:none}:root[data-ball] .top::after{display:none}.vers{grid-template-columns:1fr}}`;
const LOGO = `<svg viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" rx="9" fill="var(--acc)"/><path d="M18.5 5 9 18h6l-2 9 10-13h-6z" fill="#04130d"/></svg>`;
function writePoke(path, { title, desc, body, crumbs = [], ld = [], image }) {
  const url = BASE + path;
  const out = `<!doctype html>
<html lang="en-SG"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="dark light">
<title>${esc(title)}</title>
<meta name="description" content="${esc(desc)}">
<link rel="canonical" href="${url}">
<meta property="og:type" content="website"><meta property="og:site_name" content="Janks Market SG">
<meta property="og:title" content="${esc(title)}"><meta property="og:description" content="${esc(desc)}">
<meta property="og:url" content="${url}"><meta property="og:locale" content="en_SG"><meta property="og:image" content="${image ? esc(image) : BASE + "og.jpg"}">
<script>${THEME_JS}</script>
<style>${POKE_CSS}</style>
${[crumbs.length ? crumbLd(crumbs) : null, ...ld].filter(Boolean).map(ldTag).join("\n")}
${GC}
</head><body>
<header class="top"><div class="wrap"><a class="brand" href="/">${LOGO}<span>Jank<b>Market</b> SG</span></a>
<nav><a href="/#browse">Browse</a><a class="opt" href="/pokemon/">Pokémon</a><a href="/sell/">Sell</a></nav></div></header>
<main class="wrap">
${crumbs.length ? `<p class="crumb">${[["Home", ""], ...crumbs].map(([n, p], i, a) => i < a.length - 1 ? `<a href="/${p}">${esc(n)}</a>` : esc(n)).join(" › ")}</p>` : ""}
${body}
</main>
<footer class="wrap">${NAV}
<label>Theme <select id="thm" aria-label="Site theme">${THEMES.map(([k, t]) => `<option value="${k}">${t}</option>`).join("")}</select></label>
<script>(function(){var s=document.getElementById("thm"),d=document.documentElement;s.value=d.dataset.skin||(d.dataset.theme==="light"?"light":"dark");
s.onchange=function(){jmTheme(s.value);try{localStorage.setItem("jm_theme",s.value)}catch(e){}}})()</script></footer>
</body></html>
`;
  mkdirSync(`public/${path}`, { recursive: true });
  writeFileSync(`public/${path}index.html`, out);
  written.push(path);
}
const TYPE_COLOR = { normal: "#a8a77a", fire: "#ee8130", water: "#6390f0", electric: "#f7d02c", grass: "#7ac74c", ice: "#96d9d6", fighting: "#c22e28",
  poison: "#a33ea1", ground: "#e2bf65", flying: "#a98ff3", psychic: "#f95587", bug: "#a6b91a", rock: "#b6a136", ghost: "#735797", dragon: "#6f35fc",
  dark: "#705746", steel: "#b7b7ce", fairy: "#d685ad" };
const inkOn = hex => { const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16)); return 0.299 * r + 0.587 * g + 0.114 * b > 150 ? "#111" : "#fff"; };
const typeChip = t => `<span class="ty" style="--c:${TYPE_COLOR[t] || "#888"};--fg:${inkOn(TYPE_COLOR[t] || "#888888")}">${esc(t)}</span>`;
const REGION = ["", "Kanto", "Johto", "Hoenn", "Sinnoh", "Unova", "Kalos", "Alola", "Galar", "Paldea"];
const ROMAN = ["", "I", "II", "III", "IV", "V", "VI", "VII", "VIII", "IX"];
const STAT_NAMES = ["HP", "Attack", "Defense", "Sp. Atk", "Sp. Def", "Speed"];
const statColor = v => v < 50 ? "#f34444" : v < 80 ? "#ff7f0f" : v < 100 ? "#ffcc33" : v < 120 ? "#a0e515" : v < 150 ? "#23cd5e" : "#00c2b8";
const SPRITES = "https://cdn.jsdelivr.net/gh/PokeAPI/sprites@master/sprites/pokemon/";
const artwork = id => `${SPRITES}other/official-artwork/${id}.png`;
const sprite = id => `${SPRITES}${id}.png`;
const andList = a => a.length < 2 ? a.join("") : a.slice(0, -1).join(", ") + " and " + a.at(-1);
const pokePageIds = new Set(pokePages.map(x => x.p.id));
function evoLine(p) {   // stages of the evolution family, e.g. [[Pichu], [Pikachu], [Raichu]]; branches share a stage
  const fam = DEX.filter(x => x.chain === p.chain), depth = x => { let d = 0; for (let y = x; y.from && dexById.get(y.from); y = dexById.get(y.from)) d++; return d; };
  const stages = []; for (const x of fam) (stages[depth(x)] ||= []).push(x);
  return stages.filter(Boolean);
}
const official = r => /^https:\/\/images\.(pokemontcg\.io|scrydex\.com)\//.test(r.image_url || "");

for (const { p, cards } of pokePages) {
  const path = `pokemon/${p.slug}/`, all = [...cards.values()].flat(), n = all.length;
  const versions = [...cards].map(([k, l]) => ({ k, name: l[0].card_name, l, lo: Math.min(...l.map(r => +r.price)), hi: Math.max(...l.map(r => +r.price)), img: l.find(official)?.image_url,
    sets: [...new Set(l.map(r => r.set_name).filter(Boolean))] })).sort((a, b) => b.l.length - a.l.length || a.lo - b.lo || a.name.localeCompare(b.name));
  const vNames = versions.map(v => v.name);
  const [t1, t2 = t1] = p.types.map(t => TYPE_COLOR[t] || "#888");
  const stages = evoLine(p), before = stages.slice(0, stages.findIndex(s => s.includes(p))).flat(), after = stages.slice(stages.findIndex(s => s.includes(p)) + 1)[0] || [];
  const typeWords = p.types.map(t => t[0].toUpperCase() + t.slice(1)).join("/");
  const about = `${esc(p.name)} is ${/^[AEIOU]/.test(typeWords) ? "an" : "a"} ${typeWords}-type Pokémon from Generation ${ROMAN[p.gen]} (${REGION[p.gen]})${p.genus ? `, known as the ${esc(p.genus)}` : ""}.`
    + (p.from && dexById.get(p.from) ? ` It evolves from ${esc(dexById.get(p.from).name)}` : "")
    + (after.length ? `${p.from ? " and" : " It"} evolves into ${andList(after.map(x => esc(x.name)))}.` : p.from ? "." : "");
  const evo = stages.length > 1 ? `<div class="evo" aria-label="Evolution line">${stages.map(s => `<div class="st">${s.map(x => {
    const inner = `<img src="${sprite(x.id)}" alt="" width="60" height="60" loading="lazy">${esc(x.name)}`;
    return x.id === p.id ? `<span class="m cur">${inner}</span>` : pokePageIds.has(x.id) ? `<a href="/pokemon/${x.slug}/">${inner}</a>` : `<span class="m">${inner}</span>`;
  }).join("")}</div>`).join(`<span class="ar" aria-hidden="true">›</span>`)}</div>` : "";
  writePoke(path, {
    title: `All ${p.name} Cards for Sale in Singapore (${versions.length} versions) | Janks Market SG`,
    desc: `Every ${p.name} Pokémon card on sale from Singapore players: ${n} listings across ${versions.length} versions (${vNames.slice(0, 4).join(", ")}${vNames.length > 4 ? " and more" : ""}), ${range(all)}. Free to list, no fees.`,
    crumbs: [["Pokémon", "pokemon/"], [p.name, path]],
    image: artwork(p.id),
    ld: [{ "@context": "https://schema.org", "@type": "CollectionPage", name: `${p.name} cards for sale in Singapore`, url: BASE + path,
      mainEntity: { "@type": "ItemList", numberOfItems: versions.length,
        itemListElement: versions.map((v, i) => ({ "@type": "ListItem", position: i + 1, name: `${v.name} (Pokémon TCG)`, url: BASE + `card/${v.k}/` })) } }],
    body: `<h1>${esc(p.name)} cards for sale in Singapore</h1>
<p class="lead">${n} ${esc(p.name)} ${n === 1 ? "card" : "cards"} listed by players in Singapore right now, across ${versions.length} versions, ${range(all)}. Pick a version to see every copy, then message the seller directly. No fees.</p>
<section class="panel dex" style="--t1:${t1};--t2:${t2}">
<div class="art"><img src="${artwork(p.id)}" alt="${esc(p.name)} official artwork" width="200" height="200" fetchpriority="low"></div>
<div><div class="head"><span class="no">#${String(p.id).padStart(4, "0")}</span><h2>${esc(p.name)}</h2>${p.genus ? `<p class="genus">${esc(p.genus)}</p>` : ""}
<div class="tys">${p.types.map(typeChip).join("")}${p.rank ? `<span class="rank">${p.rank === "mythical" ? "Mythical" : "Legendary"}</span>` : ""}</div></div>
<div class="facts"><div><b>Height</b>${(p.h / 10).toFixed(1)} m</div><div><b>Weight</b>${(p.w / 10).toFixed(1)} kg</div><div><b>Debut</b>Gen ${ROMAN[p.gen]} · ${REGION[p.gen]}</div></div>
<div class="stats" aria-label="Base stats">${p.stats.map((v, i) => `<span class="k">${STAT_NAMES[i]}</span><span class="v">${v}</span><span class="bar"><i style="width:${Math.min(100, v / 1.8).toFixed(0)}%;--c:${statColor(v)}"></i></span>`).join("")}
<span class="k">Total</span><span class="v">${p.stats.reduce((a, b) => a + b, 0)}</span><span></span></div>
${evo}</div>
</section>
<p class="muted">${about}</p>
<h2>${versions.length} versions on sale</h2>
<div class="vers" style="--t1:${t1};--t2:${t2}">${versions.map(v => `<a class="ver" href="/card/${v.k}/">${v.img ? `<img src="${esc(v.img)}" alt="${esc(v.name)} card" width="62" height="86" loading="lazy">` : `<span class="ph" aria-hidden="true"><img src="${sprite(p.id)}" alt="" width="56" height="56" loading="lazy"></span>`}
<span><b>${esc(v.name)}</b><span class="pr">${v.lo === v.hi ? money(v.lo) : `${money(v.lo)} to ${money(v.hi)}`}</span>${v.l.length === 1 ? "1 copy" : `${v.l.length} copies`}${v.sets.length ? ` · ${esc(v.sets.slice(0, 2).join(", "))}${v.sets.length > 2 ? ` +${v.sets.length - 2}` : ""}` : ""}</span></a>`).join("\n")}</div>
<p><a class="cta" href="/#browse?q=${encodeURIComponent(p.name)}">See photos and message sellers</a><a class="cta alt" href="/sell/">Sell your ${esc(p.name)} free</a></p>
<h2>Every ${esc(p.name)} listing</h2>
<div class="tw">${table([...all].sort((a, b) => a.price - b.price || a.card_name.localeCompare(b.card_name)), true)}</div>
<p><small>Listings change daily. This page was updated ${today}. Pokémon facts from <a href="https://pokeapi.co/">PokéAPI</a>.</small></p>`,
  });
}
if (pokePages.length) writePoke("pokemon/", {
  title: "Pokémon Cards for Sale in Singapore by Pokémon | Janks Market SG",
  desc: `Find every card of your favourite Pokémon on sale in Singapore: ${pokePages.map(x => x.p.name).slice(0, 6).join(", ")} and ${pokePages.length - 6} more. Free to list, no fees.`,
  crumbs: [["Pokémon", "pokemon/"]],
  body: `<h1>Pokémon cards for sale in Singapore, by Pokémon</h1>
<p class="lead">Every card of one Pokémon in one place, from cheap janks to chase cards. ${pokePages.length} Pokémon have more than one card on sale right now.</p>
<div class="pgrid" style="margin-top:16px">${pokePages.map(({ p, cards }) => `<a href="/pokemon/${p.slug}/"><img src="${sprite(p.id)}" alt="" width="72" height="72" loading="lazy">${esc(p.name)}<small>${cards.size} versions</small></a>`).join("\n")}</div>
<p><a class="cta" href="/cards/">Every card for sale</a><a class="cta alt" href="/cheap-pokemon-cards/">Cheap cards under S$1</a></p>`,
});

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
