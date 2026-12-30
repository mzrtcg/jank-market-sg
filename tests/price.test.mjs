// Carousell placeholder prices. Run: node tests/price.test.mjs
import { readFileSync } from "node:fs";
const ts = readFileSync("supabase/functions/_shared/price.ts", "utf8");
const rar = ts.match(/const HIGH_RARITY = (\/.*\/i);/)[1];
const fn = ts.match(/export (function carousellPrice[\s\S]*?\n})/)[1]
  .replace("listed: number | null, ai: Record<string, any>): { price: number | null; hold: string }", "listed, ai)");
const f = new Function(`const HIGH_RARITY = ${rar};\n${fn}\nreturn carousellPrice;`)();
let bad = 0, n = 0;
const is = (name, got, price, held) => { n++; if (got.price !== price || !!got.hold !== held) { bad++; console.log("FAIL", name, JSON.stringify(got)); } };
is("S$1, description has the price", f(1, { price_from_text: 15, number: "212/187" }), 15, false);
is("S$1, 0.5 each", f(1, { price_from_text: 0.5 }), 0.5, false);
is("S$1 each, common", f(1, { price_from_text: 1, number: "044/192" }), 1, false);
is("S$1 common, silent", f(1, { number: "44/192", rarity: "C" }), 1, false);
is("S$1 SAR, silent", f(1, { number: "212/187", rarity: "SAR" }), 1, true);
is("S$1 secret number, silent", f(1, { number: "109/103", rarity: "" }), 1, true);
is("unclear", f(1, { price_unclear: true, price_why: "offers only" }), 1, true);
is("8888 placeholder, silent", f(8888, {}), 8888, true);
is("123 placeholder, text", f(123, { price_from_text: 4 }), 4, false);
is("price list, page shows the top price", f(55, { price_from_text: 20 }), 20, false);
is("real price, silent", f(12, { rarity: "SAR" }), 12, false);
is("real price matches text", f(12, { price_from_text: 12 }), 12, false);
is("no price anywhere", f(null, {}), null, false);
console.log(`${n - bad} passed, ${bad} failed`); process.exit(bad ? 1 : 0);
