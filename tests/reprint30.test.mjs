// 30th Celebration: Classic Collection rule. Run: node tests/reprint30.test.mjs
import { readFileSync } from "node:fs";
const ts = readFileSync("supabase/functions/_shared/cardmatch.ts", "utf8");
const list = ts.match(/const REPRINTS[^=]*= (\[[\s\S]*?\]\]);/)[1];
const fn = ts.match(/export (function reprint30[\s\S]*?\n})/)[1].replace("c: Record<string, any>", "c");
const reprint30 = new Function(`const REPRINTS = ${list};\n${fn}\nreturn reprint30;`)();
let bad = 0, n = 0; const is = (c, want) => { n++; const got = !!reprint30(c); if (got !== want) { bad++; console.log("FAIL", JSON.stringify(c), got); } };
is({ card_name: "Raikou", number: "050/185", stamp: "30" }, true);
is({ card_name: "Darkrai & Cresselia LEGEND", number: "99/102", stamp: "30" }, true);
is({ card_name: "Arceus VSTAR", number: "123/172", stamp: "30" }, true);
is({ card_name: "Greninja BREAK", number: "41/122", stamp: "30" }, true);
is({ card_name: "Raikou", number: "050/185", stamp: "" }, false);          // the Vivid Voltage original
is({ card_name: "Charizard", number: "4/102", stamp: "25" }, false);       // 25th anniversary reprint
is({ card_name: "Charizard", number: "4/102" }, false);
is({ card_name: "Charizard", number: "4/102", stamp: "30" }, true);
is({ card_name: "Arceus VSTAR", number: "123/172", stamp: "25" }, true);   // a 30 stamp misread: no 25th reprint of this card
is({ card_name: "Sylveon ex", number: "153/128", stamp: "30" }, false);    // new 30th set card, stamped too
is({ card_name: "Pikachu", number: "58/128", stamp: "30" }, false);
is({ card_name: "Raikou", number: "", stamp: "30" }, false);
console.log(`${n - bad} passed, ${bad} failed`); process.exit(bad ? 1 : 0);
