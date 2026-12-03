// Run:  node tests/importer.test.mjs
// Tests the importer that lives inside index.html (between the IMPORTER START/END markers).
import { readFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = process.env.IMPORTER || join(root, "public", "index.html");
const text = readFileSync(src, "utf8");
const a = text.indexOf("/* ===== IMPORTER START"), b = text.indexOf("/* ===== IMPORTER END ===== */");
if (a < 0 || b < 0) throw new Error("importer markers not found in " + src);
const IMP = new Function(text.slice(a, b) + "\nreturn IMP;")();

let pass = 0, fail = 0;
const eq = (label, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  ok ? pass++ : fail++;
  if (!ok) console.log(`FAIL ${label}\n   got:  ${JSON.stringify(got)}\n   want: ${JSON.stringify(want)}`);
};
const pick = (it, keys) => Object.fromEntries(keys.map(k => [k, it[k]]));
const K = ["qty", "name", "set_code", "set_name", "number", "total", "lang", "condition", "variant", "price", "market"];
const SETNAMES = ["base", "base set", "paldea evolved", "surging sparks", "prismatic evolutions", "temporal forces", "scarlet & violet", "obsidian flames", "jungle", "arceus"];

// 1. TCGplayer app export
let r = IMP.parseAny(`Quantity,Name,Simple Name,Set,Card Number,Set Code,Printing,Condition,Language,Rarity,Product ID,SKU
4,Buddy-Buddy Poffin,Buddy-Buddy Poffin,SV05: Temporal Forces,144/162,TEF,Normal,Near Mint,English,Uncommon,534567,7654321
1,"Iono - 254/193",Iono,SV02: Paldea Evolved,254/193,PAL,Holofoil,Lightly Played,English,Special Illustration Rare,123,456
2,Nest Ball,Nest Ball,SV01: Scarlet & Violet Base Set,181/198,SVI,Reverse Holofoil,Near Mint,English,Uncommon,1,2`);
eq("tcgplayer source", r.source, "TCGplayer app export");
eq("tcgplayer row1", pick(r.items[0], K), { qty: 4, name: "Buddy-Buddy Poffin", set_code: "TEF", set_name: "SV05: Temporal Forces", number: "144", total: "162", lang: "EN", condition: "NM", variant: "Normal", price: null, market: null });
eq("tcgplayer row2 (name tidy, LP, holo)", pick(r.items[1], ["name", "number", "condition", "variant", "rarity"]), { name: "Iono", number: "254", condition: "LP", variant: "Holo", rarity: "Special Illustration Rare" });
eq("tcgplayer row3 reverse", r.items[2].variant, "Reverse Holo");
eq("tcgplayer simple name not used as set", r.table.map[2], "ignore");

// 2. Collectr export
r = IMP.parseAny(`Portfolio Name,Category,Set,Product Name,Card Number,Rarity,Variance,Grade,Card Condition,Average Cost Paid,Quantity,Market Price,Price Override,Watchlist,Date Added,Notes
Main,Pokemon,Surging Sparks,Pikachu ex,238/191,Special Illustration Rare,Holofoil,Ungraded,Near Mint,300.00,1,$420.50,,false,2025-01-01,
Main,Pokemon,Prismatic Evolutions,Umbreon ex,161/131,Special Illustration Rare,Holofoil,PSA 10,,0,1,"$2,450.00",,false,2025-01-01,
Main,Pokemon,Pokemon Japanese Terastal Festival,Eevee,001/187,Common,Normal,Ungraded,Lightly Played,0,3,$0.10,2.00,false,,from a box`);
eq("collectr source", r.source, "Collectr export");
eq("collectr row1", pick(r.items[0], ["qty", "name", "set_name", "number", "market", "market_cur", "grade"]), { qty: 1, name: "Pikachu ex", set_name: "Surging Sparks", number: "238", market: 420.5, market_cur: "USD", grade: "" });
eq("collectr graded row", [r.items[1].grade, r.items[1].market, r.items[1].issues.some(x => /Graded/.test(x))], ["PSA 10", 2450, true]);
eq("collectr japanese set", pick(r.items[2], ["lang", "set_name", "qty", "price", "condition", "notes"]), { lang: "JP", set_name: "Terastal Festival", qty: 3, price: 2, condition: "LP", notes: "from a box" });

// 3. Eyevo CSV + JSON
r = IMP.parseAny(`Set,Set ID,Series,Number,Card Name,Rarity,Count,Unit Price,Total Price
Base Set,base1,Base,4,Charizard,Holo Rare,2,$350.00,$700.00`);
eq("eyevo csv", pick(r.items[0], ["qty", "name", "set_code", "number", "market", "lang"]), { qty: 2, name: "Charizard", set_code: "base1", number: "4", market: 350, lang: "EN" });
r = IMP.parseAny(JSON.stringify({ metadata: { totalCards: 3 }, cards: [{ name: "Charizard", number: "4", setName: "Base Set", rarity: "Holo Rare", count: 2, unitPrice: "$350.00" }, { name: "Pikachu", number: "58", setName: "Base Set", count: 1, unitPrice: "$15.00" }] }));
eq("eyevo json", [r.kind, r.items.length, pick(r.items[1], ["qty", "name", "number", "set_name", "market"])], ["json", 2, { qty: 1, name: "Pikachu", number: "58", set_name: "Base Set", market: 15 }]);

// 4. Our template (and round trip through toCSV)
r = IMP.parseAny(IMP.TEMPLATE);
eq("template source", r.source, "Standard template");
eq("template rows", r.items.map(i => [i.qty, i.name, i.set_code, i.number, i.lang, i.condition, i.variant, i.price]),
  [[4, "Buddy-Buddy Poffin", "TEF", "144", "EN", "NM", "Normal", 0.5], [2, "Iono", "PAL", "185", "EN", "LP", "Reverse Holo", 1.2], [1, "Charizard ex", "OBF", "125", "EN", "NM", "Holo", null], [1, "Mew ex", "sv2a", "151", "JP", "NM", "Normal", 4]]);
const csv = IMP.toCSV([{ qty: 3, card_name: 'Professor\'s Research "Turo"', set_code: "PAR", card_number: "171", lang: "EN", condition: "MP", variant: "Normal", price: 0.6, notes: "corner wear, slight crease" }]);
r = IMP.parseAny(csv);
eq("round trip", pick(r.items[0], ["qty", "name", "set_code", "number", "condition", "price", "notes"]), { qty: 3, name: 'Professor\'s Research "Turo"', set_code: "PAR", number: "171", condition: "MP", price: 0.6, notes: "corner wear, slight crease" });

// 5. Spreadsheet without a header row
r = IMP.parseAny(`Iono,PAL,185,3,0.80
Nest Ball,SVI,181,4,0.30
Boss's Orders,PAL,172,2,0.60`);
eq("headerless map", r.table.map, ["name", "set_code", "number", "qty", "price"]);
eq("headerless row", pick(r.items[2], ["qty", "name", "set_code", "number", "price"]), { qty: 2, name: "Boss's Orders", set_code: "PAL", number: "172", price: 0.6 });

// 6. Pasted from Google Sheets (tabs), extra columns, total row
r = IMP.parseAny("Card\tQty\tCondition\tPrice (SGD)\tTotal\nUltra Ball SVI 196\t4\tNM\t0.30\t1.20\nArtazon\t3\tlightly played\t$0.20\t0.60\nTotal\t\t\t\t1.80");
eq("tsv", r.items.map(i => [i.name, i.qty, i.condition, i.price]), [["Ultra Ball SVI 196", 4, "NM", 0.3], ["Artazon", 3, "LP", 0.2]]);

// 7. European CSV (semicolons, decimal commas)
r = IMP.parseAny("Name;Set;Number;Qty;Price\nIono;Paldea Evolved;185;2;1,50\nNest Ball;Scarlet & Violet;181;10;0,25");
eq("semicolon", r.items.map(i => [i.name, i.set_name, i.number, i.qty, i.price]), [["Iono", "Paldea Evolved", "185", 2, 1.5], ["Nest Ball", "Scarlet & Violet", "181", 10, 0.25]]);

// 8. Carousell-style free text
r = IMP.parseAny(`WTS Pokemon singles! Mail $1 or meetup Tampines
Iono PAL 185 x3 $1 each
2x Boss's Orders (PAL 172) S$0.80
Buddy-Buddy Poffin TEF 144 - 4 pcs - 0.50 each
Charizard ex 199/165 NM $85
Mew ex sv2a 151 JP 4sgd
Pikachu ex SAR 132/106 jap $55
Gardevoir ex 245/198 PSA 10 $180
Radiant Greninja ASR 46 LP 2.50
Arceus VSTAR`, { setNames: SETNAMES });
eq("free text source", r.source, "Free text list");
eq("free text note line skipped", r.skipped.map(s => s.why), ["Looks like a note, not a card"]);
const ft = r.items.map(i => pick(i, ["qty", "name", "set_code", "number", "total", "lang", "condition", "price", "price_cur"]));
eq("ft iono", ft[0], { qty: 3, name: "Iono", set_code: "PAL", number: "185", total: "", lang: "EN", condition: "NM", price: 1, price_cur: "$" });
eq("ft boss", ft[1], { qty: 2, name: "Boss's Orders", set_code: "PAL", number: "172", total: "", lang: "EN", condition: "NM", price: 0.8, price_cur: "SGD" });
eq("ft poffin", [ft[2].qty, ft[2].name, ft[2].set_code, ft[2].number, ft[2].price], [4, "Buddy-Buddy Poffin", "TEF", "144", 0.5]);
eq("ft charizard", [ft[3].name, ft[3].number, ft[3].total, ft[3].condition, ft[3].price], ["Charizard ex", "199", "165", "NM", 85]);
eq("ft mew jp", [ft[4].name, ft[4].set_code, ft[4].number, ft[4].lang, ft[4].price, ft[4].price_cur], ["Mew ex", "sv2a", "151", "JP", 4, "SGD"]);
eq("ft pikachu jap SAR", [ft[5].name, ft[5].number, ft[5].total, ft[5].lang, r.items[5].rarity, ft[5].price], ["Pikachu ex", "132", "106", "JP", "SAR", 55]);
eq("ft graded", [ft[6].name, r.items[6].grade, ft[6].price], ["Gardevoir ex", "PSA 10", 180]);
eq("ft trailing decimal price", [ft[7].name, ft[7].set_code, ft[7].number, ft[7].condition, ft[7].price], ["Radiant Greninja", "ASR", "46", "LP", 2.5]);
eq("ft Arceus is a card, not a set", [r.items[8].name, r.items[8].set_name], ["Arceus VSTAR", ""]);

// 9. Set-grouped text (Eyevo text export style + headings)
r = IMP.parseAny(`Collection: My Pokemon Collection
Base Set
--------
  2x Charizard #4
  1x Pikachu #58
Paldea Evolved:
3 Iono 185
=== Japanese VSTAR Universe ===
1 Origin Forme Palkia VSTAR 208/172 $12`, { setNames: SETNAMES });
eq("grouped", r.items.map(i => [i.qty, i.name, i.set_name, i.number, i.lang]),
  [[2, "Charizard", "Base Set", "4", "EN"], [1, "Pikachu", "Base Set", "58", "EN"], [3, "Iono", "Paldea Evolved", "185", "EN"], [1, "Origin Forme Palkia VSTAR", "VSTAR Universe", "208", "JP"]]);

// 10. PTCGL decklist
r = IMP.parseAny(`Pokémon: 2
4 Dreepy TWM 128
Trainer: 1
4 Buddy-Buddy Poffin TEF 144
Energy: 1
7 Basic {P} Energy SVE 5
Total Cards: 15`);
eq("ptcgl", r.items.map(i => [i.qty, i.name, i.set_code, i.number]), [[4, "Dreepy", "TWM", "128"], [4, "Buddy-Buddy Poffin", "TEF", "144"], [7, "Basic {P} Energy", "SVE", "5"]]);
eq("ptcgl source", r.source, "Pokémon TCG Live / Limitless decklist");

// 11. Japanese names, yen
r = IMP.parseAny("ナンジャモ sv2a 091/071 SAR x1 ¥3000");
eq("jp name", pick(r.items[0], ["qty", "name", "set_code", "number", "total", "lang", "price", "price_cur"]), { qty: 1, name: "ナンジャモ", set_code: "sv2a", number: "091", total: "071", lang: "JP", price: 3000, price_cur: "JPY" });
eq("jp yen flagged", r.items[0].issues.some(x => /JPY/.test(x)), true);

// 12. Bad values are reported, not silently dropped
r = IMP.parseAny("name,qty,condition,price\nIono,two,pristine,cheap\n,3,NM,1.00\nNest Ball,0,NM,1");
eq("bad values flagged", [r.items[0].issues.length, r.items[1].error, r.skipped.map(s => s.why)], [3, "No card name", ["Quantity is 0"]]);

// 12b. Names keep the word "Card"; listing noise goes
r = IMP.parseAny("Pokemon TCG card Iono PAL 185 $1\n2 Mystery Card XYZ 9\nWTS Pokemon singles: Nest Ball SVI 181 $0.30");
eq("noise words", r.items.map(i => i.name), ["Iono", "Mystery Card XYZ 9", "Nest Ball"]);

// 13. Merge duplicates
const m = IMP.merge(IMP.parseAny("2 Iono PAL 185 $1\n1 iono PAL 185 $1\n1 Iono PAL 185 $2").items);
eq("merge", m.map(i => [i.name, i.qty, i.price]), [["Iono", 3, 1], ["Iono", 1, 2]]);

// 14. Normalisers
eq("conditions", ["Near Mint", "NM-M", "Excellent", "Played", "Heavily Played", "Poor", "sp", "pristine"].map(IMP.condOf), ["NM", "NM", "LP", "MP", "HP", "DMG", "LP", undefined]);
eq("languages", ["English", "JPN", "日本語", "Traditional Chinese", "kor", "French", "Klingon"].map(IMP.langOf), ["EN", "JP", "JP", "CN", "KR", "OTHER", undefined]);
eq("variants", ["Holofoil", "Reverse Holofoil", "1st Edition Holofoil", "Normal", "Unlimited", "Master Ball Pattern", "foil"].map(IMP.variantOf), ["Holo", "Reverse Holo", "1st Edition", "Normal", "Normal", "Master Ball", "Holo"]);
eq("money", ["S$1.50", "$2", "USD 3.10", "1,234.50", "0,75", "¥3000", "abc"].map(x => IMP.money(x)?.v ?? null), [1.5, 2, 3.1, 1234.5, 0.75, 3000, null]);

// 15. Excel files (built with openpyxl by tests/make_xlsx.py)
for (const f of ["tcgplayer.xlsx", "messy.xlsx"]) {
  const p = join(root, "tests", "fixtures", f);
  if (!existsSync(p)) { console.log("skip (no fixture):", f); continue; }
  const rows = await IMP.readXlsx(readFileSync(p));
  r = IMP.parseAny("", { rows });
  if (f === "tcgplayer.xlsx") {
    eq("xlsx tcgplayer", r.items.map(i => [i.qty, i.name, i.number, i.set_code, i.condition, i.variant, i.price]),
      [[4, "Buddy-Buddy Poffin", "144", "TEF", "NM", "Normal", 0.5], [1, "Iono", "254", "PAL", "LP", "Holo", 30], [12, "Nest Ball", "181", "SVI", "NM", "Reverse Holo", 0.3]]);
  } else {
    eq("xlsx messy (title rows, rich text, numbers, blank cells)", r.items.map(i => [i.qty, i.name, i.set_code, i.number, i.price, i.lang]),
      [[2, "Boss's Orders & Friends", "PAL", "172", 0.8, "EN"], [1, "ナンジャモ", "sv2a", "091", 25, "JP"], [3, "Counter Catcher", "PAR", "160", 0.3, "EN"]]);
  }
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
