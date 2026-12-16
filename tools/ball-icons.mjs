// Draws the little pixel-art balls used as dropdown icons on the site (one per theme) and prints them as CSS custom properties.
// Original 12x12 pixel drawings in the spirit of the game item sprites, not copies of any official sprite.
// Run: node tools/ball-icons.mjs   then paste the printed lines into public/index.html (the ":root ... --ball" lines).
const BASE = [
  "....oooo....",
  "..ooTTTToo..",
  ".oThTTTTTTo.",
  ".oTTTTTTTTo.",
  "oTTTooooTTTo",
  "ooooowwooooo",
  "ooooowwooooo",
  "oBBBooooBBBo",
  ".oBBBBBBBBo.",
  ".oBBBBBBBBo.",
  "..ooBBBBoo..",
  "....oooo....",
];
// rows 1-4 (the coloured top) change from ball to ball; the band, button and white bottom stay
const top = (r1, r2, r3, r4) => [BASE[0], r1, r2, r3, r4, ...BASE.slice(5)];
const BALLS = {
  // [rows, colours]
  poke: [BASE, { T: "#e3350d" }],
  great: [top("..ooTTTToo..", ".oaaTTTTaao.", ".oahTTTTTao.", "oTTTooooTTTo"), { T: "#1f63c6", a: "#e0303a" }],
  ultra: [top("..ooTTTToo..", ".oTahTTTaTo.", ".oTaTTTTaTo.", "oTTaooooaTTo"), { T: "#2b2b2b", a: "#f2c200" }],
  master: [top("..ooTTTToo..", ".oaaThTTaao.", ".oaaTTTTaao.", "oTTTooooTTTo"), { T: "#6b2fa0", a: "#e0408f" }],
  dream: [top("..ooaTTaoo..", ".oaahTTTaao.", ".oTTbbbbTTo.", "oTTTooooTTTo"), { T: "#e0569b", a: "#9c2a8a", b: "#5b8fd6" }],
  dusk: [top("..ooaTTaoo..", ".oaahTTTaao.", ".oTTTTTTTTo.", "obbboooobbbo"), { T: "#1f8a3e", a: "#111", b: "#f0a020" }],
  premier: [[BASE[0], "..ooTTTToo..", ".oTTTTTTTTo.", ".oTTTTTTTTo.", "oTTTrrrrTTTo", "rrrrrwwrrrrr", "rrrrrwwrrrrr", "oBBBrrrrBBBo", ...BASE.slice(8)],
    { T: "#fff", r: "#d62828", o: "#7a7a7a" }],
  net: [top("..ooTTTToo..", ".oTaThTaTTo.", ".oTTTaTTaTo.", "oTaTooooTTTo"), { T: "#1c8c9c", a: "#111" }],
  nest: [top("..ooaTTaoo..", ".oaahTTTaao.", ".oTTTTTTTTo.", "oaTTooooTTao"), { T: "#6f8c10", a: "#e8d44a" }],
  repeat: [top("..ooTTTToo..", ".oThTTTTTTo.", ".oTTTTTTTTo.", "oaTaooooaTao"), { T: "#e8761a", a: "#111" }],
  timer: [top("..ooTTTToo..", ".oTThaaTTTo.", ".oTTaaaaTTo.", "oTTaaooaaTTo"), { T: "#2a2a2a", a: "#e0303a" }],
  quick: [top("..ooTaTToo..", ".oThaTTaTTo.", ".oTTaTTaTTo.", "oTTaooooaTTo"), { T: "#2b7fe0", a: "#f2c200" }],
  heal: [top("..ooTTTToo..", ".obbThTTbbo.", ".oTTTTTTTTo.", "oTTTooooTTTo"), { T: "#e0709f", b: "#7fb8f0" }],
  fast: [top("..ooTTTToo..", ".oaaaaaaaao.", ".oTThTTTTTo.", "oaaaooooaaao"), { T: "#c9302c", a: "#f2c200" }],
  moon: [top("..ooTTTToo..", ".oThaTTTTTo.", ".oTaaTTaTTo.", "oTTaooooaTTo"), { T: "#23306b", a: "#f4d03f" }],
  love: [top("..ooTTTToo..", ".oTaTThaTTo.", ".oaaaTaaaTo.", "oTaaooooaaTo"), { T: "#e75480", a: "#fff" }],
  safari: [top("..ooTaTToo..", ".oTTTaaTTTo.", ".oaTThTTTao.", "oTTTooooTaTo"), { T: "#6b7d2a", a: "#4a5a18" }],
  luxury: [top("..ooTTTToo..", ".oThTTTTTTo.", ".oggggggggo.", "oaaaooooaaao"), { T: "#1a1a1a", a: "#c8102e", g: "#d4a017" }],
};
const DEF = { o: "#111", B: "#fff", w: "#fff", h: "#fff" };
function svg(rows, cols) {
  const c = { ...DEF, ...cols }, by = {};
  rows.forEach((r, y) => { for (let x = 0; x < r.length;) { const ch = r[x]; let n = 1; while (r[x + n] && c[r[x + n]] === c[ch]) n++;
    if (ch !== ".") (by[c[ch]] ||= []).push(`M${x} ${y}h${n}v1h-${n}z`); x += n; } });
  const paths = Object.entries(by).map(([col, d]) => `<path fill='${col}' d='${d.join("")}'/>`).join("");
  return `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 12 12' shape-rendering='crispEdges'>${paths}</svg>`;
}
const uri = s => `url("data:image/svg+xml,${s.replace(/#/g, "%23").replace(/</g, "%3C").replace(/>/g, "%3E")}")`;
const SKIN = { poke: "pokeball", great: "greatball", ultra: "ultraball", master: "masterball", dream: "dreamball", dusk: "duskball", premier: "premierball", luxury: "luxuryball", net: "netball", nest: "nestball", repeat: "repeatball", timer: "timerball", quick: "quickball", heal: "healball", fast: "fastball", moon: "moonball", love: "loveball", safari: "safariball" };
const out = [`:root{--ball:${uri(svg(...BALLS.poke))}}`];
for (const [k, s] of Object.entries(SKIN)) if (k !== "poke") out.push(`:root[data-skin=${s}]{--ball:${uri(svg(...BALLS[k]))}}`);
console.log(out.join("\n"));
if (process.argv[2]) { // also write one preview file of every ball, scaled up, for checking by eye
  const { writeFileSync } = await import("node:fs");
  writeFileSync(process.argv[2], `<!doctype html><body style="background:#888;display:flex;gap:16px;padding:16px">${Object.entries(BALLS).map(([k, b]) => `<figure style="margin:0;text-align:center;font:12px sans-serif"><img src="data:image/svg+xml,${encodeURIComponent(svg(...b))}" width="96" height="96" style="image-rendering:pixelated;background:#fff"><img src="data:image/svg+xml,${encodeURIComponent(svg(...b))}" width="96" height="96" style="image-rendering:pixelated;background:#000"><figcaption>${k}</figcaption></figure>`).join("")}</body>`);
}
