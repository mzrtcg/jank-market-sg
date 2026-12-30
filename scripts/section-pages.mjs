// Run at deploy (see .github/workflows/pages.yml, and netlify.toml for previews).
// Makes plain HTML copies of public/index.html that search engines can read without running the app:
//   - one per section (/sets/, /sell/, /deck/, /about/, /feedback/) with its own title, description, address and text
//   - /cards/ plus one page per busy set and per language, listing every live card with its price in SGD
//   - /card/<name>/: one small, fast page per card name on sale (what people type into Google), with price data for rich results
//   - /pokemon/<name>/: one page per Pokémon with 2+ different cards on sale (all the Pikachu cards in one place), with
//     its artwork and facts, shown inside the site like its other sections; plus a /pokemon/ index
//   - /artist/<name>/: one page per illustrator with 2+ different cards on sale (from card_meta), plus an /artist/ index
//   - /cards/under-2/, /cards/under-5/, /cards/under-10/: everything on sale under a price, cheapest first
//   - /cheap-pokemon-cards/ and a where-to-buy guide, for the most common Singapore searches
// and writes sitemap.xml. The app itself is the same file; it opens the matching section from the address.
// If the database can't be reached, the section pages and sitemap are still written and the deploy goes on.
import { readFileSync, writeFileSync, mkdirSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";

const BASE = "https://janksmarket.sg/";
const SET_PAGE_MIN = 8;   // a set gets its own page once it has this many live listings
const html = readFileSync("public/index.html", "utf8");
const esc = s => String(s ?? "").replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const slug = s => String(s).normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const today = new Date().toISOString().slice(0, 10);
const written = [""];
// Google cuts titles near 60 characters and descriptions near 160. It shows the site's name on its own line, so the
// " | Janks Market SG" ending is the first thing to drop when a title runs long.
// Still long after that: drop "Pokémon" (the address and description say it), then the price.
const fitTitle = t => [s => s.replace(/ \| Janks Market SG$/, ""), s => s.replace("Pokémon Cards for Sale in Singapore", "Cards Singapore").replace(/ Pokémon (Cards? Singapore)/, " $1"),
  s => s.replace(/ from (S\$[\d.,]+|Free to claim)$/, "")].reduce((s, f) => s.length <= 60 ? s : f(s), t);
const fitDesc = d => d.length <= 158 ? d : d.slice(0, 157).replace(/[ ,.;:(]+\S*$/, "") + "…";
// sitemap dates: the day a page's newest listing was added. A date that changes every day for every page teaches Google to
// ignore it, so pages with no listings of their own carry none.
const changed = {};
const newest = list => list.reduce((m, r) => (String(r.created_at || "").slice(0, 10) > m ? String(r.created_at).slice(0, 10) : m), "");
const stamp = (path, list) => { const d = newest(list); if (d) changed[path] = d; };

// Page copy the Growth/SEO agent writes (table seo_copy): an intro line, and a better title or description where one was
// missing the words people search. Filled in further down, before any page is written; without it pages are as before.
let COPY = new Map();
const seoCopy = path => COPY.get(path) || {};

function write(path, { title, desc, body, data = {}, crumbs = [], ld: extraLd = [], image, noindex = false }) {
  const url = BASE + path;
  const extra = seoCopy(path);
  title = fitTitle(extra.title || title); desc = fitDesc(extra.description || desc);
  if (extra.intro) body = body.replace("</h1>", () => `</h1>\n<p>${esc(extra.intro)}</p>`);
  const attrs = Object.entries(data).map(([k, v]) => ` data-${k}="${esc(v)}"`).join("");
  const ld = [crumbs.length ? {
    "@context": "https://schema.org", "@type": "BreadcrumbList",
    itemListElement: [["Home", ""], ...crumbs].map(([name, p], i) => ({ "@type": "ListItem", position: i + 1, name, item: BASE + p })),
  } : null, ...extraLd].filter(Boolean).map(o => `<script type="application/ld+json">${JSON.stringify(o).replace(/</g, "\\u003c")}</script>\n`).join("");
  let out = html
    .replace(/<title>[^<]*<\/title>/, () => `<title>${esc(title)}</title>`)
    .replace(/(<meta name="description" content=")[^"]*/, (_, a) => a + esc(desc))
    .replace(/(<link rel="canonical" href=")[^"]*/, (_, a) => a + url)
    .replace(/(<meta property="og:title" content=")[^"]*/, (_, a) => a + esc(title))
    .replace(/(<meta property="og:description" content=")[^"]*/, (_, a) => a + esc(desc))
    .replace(/(<meta property="og:url" content=")[^"]*/, (_, a) => a + url)
    .replace("</head>", () => ld + (noindex ? `<meta name="robots" content="noindex">\n` : "") + "</head>")
    .replace(/<div class="seo-static">[\s\S]*?<\/div><\/main>/, () => `<div class="seo-static"${attrs}>\n${body}\n</div></main>`);
  if (image) out = out.replace(/<meta property="og:image" content="[^"]*">(\s*<meta property="og:image:(width|height|alt)"[^>]*>)*/, () => `<meta property="og:image" content="${esc(image)}">`);
  mkdirSync(`public/${path}`, { recursive: true });
  writeFileSync(`public/${path}index.html`, out);
  if (!noindex) written.push(path);   // pages behind a login stay out of the sitemap
}

const NAV = `<p><a href="/">Home</a> · <a href="/cards/">Cards for sale</a> · <a href="/pokemon/">Pokédex</a> · <a href="/artist/">Artists</a> · <a href="/sets/">Master set tracker</a> · <a href="/shops/">Shops</a> · <a href="/deck/">Deck checker</a> · <a href="/price/">Price checker</a> · <a href="/sell/">Sell for free</a> · <a href="/guides/sell-pokemon-cards-singapore/">Selling guide</a> · <a href="/faq/">Questions</a> · <a href="/about/">About</a></p>`;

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
try {
  if (process.env.SEO_COPY_JSON) COPY = new Map(JSON.parse(readFileSync(process.env.SEO_COPY_JSON, "utf8")).map(c => [c.path, c]));   // local test builds
  else {
    const url = html.match(/SUPABASE_URL:\s*"([^"]+)"/)?.[1], key = html.match(/SUPABASE_ANON_KEY:\s*"([^"]+)"/)?.[1];
    const r = await fetch(`${url}/rest/v1/seo_copy?select=path,title,description,intro`, { headers: { apikey: key }, signal: AbortSignal.timeout(15000) });
    if (!r.ok) throw new Error(`database said ${r.status}`);
    COPY = new Map((await r.json()).map(c => [c.path, c]));
  }
} catch (e) { console.warn("SEO copy skipped:", e.message); }
for (const [s, [title, desc, body]] of Object.entries(SECTIONS)) write(s + "/", { title, desc, body: body + "\n" + NAV, crumbs: [[title.split(" | ")[0], s + "/"]] });
// the app's other pages need a login or show one person (a seller's binder), so they get an address but are kept out of search
const PRIVATE = { login: "Log in", me: "My listings", offers: "Offers", alerts: "Alerts", profile: "My profile", admin: "Moderation", styles: "Card designs", seller: "Seller" };
for (const [s, name] of Object.entries(PRIVATE)) write(s + "/", { title: `${name} | Janks Market SG`, desc: "Janks Market SG, the free Pokémon card marketplace for Singapore.",
  body: `<h1>${name}</h1>\n${NAV}`, noindex: true });

/* ---------- card pages from live listings ---------- */
// The database hands back at most 1,000 rows per request, whatever limit is asked for, so read in pages of 1,000.
async function readAll(table, params) {
  const url = html.match(/SUPABASE_URL:\s*"([^"]+)"/)?.[1], key = html.match(/SUPABASE_ANON_KEY:\s*"([^"]+)"/)?.[1];
  if (!url || !key) throw new Error("no database settings in index.html");
  const out = [], PAGE = 1000;
  for (let from = 0; from < 50000; from += PAGE) {
    const q = new URLSearchParams({ ...params, limit: String(PAGE), offset: String(from) });
    const r = await fetch(`${url}/rest/v1/${table}?${q}`, { headers: { apikey: key }, signal: AbortSignal.timeout(30000) });
    if (!r.ok) throw new Error(`database said ${r.status}`);
    const rows = await r.json(); out.push(...rows);
    if (rows.length < PAGE) break;
  }
  return out;
}
async function liveListings() {
  if (process.env.LISTINGS_JSON) return JSON.parse(readFileSync(process.env.LISTINGS_JSON, "utf8"));   // local test builds
  return readAll("listings", {
    select: "card_name,set_name,card_number,lang,condition,variant,price,created_at,image_url,playable,supertype,ext_card_id,notes",
    status: "eq.active", mod_hold: "eq.false", expires_at: "gt." + new Date().toISOString(),
    order: "set_name.asc,card_name.asc,id.asc",
  });
}
const LANG = { EN: "English", JP: "Japanese", CN: "Chinese", KR: "Korean", OTHER: "Other" };
// the tag for $0 cards and the tidy set names follow the app's own rules
const LABEL_CODE = html.match(/\/\* LISTING LABELS[^\n]*\n([\s\S]*?)\/\* END LISTING LABELS \*\//)?.[1];
if (!LABEL_CODE) throw new Error("couldn't find the listing labels in index.html");
const { freeLabel, setLabel } = new Function(`${LABEL_CODE}\nreturn { freeLabel, setLabel };`)();
const money = n => +n === 0 ? "Free to claim" : "S$" + (+n).toFixed(2).replace(/\.00$/, "");   // a $0 listing is a free claim
const table = (rows, withSet = false) => `<table><thead><tr><th>Card</th>${withSet ? "<th>Set</th>" : ""}<th>No.</th><th>Printing</th><th>Language</th><th>Condition</th><th>Price</th></tr></thead><tbody>
${rows.map(r => `<tr><td><a href="/card/${slug(r.card_name)}/">${esc(r.card_name)}</a></td>${withSet ? `<td>${esc(r.set_name || "")}</td>` : ""}<td>${esc(r.card_number)}</td><td>${esc(r.variant)}</td><td>${esc(LANG[r.lang] || r.lang)}</td><td>${r.condition === "UNK" ? "Not stated" : esc(r.condition)}</td><td>${+r.price === 0 ? freeLabel(r) : money(r.price)}</td></tr>`).join("\n")}
</tbody></table>`;
const moneyIn = n => +n === 0 ? "free" : money(n);   // inside a sentence: "from free to S$300"
const range = rows => { const p = rows.map(r => +r.price); return `${moneyIn(Math.min(...p))} to ${moneyIn(Math.max(...p))}`; };

let rows = [];
try { rows = (await liveListings()).map(r => ({ ...r, set_name: setLabel(r.set_name) || null })); } catch (e) { console.warn("card pages skipped:", e.message); }

// Sellers' lists spell one set more than one way ("MEGA Dream ex", "Mega Dream ex"). Both make the same page address, so the
// second page overwrote the first: use the commonest spelling everywhere.
const spelt = new Map();
for (const r of rows) { const k = r.set_name && slug(r.set_name); if (!k) continue; const m = spelt.get(k) || new Map(); m.set(r.set_name, (m.get(r.set_name) || 0) + 1); spelt.set(k, m); }
rows = rows.map(r => { const m = r.set_name && spelt.get(slug(r.set_name)); return m ? { ...r, set_name: [...m].sort((a, b) => b[1] - a[1])[0][0] } : r; });

const bySet = new Map();
for (const r of rows) { const k = r.set_name || "Other cards"; if (!bySet.has(k)) bySet.set(k, []); bySet.get(k).push(r); }
const sets = [...bySet].sort((a, b) => b[1].length - a[1].length);
const big = sets.filter(([n, l]) => n !== "Other cards" && l.length >= SET_PAGE_MIN && slug(n) && !["japanese", "chinese"].includes(slug(n)));
const small = sets.filter(x => !big.includes(x));
const langPages = [["japanese", "JP"], ["chinese", "CN"]].map(([s, code]) => [s, code, rows.filter(r => r.lang === code)]).filter(x => x[2].length);

for (const [name, list] of big) {
  const s = `cards/${slug(name)}/`;
  stamp(s, list);
  write(s, {
    title: `${name}${/pok[eé]mon/i.test(name) ? "" : " Pokémon"} Cards for Sale in Singapore | Janks Market SG`,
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
  stamp(`cards/${s}/`, list);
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
stamp("cards/", rows); stamp("", rows);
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
// The small pages wear the site's own look: its header, account link, theme menu, fonts and all 10 themes. The styles and
// the theme menu come from index.html and go into two shared files (site.css, shell.js) that the browser keeps after the
// first page, so each card page stays a few KB and needs no app or database to show.
const APP_CSS = html.match(/<style>([\s\S]*?)<\/style>/)[1];
const BOOT = [...html.matchAll(/<script>((?:\(function\(\)\{var F=window\.__FONTS|try\{var t=localStorage\.getItem\("jm_theme"\))[\s\S]*?)<\/script>/g)].map(m => `<script>${m[1]}</script>`).join("\n");
// One header and one footer for the whole site: both are taken from index.html, so change them there.
const HEADER = html.match(/<header>[\s\S]*?<\/header>/)[0]
  .replace(/href="#/g, 'href="/#')
  .replace('<div class="who" id="who"></div>', '<div class="who" id="who"><a class="btn sm pri loginpill" href="/login/"><span class="pkb" aria-hidden="true"></span>Log in</a></div>')
  .replace(/<span id="brand"([^>]*)>[\s\S]*?<\/span> SG<\/span>/, '<span id="brand"$1>Janks Market <span>SG</span></span>');
const FOOTER = html.match(/<footer id="foot">[\s\S]*?<\/footer>/)?.[0];
if (!FOOTER) throw new Error("couldn't find the footer in index.html");
const THEME_CODE = html.slice(html.indexOf("const THEMES = "), html.indexOf("const isLight = "));
if (!APP_CSS || BOOT.split("<script>").length < 3 || !THEME_CODE.includes("function themeMenu")) throw new Error("couldn't find the site's styles, header or theme menu in index.html");
// The app's own code as a file, so the plain pages can show exactly the same signed-in header (bell, account menu, admin).
const APP_JS = html.match(/<script type="module">([\s\S]*?)<\/script>/)[1];
writeFileSync("public/app.js", APP_JS);
// what that header needs on a page: the pop-up box, the message bar and the basket button
const EXTRAS = '<div id="banner"></div>\n' + html.match(/<div id="tray">[\s\S]*?<\/dialog>/)[0];
const ver = t => createHash("sha1").update(t).digest("hex").slice(0, 10);
// opened inside Telegram as a Mini App: the same check as the app's own pages
const TGAPP = html.match(/<script>(\/\* tgapp:[\s\S]*?)<\/script>/)[1];
const SHELL_JS = `${TGAPP};
(() => { const $ = s => document.querySelector(s);
${THEME_CODE}
setTheme(curTheme()); $("#themeBtn").onclick = themeMenu;
const don = $("#donBtn"); let signedIn = false;
// Signed in: load the app's code, which draws its usual header here. Signed out: the page already shows "Log in", so
// nothing extra is loaded; just remember this page, so logging in brings you back to it.
const who = $("#who");
if (who) {
  let user = null;
  try { const k = Object.keys(localStorage).find(k => /^sb-[a-z0-9]+-auth-token$/.test(k)); user = k && JSON.parse(localStorage.getItem(k))?.user; } catch {}
  signedIn = !!user;
  if (user) {
    who.innerHTML = ""; window.__jmPlain = true;
    import("/app.js?v=${ver(APP_JS)}").catch(() => { who.innerHTML = '<a class="btn sm" href="/me/">My account</a>'; });
  }
  else who.addEventListener("click", e => { if (e.target.closest("a")) try { sessionStorage.setItem("jm_after_login", location.pathname + location.search); } catch {} });
}
if (don && !signedIn) { don.hidden = false; don.onclick = () => { location.href = "/?open=support"; }; }   // same as the app: shown when signed out
const f = $(".pksearch"), q = $("#pkq");
if (f) f.onsubmit = e => { e.preventDefault(); const v = q.value.trim(); location.href = "/" + (v ? "?q=" + encodeURIComponent(v) : ""); };
document.addEventListener("keydown", e => { if (e.key === "/" && q && !/input|textarea|select/i.test(document.activeElement.tagName)) { e.preventDefault(); q.focus(); } });
})();
`;
writeFileSync("public/site.css", APP_CSS);
writeFileSync("public/shell.js", SHELL_JS);
const SEARCH_ICON = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>`;
// Same heading as the site's main pages (Deck import, Sell your cards): a small coloured label, a two-tone title, an intro line.
const head = (label, title, acc, sub) => `<div class="eyebrow ph">${label}</div><h1 class="ph">${title} <span class="acc">${acc}</span></h1>\n<p class="sub">${sub}</p>`;
function writeLight(path, { title, desc, body, crumbs = [], ld = [] }) {
  const url = BASE + path;
  const extra = seoCopy(path);
  title = fitTitle(extra.title || title); desc = fitDesc(extra.description || desc);
  if (extra.intro) body = body.replace(/<p class="sub"[^>]*>[\s\S]*?<\/p>/, m => `${m}\n<p class="sub">${esc(extra.intro)}</p>`);
  const out = `<!doctype html>
<html lang="en-SG"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="theme-color" content="#000000"><meta name="color-scheme" content="dark light">
<title>${esc(title)}</title>
<meta name="description" content="${esc(desc)}">
<link rel="canonical" href="${url}">
<meta property="og:type" content="website"><meta property="og:site_name" content="Janks Market SG">
<meta property="og:title" content="${esc(title)}"><meta property="og:description" content="${esc(desc)}">
<meta property="og:url" content="${url}"><meta property="og:locale" content="en_SG"><meta property="og:image" content="${BASE}og.jpg">
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
${BOOT}
<link rel="stylesheet" href="/site.css?v=${ver(APP_CSS)}">
${[crumbs.length ? crumbLd(crumbs) : null, ...ld].filter(Boolean).map(ldTag).join("\n")}
${GC}
</head><body>
${HEADER}
<main id="app">
<form class="pksearch" role="search" action="/"><label class="searchbox">${SEARCH_ICON}<input type="search" id="pkq" name="q" placeholder="Search cards, sets or numbers (e.g. iono pal, raikou 114)" aria-label="Search" enterkeyhint="search"><kbd>/</kbd></label><button class="btn pri">Search</button></form>
<div class="seo-static" data-pk><div class="pkpage cardpage">
${body}
</div></div>
</main>
${FOOTER}
<script src="/shell.js?v=${ver(SHELL_JS)}" defer></script>
</body></html>
`;
  mkdirSync(`public/${path}`, { recursive: true });
  writeFileSync(`public/${path}index.html`, out);
  written.push(path);
}

/* ---------- shops ---------- */
// The first shop is the owner's own. Everything the owner can change (look, text, prices) is in shop_settings
// (Moderation -> Shop). It is built in here for search engines, then read live. Bulk rules match the Procurement agent's drafts.
{
  const SHOP = "shops/janks-tcg/";
  const OLD_SHOP = "shops/janks-buyer-tcg/";   // the shop's first address, kept so old links still work
  let set = { open: true, rate_en: 10, rate_jp: 5, rate_holo: 0.03, rate_ex: 0.2 };
  try { set = (await readAll("shop_settings", { select: "*", id: "eq.janks-tcg" }))[0] || set; } catch (e) { console.warn("shop settings skipped:", e.message); }
  // what the shop buys: its own list, or the older four rates turned into one (public/index.html has the same rule)
  const UNITS = { each: "each", 100: "per 100", 1000: "per 1,000", kg: "per kg" };
  const buys = Array.isArray(set.buy_options) ? set.buy_options : [["English commons and uncommons", set.rate_en, "1000"], ["Japanese commons and uncommons", set.rate_jp, "1000"], ["Holos and reverse holos", set.rate_holo, "each"], ["Bulk ex", set.rate_ex, "each"]].map(([n, p, u]) => ({ n, p: +p, u, c: "" }));
  const priceLine = o => "S$" + (+o.p || 0).toFixed(2) + " " + (UNITS[o.u] || "") + (o.c ? " · " + o.c : "");
  const DB = html.match(/SUPABASE_URL:\s*"([^"]+)"/)?.[1], KEY = html.match(/SUPABASE_ANON_KEY:\s*"([^"]+)"/)?.[1];
  const OWNER = "25f17ff7-89f1-4fec-a502-3290b5c841ec";   // only decides who sees the buttons; the database checks who can change anything
  const tagline = open => open ? "Singles from our stock, and we buy your Pokémon bulk." : "Singles from our stock.", ABOUT = "This shop is run by the owner of Janks Market SG.";
  const tg = set.telegram || "mzrmzr";
  const SHOP_CSS = `<style>
.shp-banner{height:clamp(96px,22vw,180px);border-radius:16px;background:var(--shpc,var(--acc));background-size:cover;background-position:center}
.shp-id{display:flex;gap:12px;align-items:flex-end;margin:-34px 0 0;padding:0 14px}
.shp-id img{width:80px;height:80px;border-radius:50%;object-fit:cover;border:4px solid var(--bg,#fff);background:var(--bg,#fff);flex:none}
.shp-id h1{margin:0;font-size:clamp(24px,6vw,34px);line-height:1.15}
.shp-acts{display:flex;gap:8px;flex-wrap:wrap;margin:10px 0}
.shp-tabs{display:flex;gap:6px;margin:14px 0}.shp-tabs button{min-height:40px}
.shp-tools{display:flex;flex-wrap:wrap;gap:8px;margin-bottom:12px}#find{width:220px;max-width:100%;font-size:16px}#sort{width:auto;max-width:100%;font-size:16px}
.shp-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(140px,1fr));gap:12px}
.shp-grid a{display:block;color:inherit;text-decoration:none;min-width:0}.shp-grid img,.shp-grid .shp-nopic{width:100%;aspect-ratio:5/7;object-fit:cover;border-radius:10px;display:flex;align-items:center;justify-content:center}
.shp-grid b{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.shp-row{display:flex;justify-content:space-between;align-items:center;gap:12px;padding:9px 0;border-bottom:1px solid rgba(128,128,128,.25)}
.shp-row input{width:96px;font-size:16px;flex:none}
.shp-pre{white-space:pre-line;overflow-wrap:anywhere}
.shp-show{background:var(--soft,rgba(128,128,128,.12));background:color-mix(in srgb,var(--shpc,var(--acc)) 13%,transparent);border-radius:18px;padding:14px;margin:12px 0}
.shp-show h2{display:flex;align-items:center;gap:8px;margin:0 0 10px;font-size:18px}
.shp-show>div{display:grid;grid-auto-flow:column;grid-auto-columns:minmax(130px,190px);gap:14px;overflow-x:auto}
.shp-show a{color:inherit;text-decoration:none;min-width:0}.shp-show img{width:100%;aspect-ratio:5/7;object-fit:cover;border-radius:10px;display:block;box-shadow:0 6px 16px rgba(0,0,0,.18)}
.shp-show b{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.shp-bulk{display:grid;gap:28px 48px;align-items:start}.shp-bulk h2{margin:0 0 6px;font-size:18px}
.shp-total{display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin:14px 0 6px;font-size:20px}
.shp-read details{margin-bottom:12px}.shp-read summary{cursor:pointer;font-weight:700;padding:6px 0}.shp-read li{margin-bottom:8px}
@media (min-width:900px){.shp-bulk{grid-template-columns:420px minmax(0,620px)}}
@media (min-width:1000px){.shp-grid{grid-template-columns:repeat(auto-fill,minmax(190px,1fr));gap:20px 16px}}
</style>`;
  const info = (id, title, text) => `<div id="${id}w" ${text ? "" : "hidden"}><h3>${title}</h3><p class="shp-pre" id="${id}">${esc(text || "")}</p></div>`;
  writeLight(SHOP, {
    title: set.open ? "Sell Bulk Pokémon Cards in Singapore | Janks TCG" : "Janks TCG | Pokémon Card Shop in Singapore",
    desc: set.open ? "Sell your Pokémon bulk cards to Janks TCG in Singapore, or buy singles from the shop. Posted, no meetups." : "Janks TCG in Singapore: Pokémon singles for sale, posted to you.",
    crumbs: [["Shops", "shops/"], ["Janks TCG", SHOP]],
    body: `${SHOP_CSS}<div id="shp" ${set.colour ? `style="--shpc:${esc(set.colour)}"` : ""}>
<div class="shp-banner" id="banner_" ${set.banner_url ? `style="background-image:url('${esc(set.banner_url)}')"` : ""}></div>
<div class="shp-id"><img id="ava" src="${esc(set.avatar_url || "/shop-avatar.png")}" alt="Janks TCG" width="80" height="80"><h1>Janks <span class="acc">TCG</span></h1></div>
<p class="sub" id="tagline">${esc(set.tagline || tagline(set.open))}</p>
<div class="shp-acts"><a class="btn pri" id="msg" href="https://t.me/${esc(tg)}" target="_blank" rel="noopener"><span class="pkb" aria-hidden="true"></span>Message the shop</a><button class="btn" type="button" id="share">Share shop</button></div>
<div id="manage" class="shp-acts" hidden><a class="btn sm" href="/profile/?tab=shop"><span class="pkb" aria-hidden="true"></span>Customise shop</a><a class="btn sm" href="/sell/"><span class="pkb" aria-hidden="true"></span>List cards</a><a class="btn sm" href="/me/"><span class="pkb" aria-hidden="true"></span>My listings</a></div>
<div class="panel shp-pre" id="shopnote" ${set.note ? "" : "hidden"}>${esc(set.note || "")}</div>
<div id="show" class="shp-show" hidden><h2><span class="pkb" aria-hidden="true"></span>Showcase</h2><div></div></div>
<div class="shp-tabs" role="tablist"><button type="button" class="btn pri" data-tab="buy">Buy cards</button><button type="button" class="btn" data-tab="sell" ${set.open ? "" : "hidden"}>Sell us bulk</button><button type="button" class="btn" data-tab="info">Info</button></div>

<section data-pane="buy"><div class="shp-tools"><input type="search" id="find" placeholder="Search this shop" aria-label="Search this shop"><select id="sort" aria-label="Sort"><option value="new">Newest</option><option value="low">Price: low first</option><option value="high">Price: high first</option></select></div>
<div id="stock" class="shp-grid"></div>
<p id="nostock" role="status">Loading cards…</p>
<p><button type="button" class="btn" id="more_" hidden>Show more</button></p></section>

<section data-pane="sell" hidden>
<div class="shp-bulk"><div id="est"><h2>What we pay</h2>
<div id="calc">${buys.map((o, i) => `<label class="shp-row"><span>${esc(o.n)}<br><small>${esc(priceLine(o))}</small></span><input type="number" min="0" step="${o.u === "kg" ? "0.1" : "1"}" inputmode="decimal" placeholder="${o.u === "kg" ? "kg" : "qty"}" data-k="${i}"></label>`).join("")}</div>
<div class="shp-total"><span>About <b id="total">S$0.00</b></span><a class="btn pri" id="offer" href="https://t.me/${esc(tg)}" target="_blank" rel="noopener"><span class="pkb" aria-hidden="true"></span>Send on Telegram</a></div>
<p class="small">Posted only, no meetups. You pay postage both ways. Please wait for our OK before posting.</p></div>
<div class="shp-read"><details open><summary>Before you send</summary><ul><li><b>English or Japanese?</b> We buy both. Anything else, ask first.</li>
<li><b>Playable condition?</b> Take out water damaged, creased, bent or written-on cards. No fakes.</li>
<li><b>Code cards and basic energy taken out?</b> We don't buy them.</li></ul><p class="small">Anything else (Chinese cards, plain rares, higher hits): ask first. The final amount follows the weight and the checks. Nothing is sent until you press send in Telegram.</p></details>
<details><summary>How selling works</summary><ol><li><b>Check the rates.</b> Type your counts above to see an estimate.</li>
<li><b>Tell us what you have on Telegram.</b> Give the language and how many of each type, a photo of the whole lot on a scale showing the weight, and a photo of any ex or holo you want counted.</li>
<li><b>Wait for our OK.</b> We agree on a price in chat. Please don't post anything before that.</li>
<li><b>Pack and post it by tracked mail.</b> Bag each type separately, with English and Japanese apart. <b>You pay the postage both ways</b> (sending it in, and the return if the cards go back), and the parcel is your risk until it reaches us. <b>No meetups.</b></li>
<li><b>We check it.</b> Unboxing is filmed in one take, then we check condition and weigh the cards (about 1.77 g each, so 1,000 cards is about 1.8 kg). Up to 5% short is fine; past that the price drops by the missing weight.</li>
<li><b>Get paid.</b> PayNow within 24 hours of your parcel arriving. If something's off, we offer a new price first: take it, or have the cards sent back at your cost.</li></ol></details></div></div></section>

<section data-pane="info" hidden><div class="panel">
<h2 style="margin-top:0">About the shop</h2><p class="shp-pre" id="about">${esc(set.about || ABOUT)}</p>
<h3>Buying a card</h3><p>Tap a card, or message the shop with what you want. Orders are posted, with no meetups.</p>
${info("postage", "Postage", set.postage)}${info("payment", "Payment", set.payment)}
</div></section>
</div>
<script>(() => { const UNITS = ${JSON.stringify(UNITS)}; let B = ${JSON.stringify(buys).replace(/</g, "\\u003c")}; const $ = id => document.getElementById(id), box = $("calc");
let tg = ${JSON.stringify(tg)}, all = [], shown = 24, state = "loading";   // loading -> ready, or failed
${LABEL_CODE}
const msgLink = () => { let t = 0; const got = [];
  box.querySelectorAll("input").forEach(i => { const o = B[i.dataset.k], q = Math.max(0, o.u === "kg" ? +i.value || 0 : Math.floor(+i.value || 0)); if (!q) return;
    t += q * (+o.p || 0) / (o.u === "100" ? 100 : o.u === "1000" ? 1000 : 1); got.push((o.u === "kg" ? q + " kg of " : q + " x ") + o.n + (o.c ? " (" + o.c + ")" : "")); });
  $("total").textContent = "S$" + t.toFixed(2);
  $("offer").href = "https://t.me/" + tg + (got.length ? "?text=" + encodeURIComponent("Hi, I have bulk to sell:\\n" + got.join("\\n") + "\\nEstimate: S$" + t.toFixed(2)) : "");
  $("msg").href = "https://t.me/" + tg; };
box.addEventListener("input", msgLink);
const tabs = [...document.querySelectorAll("[data-tab]")];
const show = t => { if (!tabs.some(b => b.dataset.tab === t && !b.hidden)) t = "buy";
  tabs.forEach(b => { b.classList.toggle("pri", b.dataset.tab === t); b.setAttribute("aria-selected", b.dataset.tab === t); b.setAttribute("role", "tab"); });
  document.querySelectorAll("[data-pane]").forEach(p => { p.hidden = p.dataset.pane !== t; }); };
tabs.forEach(b => b.onclick = () => { history.replaceState(null, "", "#" + b.dataset.tab); show(b.dataset.tab); });
addEventListener("hashchange", () => show(location.hash.slice(1))); show(location.hash.slice(1));
$("share").onclick = async () => { const url = "${BASE}${SHOP}"; try { if (navigator.share) await navigator.share({ title: "Janks TCG", url }); else { await navigator.clipboard.writeText(url); $("share").textContent = "Link copied"; } } catch {} };
try { const k = Object.keys(localStorage).find(k => /^sb-[a-z0-9]+-auth-token$/.test(k)); if (JSON.parse(localStorage.getItem(k))?.user?.id === "${OWNER}") $("manage").hidden = false; } catch {}
const cell = (t, c, x) => { const e = document.createElement(t); if (c) e.className = c; if (x) e.textContent = x; return e; };
const draw = () => { if (state !== "ready") { $("nostock").textContent = state === "failed" ? "Couldn't load the cards just now. Please refresh the page to try again." : "Loading cards…"; return; }
  const q = $("find").value.trim().toLowerCase(), by = $("sort").value;
  const list = all.filter(l => !q || [l.card_name, l.set_code, l.set_name, l.card_number].join(" ").toLowerCase().includes(q));
  if (by !== "new") list.sort((a, b) => by === "low" ? a.price - b.price : b.price - a.price);
  $("stock").textContent = "";
  for (const l of list.slice(0, shown)) {
    const a = cell("a"); a.href = "/?l=" + encodeURIComponent(l.id);
    const src = (l.photos || [])[0] || l.image_url;
    if (src) { const i = cell("img"); i.src = src; i.alt = l.card_name; i.loading = "lazy"; a.append(i); } else a.append(cell("span", "shp-nopic small", "No picture"));
    a.append(cell("b", "", l.card_name), cell("div", "small", [l.set_code || setLabel(l.set_name), l.card_number, l.variant === "Normal" ? "" : l.variant].filter(Boolean).join(" · ")), cell("div", "", (+l.price ? "S$" + (+l.price).toFixed(2) : freeLabel(l)) + (l.qty > 1 ? " × " + l.qty : "")));
    $("stock").append(a);
  }
  $("more_").hidden = list.length <= shown; $("nostock").hidden = !!list.length; $("nostock").textContent = all.length ? "No card matches that search." : "Nothing listed yet. Check back soon.";
};
// highlighted: the highest-priced cards with a picture
const showcase = () => { const top = all.filter(l => (l.photos || [])[0] || l.image_url).sort((a, b) => b.price - a.price).slice(0, 6), box = $("show").lastElementChild;
  $("show").hidden = !top.length; box.textContent = "";
  for (const l of top) { const a = cell("a"); a.href = "/?l=" + encodeURIComponent(l.id); const i = cell("img"); i.src = (l.photos || [])[0] || l.image_url; i.alt = l.card_name; i.loading = "lazy";
    a.append(i, cell("b", "", l.card_name), cell("div", "", +l.price ? "S$" + (+l.price).toFixed(2) : freeLabel(l))); box.append(a); } };
$("find").oninput = () => { shown = 24; draw(); }; $("sort").onchange = draw; $("more_").onclick = () => { shown += 24; draw(); };
fetch("${DB}/rest/v1/listings?shop_id=eq.janks-tcg&status=eq.active&expires_at=gt." + new Date().toISOString() + "&select=id,card_name,set_code,set_name,card_number,variant,price,qty,image_url,photos,notes&order=created_at.desc,id.desc&limit=1000", { headers: { apikey: "${KEY}" } }).then(r => { if (!r.ok) throw new Error(r.status); return r.json(); }).then(list => { all = list; state = "ready"; draw(); showcase(); }).catch(() => { if (state !== "ready") { state = "failed"; draw(); } });
fetch("${DB}/rest/v1/shop_settings?id=eq.janks-tcg&select=*", { headers: { apikey: "${KEY}" } }).then(r => r.ok ? r.json() : []).then(([s]) => { if (!s) return;
  // the owner's latest list, without waiting for the next site rebuild
  if (Array.isArray(s.buy_options)) { B = s.buy_options; box.textContent = "";
    B.forEach((o, i) => { const row = cell("label", "shp-row"), name = cell("span"), q = cell("input");
      name.append(o.n, cell("br"), cell("small", "", "S$" + (+o.p || 0).toFixed(2) + " " + (UNITS[o.u] || "") + (o.c ? " · " + o.c : "")));
      Object.assign(q, { type: "number", min: "0", step: o.u === "kg" ? "0.1" : "1", inputMode: "decimal", placeholder: o.u === "kg" ? "kg" : "qty" }); q.dataset.k = i;
      row.append(name, q); box.append(row); }); }
  if (s.telegram) tg = s.telegram; msgLink();
  tabs.find(b => b.dataset.tab === "sell").hidden = !s.open; show(location.hash.slice(1));
  if (s.colour) $("shp").style.setProperty("--shpc", s.colour);
  $("banner_").style.backgroundImage = s.banner_url ? "url('" + encodeURI(s.banner_url) + "')" : "";
  $("ava").src = s.avatar_url || "/shop-avatar.png";
  $("tagline").textContent = s.tagline || (s.open ? ${JSON.stringify(tagline(true))} : ${JSON.stringify(tagline(false))}); $("about").textContent = s.about || ${JSON.stringify(ABOUT)};
  for (const k of ["postage", "payment"]) { $(k).textContent = s[k] || ""; $(k + "w").hidden = !s[k]; }
  $("shopnote").textContent = s.note || ""; $("shopnote").hidden = !s.note;
}).catch(() => {}); })();</script>
${NAV}`,
  });
  // GitHub Pages can't redirect on the server, so the old address is a small page that sends visitors on (left out of the sitemap).
  mkdirSync(`public/${OLD_SHOP}`, { recursive: true });
  writeFileSync(`public/${OLD_SHOP}index.html`, `<!doctype html>
<html lang="en-SG"><head><meta charset="utf-8"><title>Janks TCG</title>
<link rel="canonical" href="${BASE}${SHOP}">
<meta http-equiv="refresh" content="0; url=/${SHOP}">
<script>location.replace("/${SHOP}" + location.search + location.hash)</script>
</head><body><p><a href="/${SHOP}">Janks TCG has moved here</a></p></body></html>
`);
  // shops the admin has verified show up here as soon as they are switched on, without waiting for a rebuild
  const VERIFIED = `<script>fetch(${JSON.stringify(DB + "/rest/v1/verified_shops?select=user_id,shop_name,address,hours&order=verified_at")}, { headers: { apikey: ${JSON.stringify(KEY)} } }).then(r => r.ok ? r.json() : []).then(list => { for (const s of list) {
const el = (t, text, parent) => { const n = document.createElement(t); if (text) n.textContent = text; parent.appendChild(n); return n; };
const box = el("div", "", document.getElementById("more")); box.className = "panel";
const a = el("a", s.shop_name + " \u2713 Verified", el("h2", "", box)); a.href = "/seller/?id=" + encodeURIComponent(s.user_id);
el("p", [s.address, s.hours].filter(Boolean).join(" \u00b7 "), box); } }).catch(() => {});</script>`;
  writeLight("shops/", {
    title: "Pokémon Card Shops | Janks Market SG", desc: "Shops on Janks Market SG, the Pokémon card marketplace for Singapore.",
    crumbs: [["Shops", "shops/"]],
    body: `${head("Shops", "Shops on", "Janks Market", "Card shops and buyers on the site.")}
<div class="panel"><h2 style="margin-top:0"><a href="/${SHOP}">Janks TCG</a></h2><p>${set.open ? "Sells singles, and buys Pokémon bulk in English and Japanese." : "Sells singles."} Run by the site owner.</p><a class="btn pri" href="/${SHOP}">Visit shop</a> ${set.open ? `<a class="btn" href="/${SHOP}#sell">Sell us your bulk</a>` : ""}</div>
<div id="more"></div>
<p class="small">Run a card shop? <a href="/feedback/">Tell us</a> to get it listed here.</p>
${VERIFIED}
${NAV}`,
  });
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
  const q = "/?q=" + encodeURIComponent(name);
  const n = list.length, cards = n === 1 ? "1 copy" : `${n} copies`;
  stamp(`card/${k}/`, list);
  const priced = list.filter(r => +r.price > 0).sort((a, b) => a.price - b.price);
  const middle = priced.length ? (+priced[(priced.length - 1) >> 1].price + +priced[priced.length >> 1].price) / 2 : 0;
  const answer = !priced.length ? "" : `<h2>How much is ${esc(name)} in Singapore?</h2>
<p>${priced.length === 1 ? `One priced copy is listed right now, at ${money(+priced[0].price)}${priced[0].set_name ? ` (${esc(priced[0].set_name)})` : ""}.`
    : `The cheapest of ${priced.length} priced copies listed right now is ${money(+priced[0].price)}${priced[0].set_name ? ` (${esc(priced[0].set_name)})` : ""}, and the middle asking price across all sets and printings is ${money(middle)}.`} These are sellers' asking prices, not confirmed sales. The <a href="/price/?q=${encodeURIComponent(name)}">price checker</a> compares them with sold history and the market price.</p>`;
  writeLight(`card/${k}/`, {
    title: `${name} Pokémon Card Singapore${lo ? ` from ${money(lo)}` : ""} | Janks Market SG`,   // kept near 60 characters so Google doesn't cut it off
    // the sets (and a number or two) are what people type into Google next to the name, so say them; keep it under ~158 characters so it isn't cut off
    desc: (d => d.length <= 158 ? d : d.slice(0, 157).replace(/[ ,.;:]+\S*$/, "") + "…")(`${name}${inSets.length ? ` (${inSets.slice(0, 2).join(", ")}${inSets.length > 2 ? " and more" : ""})` : ""}: ${cards} listed by Singapore players, ${lo === hi ? money(lo) : range(list)}. ${inSets.length ? "Buy direct from local sellers." : "Buy direct from local sellers, meet up or mail."} Free to list, no fees.`),
    crumbs: [["Cards for sale", "cards/"], [name, `card/${k}/`]],
    ld: [{ "@context": "https://schema.org", "@type": "Product", name: `${name} (Pokémon TCG)`, ...(img ? { image: img } : {}),
      brand: { "@type": "Brand", name: "Pokémon TCG" }, category: "Trading cards",
      offers: { "@type": "AggregateOffer", priceCurrency: "SGD", lowPrice: lo.toFixed(2), highPrice: hi.toFixed(2), offerCount: n, availability: "https://schema.org/InStock", url: BASE + `card/${k}/` } }],
    body: `${head("Card", esc(name), "for sale", `${cards} of ${esc(name)} listed by players in Singapore right now, ${lo === hi ? (lo ? `at ${money(lo)}` : "free to claim") : `from ${moneyIn(lo)} to ${money(hi)}`}${inSets.length ? `. Sets: ${inSets.map(s => setPage.has(s) ? `<a href="${setPage.get(s)}">${esc(s)}</a>` : esc(s)).join(", ")}` : ""}. Prices are in Singapore dollars and you deal with the seller directly, with no fees.`)}
<div class="panel">${img ? `<img class="card" src="${esc(img)}" alt="${esc(name)} Pokémon card" width="150" height="209">` : ""}
<p class="cbtns"><a class="btn pri" href="${q}">See photos and message the seller</a>${(pokeLinks.get(k) || []).map(p => `<a class="btn" href="/pokemon/${p.slug}/">All ${esc(p.name)} cards</a>`).join("")}<a class="btn" href="/sell/">Sell yours free</a></p>
<h2>Every copy for sale</h2>
<div class="tw">${table(list, true)}</div>
${answer}
<p class="upd">Listings change daily. This page was updated ${today}.</p></div>`,
  });
}

/* ---------- Pokémon pages: inside the site itself, so they get its header, search bar, account menu and all 10 themes ---------- */
// The page is the app (index.html) with the Pokémon content in its search-engine block; the app shows that block as the
// page (see viewPoke in index.html) instead of opening Browse. Its styles are the .pkpage rules in index.html.
const writePoke = (path, { body, crumbs = [], ...o }) => write(path, { ...o, crumbs, data: { pk: path },
  body: `<div class="pkpage">\n${body}\n</div>` });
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
  stamp(path, all);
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
    crumbs: [["Pokédex", "pokemon/"], [p.name, path]],
    image: artwork(p.id),
    ld: [{ "@context": "https://schema.org", "@type": "CollectionPage", name: `${p.name} cards for sale in Singapore`, url: BASE + path,
      mainEntity: { "@type": "ItemList", numberOfItems: versions.length,
        itemListElement: versions.map((v, i) => ({ "@type": "ListItem", position: i + 1, name: `${v.name} (Pokémon TCG)`, url: BASE + `card/${v.k}/` })) } }],
    body: `${head("Pokédex", esc(p.name), "cards", `${n} ${esc(p.name)} ${n === 1 ? "card" : "cards"} for sale from players in Singapore right now, across ${versions.length} versions, ${range(all)}. Pick a version to see every copy, then message the seller directly. No fees.`)}
<section class="panel dex" style="--t1:${t1};--t2:${t2}">
<div class="art"><img src="${artwork(p.id)}" alt="${esc(p.name)} official artwork" width="200" height="200" fetchpriority="low"></div>
<div><div class="head"><span class="no">#${String(p.id).padStart(4, "0")}</span><h2>${esc(p.name)}</h2>${p.genus ? `<p class="genus">${esc(p.genus)}</p>` : ""}
<div class="tys">${p.types.map(typeChip).join("")}${p.rank ? `<span class="rank">${p.rank === "mythical" ? "Mythical" : "Legendary"}</span>` : ""}</div></div>
<div class="facts"><div><b>Height</b>${(p.h / 10).toFixed(1)} m</div><div><b>Weight</b>${(p.w / 10).toFixed(1)} kg</div><div><b>Debut</b>Gen ${ROMAN[p.gen]} · ${REGION[p.gen]}</div></div>
<div class="stats" aria-label="Base stats">${p.stats.map((v, i) => `<span class="k">${STAT_NAMES[i]}</span><span class="v">${v}</span><span class="bar"><i style="width:${Math.min(100, v / 1.8).toFixed(0)}%;--c:${statColor(v)}"></i></span>`).join("")}
<span class="k">Total</span><span class="v">${p.stats.reduce((a, b) => a + b, 0)}</span><span></span></div>
${evo}</div>
</section>
<div class="panel"><p class="about">${about}</p>
<h2>${versions.length} versions on sale</h2>
<div class="vers" style="--t1:${t1};--t2:${t2}">${versions.map(v => `<a class="ver" href="/card/${v.k}/">${v.img ? `<img src="${esc(v.img)}" alt="${esc(v.name)} card" width="62" height="86" loading="lazy">` : `<span class="ph" aria-hidden="true"><img src="${sprite(p.id)}" alt="" width="56" height="56" loading="lazy"></span>`}
<span><b>${esc(v.name)}</b><span class="pr">${v.lo === v.hi ? money(v.lo) : `${money(v.lo)} to ${money(v.hi)}`}</span>${v.l.length === 1 ? "1 copy" : `${v.l.length} copies`}${v.sets.length ? ` · ${esc(v.sets.slice(0, 2).join(", "))}${v.sets.length > 2 ? ` +${v.sets.length - 2}` : ""}` : ""}</span></a>`).join("\n")}</div>
<p class="cbtns"><a class="btn pri" href="/?q=${encodeURIComponent(p.name)}">See photos and message sellers</a><a class="btn" href="/sell/">Sell your ${esc(p.name)} here</a></p>
<h2>Every ${esc(p.name)} listing</h2>
<div class="tw">${table([...all].sort((a, b) => a.price - b.price || a.card_name.localeCompare(b.card_name)), true)}</div>
<p class="upd">Listings change daily. This page was updated ${today}. Pokémon facts from <a href="https://pokeapi.co/">PokéAPI</a>.</p></div>`,
  });
}
stamp("pokemon/", rows); stamp("artist/", rows);
if (pokePages.length) writePoke("pokemon/", {
  title: "Pokédex: Pokémon Cards for Sale in Singapore by Pokémon | Janks Market SG",
  desc: `Find every card of your favourite Pokémon on sale in Singapore: ${pokePages.map(x => x.p.name).slice(0, 6).join(", ")} and ${pokePages.length - 6} more. Free to list, no fees.`,
  crumbs: [["Pokédex", "pokemon/"]],
  body: `${head("Cards by Pokémon", "The", "Pokédex", `Every card of one Pokémon in one place, from cheap janks to chase cards, all for sale from players in Singapore. ${pokePages.length} Pokémon have more than one card on sale right now.`)}
<div class="panel"><div class="pkgrid">${pokePages.map(({ p, cards }) => `<a href="/pokemon/${p.slug}/"><img src="${sprite(p.id)}" alt="" width="72" height="72" loading="lazy">${esc(p.name)}<small>${cards.size} versions</small></a>`).join("\n")}</div>
<p class="cbtns"><a class="btn pri" href="/cards/">Every card for sale</a><a class="btn" href="/cheap-pokemon-cards/">Cheap cards under S$1</a></p></div>`,
});

/* ---------- artist pages: every card on sale drawn by one illustrator ---------- */
// The illustrator comes from card_meta (filled by the card lookups), matched on ext_card_id. Collectors search by artist
// ("danciao pokemon cards"), and an artist page gathers cards from many sets that no other page puts together.
// card_meta needs the public read policy in supabase/card_meta_public.sql; without it these pages are skipped.
const ARTIST_MIN = 2;   // an artist gets a page once this many different cards of theirs are on sale
async function artistRows() {
  if (process.env.CARD_META_JSON) return JSON.parse(readFileSync(process.env.CARD_META_JSON, "utf8"));   // local test builds
  return readAll("card_meta", { select: "ext_card_id,illustrator", illustrator: "not.is.null", order: "ext_card_id.asc" });
}
let metaRows = [];
try { metaRows = await artistRows(); } catch (e) { console.warn("artist pages skipped:", e.message); }
const artistOf = new Map(metaRows.filter(m => m.ext_card_id && m.illustrator && m.illustrator.trim()).map(m => [m.ext_card_id, m.illustrator.trim()]));
const byArtist = new Map();
for (const r of rows) {
  const a = artistOf.get(r.ext_card_id), k = a && slug(a), ck = slug(r.card_name);
  if (!k || !ck) continue;
  if (!byArtist.has(k)) byArtist.set(k, { name: a, cards: new Map() });
  const c = byArtist.get(k).cards; if (!c.has(ck)) c.set(ck, []); c.get(ck).push(r);
}
const artistPages = [...byArtist].filter(([, x]) => x.cards.size >= ARTIST_MIN)
  .sort((a, b) => b[1].cards.size - a[1].cards.size || a[1].name.localeCompare(b[1].name));
const lowest = l => Math.min(...l.map(r => +r.price));
for (const [k, { name, cards }] of artistPages) {
  const path = `artist/${k}/`, all = [...cards.values()].flat(), lo = lowest(all);
  stamp(path, all);
  const versions = [...cards].map(([ck, l]) => ({ ck, name: l[0].card_name, l, lo: lowest(l), hi: Math.max(...l.map(r => +r.price)), img: l.find(official)?.image_url,
    sets: [...new Set(l.map(r => r.set_name).filter(Boolean))] })).sort((a, b) => a.lo - b.lo || a.name.localeCompare(b.name));
  const vlist = versions.map(v => `<a class="ver" href="/card/${v.ck}/">${v.img ? `<img src="${esc(v.img)}" alt="${esc(v.name)} card by ${esc(name)}" width="62" height="86" loading="lazy">` : ""}
<span><b>${esc(v.name)}</b><span class="pr">${v.lo === v.hi ? money(v.lo) : `${money(v.lo)} to ${money(v.hi)}`}</span>${v.l.length === 1 ? "1 copy" : `${v.l.length} copies`}${v.sets.length ? ` · ${esc(v.sets.slice(0, 2).join(", "))}` : ""}</span></a>`).join("\n");
  writeLight(path, {
    title: `${name} Pokémon Cards Singapore${lo ? ` from ${money(lo)}` : ""} | Janks Market SG`,
    desc: `${versions.length} different Pokémon cards illustrated by ${name} on sale from Singapore players (${versions.slice(0, 3).map(v => v.name).join(", ")}${versions.length > 3 ? " and more" : ""}), ${range(all)}. Free to list, no fees.`,
    crumbs: [["Artists", "artist/"], [name, path]],
    ld: [{ "@context": "https://schema.org", "@type": "CollectionPage", name: `${name} Pokémon cards for sale in Singapore`, url: BASE + path,
      mainEntity: { "@type": "ItemList", numberOfItems: versions.length,
        itemListElement: versions.map((v, i) => ({ "@type": "ListItem", position: i + 1, name: `${v.name} (Pokémon TCG)`, url: BASE + `card/${v.ck}/` })) } }],
    body: `${head("Illustrator", esc(name), "cards", `${versions.length} different cards drawn by ${esc(name)} are on sale from players in Singapore right now, ${range(all)}. Tap a card to see every copy, then message the seller directly. No fees.`)}
<div class="panel"><div class="vers">${vlist}</div>
<p class="cbtns"><a class="btn pri" href="/artist/">More artists</a><a class="btn" href="/sell/">Sell your ${esc(name)} cards here</a></p>
<h2>Every listing</h2>
<div class="tw">${table([...all].sort((a, b) => a.price - b.price || a.card_name.localeCompare(b.card_name)), true)}</div>
<p class="upd">Listings change daily. This page was updated ${today}.</p></div>`,
  });
}
if (artistPages.length) writeLight("artist/", {
  title: "Pokémon Cards by Artist: Illustrators on Sale in Singapore | Janks Market SG",
  desc: `Find Pokémon cards by illustrator from Singapore sellers: ${artistPages.slice(0, 5).map(([, x]) => x.name).join(", ")}${artistPages.length > 5 ? ` and ${artistPages.length - 5} more` : ""}. Free to list, no fees.`,
  crumbs: [["Artists", "artist/"]],
  body: `${head("Cards by illustrator", "Pokémon card", "artists", `Collect by artist? These ${artistPages.length} illustrators each have more than one card on sale from players in Singapore right now.`)}
<div class="panel"><ul>
${artistPages.map(([k, x]) => `<li><a href="/artist/${k}/">${esc(x.name)}</a> (${x.cards.size} cards, from ${moneyIn(lowest([...x.cards.values()].flat()))})</li>`).join("\n")}
</ul>
<p class="cbtns"><a class="btn pri" href="/cards/">Every card for sale</a><a class="btn" href="/pokemon/">Cards by Pokémon</a></p></div>`,
});

/* ---------- price pages: everything on sale under S$2, S$5 and S$10, cheapest first ---------- */
const PRICE_CAPS = [2, 5, 10];
for (const cap of PRICE_CAPS) {
  const list = rows.filter(r => +r.price > 0 && +r.price <= cap).sort((a, b) => a.price - b.price || a.card_name.localeCompare(b.card_name));
  if (list.length < 20) continue;   // too few to be worth a page
  const path = `cards/under-${cap}/`;
  stamp(path, list);
  writeLight(path, {
    title: `Pokémon Cards Under S$${cap} in Singapore from ${money(+list[0].price)} | Janks Market SG`,
    desc: `${list.length} Pokémon TCG cards under S$${cap} from Singapore players: English and Japanese singles, holos and ex cards. Buy direct, meet up or mail. Free to list, no fees.`,
    crumbs: [["Cards for sale", "cards/"], [`Under S$${cap}`, path]],
    body: `${head(`Under S$${cap}`, "Pokémon cards", `under S$${cap}`, `${list.length} cards listed by players in Singapore for S$${cap} or less, cheapest first. Tap a card to see every copy for sale, then message the seller.`)}
<div class="panel"><p class="cbtns">${PRICE_CAPS.filter(c => c !== cap).map(c => `<a class="btn" href="/cards/under-${c}/">Under S$${c}</a>`).join("")}<a class="btn" href="/cheap-pokemon-cards/">Playables under S$1</a></p>
<div class="tw">${table(list.slice(0, 1000), true)}</div>
<p class="upd">Listings change daily. This page was updated ${today}.</p></div>`,
  });
}

// cheap playables, the searches janks are for
const cheap = rows.filter(r => r.playable && +r.price > 0 && +r.price <= 1).sort((a, b) => a.price - b.price || a.card_name.localeCompare(b.card_name));
stamp("cheap-pokemon-cards/", cheap);
writeLight("cheap-pokemon-cards/", {
  title: "Cheap Pokémon Cards in Singapore: Janks Under S$1 | Janks Market SG",
  desc: `${cheap.length || "Hundreds of"} playable Pokémon TCG cards under S$1 from Singapore sellers. Cheap trainers, Pokémon and deck staples. Free to list, no fees.`,
  crumbs: [["Cards for sale", "cards/"], ["Cheap Pokémon cards", "cheap-pokemon-cards/"]],
  body: `${head("Janks under S$1", "Cheap Pokémon", "cards", `Building a deck does not have to cost much. These ${cheap.length} playable cards are listed by players in Singapore for S$1 or less. "Janks" is local slang for cheap cards that still see play. Tap a card to see every copy for sale, then message the seller to meet up or mail.`)}
<div class="panel"><p class="cbtns"><a class="btn pri" href="/deck/">Paste a decklist to find all your cards</a><a class="btn" href="/sell/">Sell your janks here</a></p>
${cheap.length ? `<div class="tw">${table(cheap, true)}</div>` : "<p>No cards under S$1 right now. <a href=\"/cards/\">See every card for sale</a>.</p>"}
<p class="upd">Updated ${today}.</p></div>`,
});

// where-to-buy guide: evergreen, no dates that go stale
writeLight("guides/where-to-buy-pokemon-cards-singapore/", {
  title: "Where to Buy Pokémon Cards in Singapore: Shops, Shows, Online",
  desc: "Where to buy Pokémon TCG cards in Singapore: local card shops and play spaces, card shows, Telegram groups, Carousell and Janks Market SG, plus tips to avoid scams.",
  crumbs: [["Where to buy Pokémon cards", "guides/where-to-buy-pokemon-cards-singapore/"]],
  ld: [{ "@context": "https://schema.org", "@type": "Article", headline: "Where to buy Pokémon cards in Singapore", dateModified: today,
    author: { "@type": "Organization", name: "Janks Market SG", url: BASE }, publisher: { "@type": "Organization", name: "Janks Market SG", url: BASE } }],
  body: `${head("Guide", "Where to buy", "Pokémon cards", `Singapore has three good places to buy Pokémon TCG cards: card shops that also run play nights, weekend card shows, and online groups where players sell singles. Which one suits you depends on whether you want sealed packs, a specific single, or cheap cards for a deck.`)}
<div class="panel"><h2>Card shops and play spaces</h2>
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
<p class="cbtns"><a class="btn pri" href="/cards/">Browse cards for sale</a><a class="btn" href="/cheap-pokemon-cards/">Cheap cards under S$1</a><a class="btn" href="/guides/sell-pokemon-cards-singapore/">Selling instead?</a></p>
<h2>Avoiding scams</h2>
<ul>
<li>Meet in a public place, like an MRT station or mall, and check the card before you pay.</li>
<li>For mailed cards, be careful with sellers who have no history, and with prices far below the market.</li>
<li>Pay with PayNow only once you are sure who you are dealing with. Avoid paying a deposit to hold a card from a stranger.</li>
<li>Check that the name on the PayNow account matches the seller.</li>
</ul>
<p class="upd">Updated ${today}.</p></div>`,
});

// selling guide: the other half of the search ("where to sell pokemon cards singapore"). No rates or claims that go stale.
writeLight("guides/sell-pokemon-cards-singapore/", {
  title: "Where to Sell Pokémon Cards in Singapore | Janks Market SG",
  desc: "Where to sell Pokémon cards in Singapore: list singles free, post in Telegram groups or Carousell, try shops and card shows, or sell your bulk by post.",
  crumbs: [["Where to sell Pokémon cards", "guides/sell-pokemon-cards-singapore/"]],
  ld: [{ "@context": "https://schema.org", "@type": "Article", headline: "Where to sell Pokémon cards in Singapore", dateModified: today,
    author: { "@type": "Organization", name: "Janks Market SG", url: BASE }, publisher: { "@type": "Organization", name: "Janks Market SG", url: BASE } }],
  body: `${head("Guide", "Where to sell", "Pokémon cards", `Which place suits you depends on what you have. Sell good singles one by one to other players, and sell a big pile of commons as one lot.`)}
<div class="panel"><h2>Singles: list them to other players</h2>
<p><a href="/sell/">Listing on Janks Market SG</a> is free, with no commission. Add one card with photos, or paste a whole binder list or spreadsheet. Buyers message you on Telegram, WhatsApp or Carousell and you meet up or post the card.</p>
<p>Telegram buy and sell groups and Carousell also reach many local buyers. Post a clear photo, the set and card number, the condition and the price.</p>
<h2>Bulk: sell it as one lot</h2>
<p>Commons, uncommons and holos are rarely worth listing one at a time. <a href="/shops/janks-tcg/">Janks TCG</a>, run by the owner of this site, shows what it buys and pays, by post. Card shops may also buy bulk, so ask before you bring it.</p>
<h2>Shops and card shows</h2>
<p>A shop or a show table is quick, but a buyer who has to resell usually offers less than a player would pay you directly.</p>
<h2>Price it first</h2>
<p>The <a href="/price/">price checker</a> shows recent sold and claimed prices in Singapore next to the market price.</p>
<h2>Staying safe</h2>
<ul>
<li>Meet in a public place, like an MRT station or mall.</li>
<li>Check the money has reached your account before you hand over or post a card. A screenshot is not proof.</li>
<li>Use tracked mail and keep a photo of what you packed.</li>
</ul>
<p class="cbtns"><a class="btn pri" href="/sell/">List your cards free</a><a class="btn" href="/guides/where-to-buy-pokemon-cards-singapore/">Where to buy</a></p>
<p class="upd">Updated ${today}.</p></div>`,
});

/* ---------- English set list snapshot, so the set tracker opens without waiting on pokemontcg.io ---------- */
try {
  const r = await fetch("https://api.pokemontcg.io/v2/sets?pageSize=250&select=id,name,series,ptcgoCode,releaseDate,printedTotal,total", { signal: AbortSignal.timeout(60000) });
  if (!r.ok) throw new Error(`pokemontcg.io said ${r.status}`);
  const d = (await r.json()).data || []; if (d.length < 100) throw new Error(`only ${d.length} sets`);
  mkdirSync("public/data", { recursive: true }); writeFileSync("public/data/sets.json", JSON.stringify(d));
  console.log(`sets snapshot: ${d.length} sets`);
} catch (e) { console.warn("sets snapshot skipped:", e.message); }

/* ---------- questions buyers and sellers ask, answered in one place ---------- */
// Plain question-and-answer text, for search and for AI answers. Only say what the site really does (see About, Sell and Shop).
let shopOpen = true;
try { shopOpen = (await readAll("shop_settings", { select: "open", id: "eq.janks-tcg" }))[0]?.open ?? true; } catch (e) { console.warn("shop settings skipped:", e.message); }
const FAQ = [
  ["Where can I buy Pokémon cards in Singapore?", `On Janks Market SG you can search cards listed by players in Singapore, with prices in SGD, and message the seller directly. Card shops, card shows, Telegram groups and Carousell are other options.`, `<a href="/cards/">Cards for sale</a> · <a href="/guides/where-to-buy-pokemon-cards-singapore/">Guide: where to buy</a>`],
  ["How do I buy a card on Janks Market SG?", `Find the card, then message the seller on Telegram, WhatsApp or Carousell. You agree the price, delivery and payment with the seller, and meet up or have it posted. The site never holds money or cards.`, `<a href="/cards/">Browse cards</a>`],
  ["Are there any fees?", `No. Listing is free, there is no commission and there are no ads.`, ""],
  ["How do I sell my Pokémon cards?", `Log in with an email code or Telegram. Add cards one at a time with photos, or paste a whole binder, bulk list or spreadsheet and set prices as a percentage of TCGplayer market.`, `<a href="/sell/">Sell for free</a>`],
  ["How much is my Pokémon card worth?", `The price checker shows what sellers in Singapore ask, recent sold or claimed prices, and the TCGplayer market price to compare. An asking price is not a confirmed sale.`, `<a href="/price/">Price checker</a>`],
  ["How do I avoid scams?", `Prefer meetups in public places, or tracked mail for anything over about S$20. For mailed orders, pay in a way that gives you buyer protection or deal with sellers who have reviews elsewhere. Ask for a photo with today's date or the seller's name for higher-value cards, and be wary of prices that look too good and of anyone pushing you to pay quickly.`, `<a href="/about/">Safety tips</a>`],
  ["What are janks?", `"Janks" is local slang for cheap cards that still see play.`, `<a href="/cheap-pokemon-cards/">Cheap cards under S$1</a>`],
  ...(shopOpen ? [["Who buys Pokémon bulk cards in Singapore?", `Janks TCG, the shop run by the owner of Janks Market SG, buys English and Japanese bulk. It is by post only, with no meetups. Current rates are on the shop page.`, `<a href="/shops/janks-tcg/#sell">Sell bulk to Janks TCG</a>`]] : []),
  ["Why is my Telegram or Carousell post on the site?", `Posts in Singapore Pokémon Telegram buy and sell groups and Carousell listings may be copied here with a link back to the seller. Telegram sellers can send /remove to the site's bot, and Carousell sellers can use the removal link at the bottom of any page.`, `<a href="/about/">How listings are collected</a>`],
];
writeLight("faq/", {
  title: "Buying and Selling Pokémon Cards in Singapore: FAQ",
  desc: "How to buy and sell Pokémon cards in Singapore on Janks Market SG: fees, prices, safety, bulk cards and removing a listing.",
  crumbs: [["Questions", "faq/"]],
  ld: [{ "@context": "https://schema.org", "@type": "FAQPage", mainEntity: FAQ.map(([q, a]) => ({ "@type": "Question", name: q, acceptedAnswer: { "@type": "Answer", text: a } })) }],
  body: `${head("Questions", "Buying and selling", "Pokémon cards", "Short answers about buying and selling Pokémon cards in Singapore.")}
<div class="panel">${FAQ.map(([q, a, more]) => `<h2>${esc(q)}</h2>\n<p>${esc(a)}${more ? `<br>${more}` : ""}</p>`).join("\n")}</div>
${NAV}`,
});

/* ---------- the shop's cards in the page itself ---------- */
// The shop page fills its grid from the database when it opens, so a visitor without JavaScript (and most AI crawlers) saw
// "Nothing listed yet". Write today's cards into the grid; the page's own script redraws it with the live list.
let shopRows = [];
try {
  shopRows = process.env.SHOP_JSON ? JSON.parse(readFileSync(process.env.SHOP_JSON, "utf8")) : await readAll("listings", {
    select: "id,card_name,set_code,set_name,card_number,price,qty", shop_id: "eq.janks-tcg", status: "eq.active", mod_hold: "eq.false",
    expires_at: "gt." + new Date().toISOString(), order: "created_at.desc,id.desc" });
} catch (e) { console.warn("shop cards skipped:", e.message); }
if (shopRows.length) {
  const file = "public/shops/janks-tcg/index.html";
  const cells = shopRows.slice(0, 200).map(l => `<a href="/?l=${encodeURIComponent(l.id)}"><b>${esc(l.card_name)}</b><div class="small">${esc([l.set_code || l.set_name, l.card_number].filter(Boolean).join(" · "))}</div><div>${+l.price ? "S$" + (+l.price).toFixed(2) : "Free"}${l.qty > 1 ? " × " + l.qty : ""}</div></a>`).join("\n");
  writeFileSync(file, readFileSync(file, "utf8")
    .replace('<div id="stock" class="shp-grid"></div>', () => `<div id="stock" class="shp-grid">${cells}</div>`)
    .replace('<p id="nostock"', '<p id="nostock" hidden'));
}

/* ---------- home page: today's cards and links in the plain-text block ---------- */
// The home page is the app, which shows listings only after JavaScript runs. Put the newest and most listed cards in the block
// the app replaces, so crawlers that don't run it see real cards and can follow them.
if (rows.length) {
  const newestFirst = rows.filter(r => slug(r.card_name) && +r.price > 0).sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
  const item = r => `<li><a href="/card/${slug(r.card_name)}/">${esc(r.card_name)}</a>${r.set_name ? `, ${esc(r.set_name)}` : ""}: ${money(r.price)}</li>`;
  const most = [...byName].sort((a, b) => b[1].length - a[1].length).slice(0, 20);
  const mons = [...pokePages].sort((a, b) => b.cards.size - a.cards.size).slice(0, 20);
  const block = `<h2>Latest Pokémon cards listed in Singapore</h2>
<ul>\n${newestFirst.slice(0, 30).map(item).join("\n")}\n</ul>
<h2>Most listed cards</h2>
<p>${most.map(([k, l]) => `<a href="/card/${k}/">${esc(l[0].card_name)}</a>`).join(" · ")}</p>
${mons.length ? `<h2>Popular Pokémon</h2>\n<p>${mons.map(({ p }) => `<a href="/pokemon/${p.slug}/">${esc(p.name)} cards</a>`).join(" · ")}</p>` : ""}
<p><a href="/faq/">Questions about buying and selling Pokémon cards in Singapore</a></p>`;
  const org = ldTag({ "@context": "https://schema.org", "@type": "Organization", name: "Janks Market SG", url: BASE, logo: BASE + "og.jpg", areaServed: "SG" });
  writeFileSync("public/index.html", readFileSync("public/index.html", "utf8")
    .replace(/(<div class="seo-static">[\s\S]*?)(<\/div><\/main>)/, (_, a, b) => `${a}${block}\n${b}`)
    .replace("</head>", () => org + "\n</head>"));
}

/* ---------- a helpful "not found" page (a card page goes away when its last copy sells) and a summary for AI assistants ---------- */
writeFileSync("public/404.html", `<!doctype html>
<html lang="en-SG"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="dark light"><meta name="robots" content="noindex">
<title>Page not found | Janks Market SG</title>
${BOOT}
<link rel="stylesheet" href="/site.css?v=${ver(APP_CSS)}">
${GC}
</head><body>
<main id="app">
<form class="pksearch" role="search" action="/"><label class="searchbox">${SEARCH_ICON}<input type="search" id="pkq" name="q" placeholder="Search cards, sets or numbers" aria-label="Search" enterkeyhint="search"></label><button class="btn pri">Search</button></form>
<div class="seo-static" data-pk><div class="pkpage cardpage">
${head("Not found", "That page is", "gone", "A card's page goes away when its last copy sells. Search above, or browse what's for sale now.")}
<p class="cbtns"><a class="btn pri" href="/cards/">Cards for sale</a><a class="btn" href="/pokemon/">Cards by Pokémon</a><a class="btn" href="/">Home</a></p>
</div></div>
</main>
</body></html>
`);
writeFileSync("public/llms.txt", `# Janks Market SG

> A free marketplace for Pokémon Trading Card Game cards in Singapore. Players list English, Japanese and Chinese cards with prices in SGD; buyers message sellers directly on Telegram, WhatsApp or Carousell. No fees, and the site never holds money or cards.

Prices on the site are sellers' asking prices, not confirmed sales, and listings change daily.

## Pages
- [Cards for sale](${BASE}cards/): every live listing by set and language
- [Cards by Pokémon](${BASE}pokemon/)
- [Cards by illustrator](${BASE}artist/)
- [Price checker](${BASE}price/): Singapore asking prices, sold or claimed history and market price
- [Cheap cards under S$1](${BASE}cheap-pokemon-cards/)
- [Questions and answers](${BASE}faq/): buying, selling, safety, bulk cards, removing a listing
- [Where to buy Pokémon cards in Singapore](${BASE}guides/where-to-buy-pokemon-cards-singapore/)
- [Janks TCG](${BASE}shops/janks-tcg/): the site owner's shop
- [Sell your cards](${BASE}sell/)
- [About, safety and privacy](${BASE}about/)
- [Sitemap](${BASE}sitemap.xml)
`);

written.push("price/");   // hand-built page (public/price/index.html), kept out of the generator
/* ---------- same header and footer everywhere ---------- */
// Every other page under public/, hand-built ones included, gets the shared header, footer and styles here, so a new page
// needs nothing more than a <main>. Left alone: copies of the app (they already have them), the owner's control room, and
// redirect stubs (no <main>).
const htmlFiles = dir => readdirSync(dir, { withFileTypes: true }).flatMap(e => e.isDirectory() ? htmlFiles(`${dir}/${e.name}`) : e.name.endsWith(".html") ? [`${dir}/${e.name}`] : []);
for (const file of htmlFiles("public")) {
  if (file === "public/index.html" || file.startsWith("public/control/")) continue;
  let page = readFileSync(file, "utf8");
  if (!page.includes("<main") || page.includes('id="modal"')) continue;
  const at = "/" + file.slice("public/".length).replace(/index\.html$/, "");
  const head = HEADER.replace(`<a href="${at}">`, `<a href="${at}" class="on" aria-current="page">`);
  page = /<header>[\s\S]*?<\/header>/.test(page) ? page.replace(/<header>[\s\S]*?<\/header>/, () => head) : page.replace(/<body[^>]*>/, m => m + "\n" + head);
  page = /<footer[\s\S]*?<\/footer>/.test(page) ? page.replace(/<footer[\s\S]*?<\/footer>/, () => FOOTER) : page.replace("</main>", () => "</main>\n" + FOOTER);
  page = page.includes('href="/site.css') ? page.replace(/href="\/site\.css(\?v=[^"]*)?"/, () => `href="/site.css?v=${ver(APP_CSS)}"`) : page.replace("</head>", () => `<link rel="stylesheet" href="/site.css?v=${ver(APP_CSS)}">\n</head>`);
  page = page.includes('src="/shell.js') ? page.replace(/src="\/shell\.js(\?v=[^"]*)?"/, () => `src="/shell.js?v=${ver(SHELL_JS)}"`) : page.replace("</body>", () => `<script src="/shell.js?v=${ver(SHELL_JS)}" defer></script>\n</body>`);
  if (!page.includes('id="modal"')) page = page.replace("</body>", () => EXTRAS + "\n</body>");
  writeFileSync(file, page);
}

writeFileSync("public/sitemap.xml", `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${written.map(p => `  <url><loc>${BASE}${p}</loc>${changed[p] ? `<lastmod>${changed[p]}</lastmod>` : ""}</url>`).join("\n")}
</urlset>
`);
console.log(`pages: ${written.length - 1} (${rows.length} live listings, ${big.length} set pages, ${byName.size} card pages, ${artistPages.length} artist pages)`);
