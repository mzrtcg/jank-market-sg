// Run:  node tests/shared-text.test.mjs   (Node 22.18+ reads the .ts file directly)
import { priceOf, struckOut, likeExact, alertWords, sameCard, allRows, isAuction, isAuctionHouse } from "../supabase/functions/_shared/text.ts";
let pass = 0, fail = 0;
const eq = (label, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); ok ? pass++ : fail++; if (!ok) console.log(`FAIL ${label}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`); };

for (const [t, want] of [["Raikou $6", 6], ["S$6.50 mailed", 6.5], ["$1,200 firm", 1200], ["S$12,345.60", 12345.6], ["$1200", 1200], ["$5,6 left", 5], ["$ 3", 3], ["no price", null],
  ["free to claim", 0], ["Free claim!", 0], ["giving away", 0], ["$0", 0], ["free mailing", null], ["$4 free mailing", 4],
  ["Free to claim with any $5 purchase", 0], ["Free claim with min spend $10", 0], ["free to claim with purchase of $5", 0], ["free to claim, $20 and above purchase", 0],
  ["$6 card, free claim with $20 purchase", 6], ["$5 purchase", 5]]) eq(`price "${t}"`, priceOf(t), want);
for (const [h, want] of [["<s>$6</s>", true], ["<s>Raikou $6</s><br/>Sold thanks", true], ["<s>$8</s> $6", false], ["<s>Raikou</s><br/>$6", false], ["Raikou $6", false], ["<del>&#036;8</del> now &#036;6", false],
  ["<s>$6</s><br/>Mailing $2", true], ["<s>$5</s><br/><s>$6</s>", true]]) eq(`struck "${h}"`, struckOut(h), want);
eq("like", likeExact("a_b%c\\d"), "a\\_b\\%c\\\\d");
eq("alert zeros", alertWords("raikou 025"), { words: ["raikou", "25"], lang: null });
eq("alert number/total", alertWords("Pikachu 025/165"), { words: ["pikachu", "25"], lang: null });
eq("alert language", alertWords("Raikou JP"), { words: ["raikou"], lang: "JP" });
eq("alert gold star", alertWords("Umbreon ★ goldstar"), { words: ["umbreon", "star", "gold"], lang: null });
eq("alert empty", alertWords("!!"), { words: [], lang: null });
for (const [a, an, b, bn, want] of [["Pikachu", "", "Pikachu VMAX", "", false], ["Ralts", "", "Ralts (1st Ed Holo)", "", true], ["Espeon-GX", "", "Espeon GX", "", true], ["Terapagos ex", "", "Terapagos", "", true],
  ["Pikachu", "25", "Pikachu", "26", false], ["Pikachu", "025/165", "Pikachu", "25", true], ["Pikachu", "", "Pikachu", "25", true], ["Umbreon V", "", "Umbreon VMAX", "", false], ["ナンジャモ", "", "ボスの指令", "", false], ["ナンジャモ", "", "ナンジャモ", "", true]])
  eq(`same ${a} ${an} / ${b} ${bn}`, sameCard({ name: a, number: an }, { name: b, number: bn }), want);
for (const [t, want] of [
  ["Mega Absol Z SAR\n\nSB FREE\nNo RP\nMin increments of $0.50\n\nEnding 25th Dec 9pm (+3mins antisnipe)", true],
  ["Arceus #41/DPT-P\n💰 SB: S$1\n📈 Min Increase: S$1\n⏰ Auction Ends: 25 Dec 2026, 8:30PM", true],
  ["SB $5, BIN $40", true], ["Charizard 4/102\nStarting bid $1", true], ["Umbreon ex\n🔨 AUCTION 🔨\n$1", true], ["Pikachu, 2 min anti-snipe, $3", true],
  ["pre christmas cutie salee\nunder market prices, starting from $0.50!!\nDate: 21 Dec 9pm (Monday)", false],
  ["Raikou $6, below auction prices", false], ["Claim sale! $2 each, ends 9pm, RP $4", false], ["USB $5", false], ["SV8a set SB 187/187 $3", false], ["Starting bet 50c", true],
  ["No sniping claims please. Min spend $10", false], ["Mew ex $12 (min. 2 cards to mail, price increase next week)", false]]) eq(`auction "${t}"`, isAuction(t), want);
eq("auction house", [isAuctionHouse("FluffyShark | TCG Auction House"), isAuctionHouse("PokémonTCG_Singapore"), isAuctionHouse("Sales and Auctions")], [true, false, false]);
const table = Array.from({ length: 2142 }, (_, i) => i);
eq("allRows", (await allRows(async (f, t) => ({ data: table.slice(f, t + 1), error: null }))).length, 2142);
eq("allRows exact page", (await allRows(async (f, t) => ({ data: table.slice(0, 1000).slice(f, t + 1), error: null }))).length, 1000);
eq("allRows error", await allRows(async () => ({ data: null, error: { message: "x" } })).catch(e => e.message), "x");
console.log(`${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
