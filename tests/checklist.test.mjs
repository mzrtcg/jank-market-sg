// Master sets: a listing lands on the right set and card however its card id is spelt. Run: node tests/checklist.test.mjs
import { readFileSync } from "node:fs";
const html = readFileSync("public/index.html", "utf8");
const grab = re => html.match(re)[0];
const code = [grab(/const ID_SPECIAL = [^\n]*/), grab(/const ID_SPECIAL_R = [^\n]*/), grab(/function ptcgSetId[\s\S]*?\n}/), grab(/const norm = s => [^\n]*/),
  grab(/\/\* CHECKLIST MATCH[\s\S]*?\/\* END CHECKLIST MATCH \*\//), grab(/function matchLocal[\s\S]*?\n}/)].join("\n");
const { listingSetMap, matchLocal } = new Function("SET_LANGS", `${code}\nreturn { listingSetMap, matchLocal };`)([["en", "English", "EN"]]);
let bad = 0, n = 0; const is = (got, want, what) => { n++; if (got !== want) { bad++; console.log(`FAIL ${what}: got "${got}", want "${want}"`); } };
const sets = [
  { id: "me55", name: "30th Celebration", code: "30C", total: 188 }, { id: "me55c", name: "30th Celebration: Classic Collection", code: "30C", total: 30 },
  { id: "me2pt5", name: "Ascended Heroes", code: "ASC", total: 290 }];
const row = (id, ext, set_code, set_name) => ({ id, lang: "EN", ext_card_id: ext, set_code, set_name });
const rows = [row(1, "30th-024", "30C", "30th Celebration"), row(2, null, "30C", "30th Celebration"), row(3, null, "30C", "30th Celebration: Classic Collection"),
  row(4, null, "30C", null), row(5, "me02.5-030", null, null), row(6, "30th-c-4", null, null), row(7, null, "30C", "30th Celebrations")];
const map = listingSetMap("en", sets, rows);
for (const [id, want] of [[1, "me55"], [2, "me55"], [3, "me55c"], [4, "me55"], [5, "me2pt5"], [6, "me55c"], [7, "me55"]]) is(map.get(id), want, `set of row ${id}`);
const prints = [{ key: "a", variant: "normal", card: { id: "me55-24", number: "24", set: { name: "30th Celebration", ptcgoCode: "30C" } } }];
is(matchLocal(prints, [{ id: 1, lang: "EN", ext_card_id: "30th-024", price: 2 }]).get("a")?.id, 1, "TCGdex id finds the card");
is(matchLocal(prints, [{ id: 2, lang: "EN", ext_card_id: "30th-025", price: 2 }]).size, 0, "another number does not");
console.log(`${n - bad} passed, ${bad} failed`); process.exit(bad ? 1 : 0);
