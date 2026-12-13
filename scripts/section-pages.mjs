// Run at deploy (see .github/workflows/pages.yml): copies public/index.html into public/<section>/index.html
// with its own title, description and canonical address, so Google can index each section as its own page.
// The app itself is the same file; it opens the matching section from the address.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
const BASE = "https://janksmarket.sg/";
const PAGES = {
  sets: ["Pokémon TCG master set tracker - Janks Market SG", "Track your Pokémon TCG master sets - English, Japanese and Chinese - including holos and reverse holos, and see which missing cards players in Singapore are selling."],
  sell: ["Sell your Pokémon cards in Singapore - Janks Market SG", "List your Pokémon TCG cards for free in Singapore. Search English, Japanese and Chinese cards, add photos, and buyers message you directly."],
  deck: ["Find cards for your Pokémon TCG deck in Singapore - Janks Market SG", "Paste a decklist and see which local players in Singapore have the cards you need."],
  about: ["About Janks Market SG - free Pokémon TCG marketplace in Singapore", "How Janks Market SG works: free listings, no fees, buyers and sellers deal directly. Safety tips and privacy."],
  feedback: ["Feedback - Janks Market SG", "Report a bug or suggest an idea for Janks Market SG."],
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
