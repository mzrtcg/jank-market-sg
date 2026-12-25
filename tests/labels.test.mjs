// The $0 tag and tidy set names. Run: node tests/labels.test.mjs
import { readFileSync } from "node:fs";
const html = readFileSync("public/index.html", "utf8"), ts = readFileSync("supabase/functions/_shared/cardmatch.ts", "utf8");
const code = html.match(/\/\* LISTING LABELS[^\n]*\n([\s\S]*?)\/\* END LISTING LABELS \*\//)[1];
const { freeLabel, setLabel } = new Function(`${code}\nreturn { freeLabel, setLabel };`)();
const fn = ts.match(/export (function setHint[\s\S]*?\n})/)[1].replace("name: unknown", "name");
const setHint = new Function(`${fn}\nreturn setHint;`)();
let bad = 0, n = 0; const is = (got, want, what) => { n++; if (got !== want) { bad++; console.log(`FAIL ${what}: got "${got}", want "${want}"`); } };
for (const [notes, want] of [
  ["Condition not stated by the seller · Hop's Trevenant #204 - free to claim with today's purchase!\nPrice: $0\nQty: 1", "Free with purchase"],
  ["Free with any purchase", "Free with purchase"], ["Free w/ min $5 spend", "Free with purchase"], ["free if you buy 3 cards", "Free with purchase"],
  ["Free to claim · Regigigas #73 - free to claim!\nPrice: $0\nQty: 1", "Free to claim"], ["Free to claim, no purchase needed", "Free to claim"],
  ["Free to claim. Free mailing with orders above $50", "Free to claim"], ["Free to claim with sleeve", "Free to claim"], [null, "Free to claim"],
]) is(freeLabel({ notes }), want, notes);
for (const [name, want] of [
  ["Surging Sparks", "Surging Sparks"], ["Nine Colors Gathering (Origin)", "Nine Colors Gathering (Origin)"], ["Celebrations (25th Anniversary)", "Celebrations (25th Anniversary)"],
  ["Scarlet & Violet Promotional Cards", "Scarlet & Violet Promotional Cards"], ["Movie Commemoration VS Pack: Sky-Splitting Deoxys", "Movie Commemoration VS Pack: Sky-Splitting Deoxys"],
  ["HeartGold/SoulSilver Collection (L1)", "HeartGold/SoulSilver Collection (L1)"], ["CSV9.5C (Simplified Chinese)", "CSV9.5C"], ["Mask of Change (Japanese SV6)", "Mask of Change"],
  ["Temporal Forces (Japanese SV5M Cyber Judge / SV5 Ultra... )", "Temporal Forces"], ["Stormfront? (Japanese DP-era Pokemon promo/set; DPBP#200)", ""],
  ["Pokemon Card Game Expansion Set (Japanese Black & White/XY era Trainer's Support", "Pokemon Card Game Expansion Set"], ["Ancient Roar / Future Flash (sv4M)", ""],
  ["Japanese Neo Genesis-era Spinarak (No. 167), with the Japanese text and the Poke", ""], ["Japanese Gyarados holo from the 2004 expansion", ""],
  ["SV-M? (Japanese, set code m4 'J m4' printed; Japanese Mega Dream ex set)", ""], [null, ""],
]) { is(setLabel(name), want, name); is(setHint(name), want, `reader: ${name}`); }
console.log(`${n - bad} passed, ${bad} failed`); process.exit(bad ? 1 : 0);
