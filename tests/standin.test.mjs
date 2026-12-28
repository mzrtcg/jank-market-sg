// The sample picture on a listing with no photo must be that card, or nothing. Run: node tests/standin.test.mjs
import { readFileSync } from "node:fs";
const html = readFileSync("public/index.html", "utf8");
const code = html.match(/\/\* STAND-IN MATCH[^\n]*\n([\s\S]*?)\/\* END STAND-IN MATCH \*\//)[1];
const { scryId, standMatch, standName } = new Function(`${code}\nreturn { scryId, standMatch, standName };`)();
let bad = 0, n = 0; const is = (got, want, what) => { n++; if (got !== want) { bad++; console.log(`FAIL ${what}: got "${got}", want "${want}"`); } };
for (const [id, num, want] of [
  ["me6-84", "084", "me6-84"], ["me6-84", null, "me6-84"], ["me2pt5-47", "047", "me2pt5-47"], ["sv8-191", "191/191", "sv8-191"], ["rsv10pt5-164", "164", "rsv10pt5-164"],
  ["me6-84", "120", ""], ["me06-001", "001", ""], ["sv02-200", "200", ""], ["me02.5-008", "008", ""], ["jp/M2a-1", "001", ""], ["30th-001", "001", ""], [null, "084", ""],
]) is(scryId(id, num), want, `${id} #${num}`);
// made-up list shaped like the card database's answer
const card = (set, localId, name = "Mega Rayquaza ex", path = "en/x") => ({ id: `${set}-${localId}`, localId, name, image: `${path}/${set}/${localId}` });
const sets = [{ id: "aa", name: "Delta Reign", cardCount: { official: 103 } }, { id: "bb", name: "30th Celebration", cardCount: { official: 130 } }, { id: "cc", name: "Other", cardCount: { official: 99 } }];
const cards = [card("aa", "084"), card("aa", "120"), card("cc", "084"), card("bb", "012")];
for (const [want, q] of [
  ["en/x/aa/084", { number: "084", set: "Delta Reign" }], ["en/x/aa/084", { number: "84/103" }], ["en/x/aa/120", { number: "120" }],
  ["", { number: "084" }], ["", { number: "121" }], ["", { number: "084/076" }], ["", { number: "084/S-P" }], ["", { number: "120", set: "30th Celebrations" }],
  ["en/x/bb/012", { number: "12", set: "30th Celebrations" }],
]) is(standMatch(cards, sets, { name: "Mega Rayquaza ex", set: "", ...q }), want, JSON.stringify(q));
is(standMatch([card("A1", "084", "Mega Rayquaza ex", "en/tcgp")], sets, { name: "Mega Rayquaza ex", number: "084", set: "" }), "", "Pocket game cards are not used");
// no card number: a picture only when there is just one printing it could be
const one = [card("bb", "012")], two = [card("bb", "012"), { ...card("cc", "084"), image: undefined }];
for (const [want, list, set, what] of [
  ["", cards, "", "several printings"], ["", cards, "Delta Reign", "several in the set"], ["en/x/bb/012", cards, "30th Celebrations", "one in the set"],
  ["", cards, "Brand New Set", "set the list doesn't know"], ["", cards, "DRI", "set code that couldn't be looked up"],
  ["en/x/bb/012", one, "", "only one printing anywhere"], ["", two, "", "second printing has no picture yet"], ["", [], "", "no printing"],
]) is(standMatch(list, sets, { name: "Mega Rayquaza ex", number: "", set }), want, what);
is(standName("PoGO Moltres Reverse Holo"), "Moltres", "name tags are dropped");
console.log(`${n - bad} passed, ${bad} failed`); process.exit(bad ? 1 : 0);
