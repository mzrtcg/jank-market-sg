// Run at deploy (see .github/workflows/pages.yml): copies public/index.html into public/<section>/index.html
// with its own title, description and canonical address, so Google can index each section as its own page.
// The app itself is the same file; it opens the matching section from the address.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
const BASE = "https://janksmarket.sg/";
const PAGES = {
  sets: ["Pokémon Master Set Tracker | Janks Market SG", "Track your Pokémon TCG master sets in English, Japanese and Chinese, and see which missing cards Singapore players are selling."],
  sell: ["Sell Pokémon Cards in Singapore | Janks Market SG", "List your Pokémon TCG cards free in Singapore. Add photos and buyers message you directly. No fees."],
  deck: ["Find Deck Cards from Singapore Sellers | Janks Market SG", "Paste a Pokémon TCG decklist and see which Singapore players have the cards you need."],
  about: ["About Janks Market SG | Free Pokémon Card Marketplace", "How Janks Market SG works: free listings, no fees, buyers and sellers deal directly. Safety tips and privacy."],
  feedback: ["Feedback | Janks Market SG", "Report a bug or suggest an idea for Janks Market SG."],
};
const html = readFileSync("public/index.html", "utf8");
const esc = s => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
for (const [slug, [title, desc]] of Object.entries(PAGES)) {
  const url = `${BASE}${slug}/`;
  const out = html
    .replace(/<title>[^<]*<\/title>/, `<title>${esc(title)}</title>`)
    .replace(/(<meta name="description" content=")[^"]*/, `$1${esc(desc)}`)
    .replace(/(<link rel="canonical" href=")[^"]*/, `$1${url}`)
    .replace(/(<meta property="og:title" content=")[^"]*/, `$1${esc(title)}`)
    .replace(/(<meta property="og:description" content=")[^"]*/, `$1${esc(desc)}`)
    .replace(/(<meta property="og:url" content=")[^"]*/, `$1${url}`);
  mkdirSync(`public/${slug}`, { recursive: true });
  writeFileSync(`public/${slug}/index.html`, out);
}
const today = new Date().toISOString().slice(0, 10);
writeFileSync("public/sitemap.xml", `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${["", ...Object.keys(PAGES).map(s => s + "/")].map(p => `  <url><loc>${BASE}${p}</loc><lastmod>${today}</lastmod></url>`).join("\n")}
</urlset>
`);
console.log("section pages:", Object.keys(PAGES).join(", "));
