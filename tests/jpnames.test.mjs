// Japanese name check. Run: node tests/jpnames.test.mjs
import { englishName, parseJp } from "../supabase/functions/_shared/jpnames.ts";
let bad = 0, n = 0; const is = (got, want, why) => { n++; if (got !== want) { bad++; console.log("FAIL", why, JSON.stringify(got), "want", want); } };
const t = (ai, jp, want) => is(englishName(ai, jp), want, jp);
t("Raichu", "ライコウ", "Raikou");                    // the listing that started this
t("Raichu", "ﾗｲｺｳ LV.43", "Raikou");
t("Raichu V", "ライコウV", "Raikou V");
t("Raikou", "ライチュウ", "Raichu");
t("Alolan Raichu", "アローラ ライチュウ", "Alolan Raichu");
t("N's Reshiram", "Nのレシラム", "N's Reshiram");
t("Marnie's Grimmsnarl ex", "マリィのオーロンゲex", "Marnie's Grimmsnarl ex");
t("Pikachu & Zekrom GX", "ピカチュウ&ゼクロムGX", "Pikachu & Zekrom GX");
t("Mewtwo", "ミュウ", "Mew");
t("Mew ex", "ミュウex", "Mew ex");
t("Porygon-Z", "ポリゴン", "Porygon");
t("Porygon-Z", "ポリゴンZ", "Porygon-Z");
t("Farfetch’d", "カモネギ", "Farfetch’d");
t("Charizard-EX", "リザードンEX", "Charizard-EX");
t("Mega Gengar ex", "メガゲンガーex", "Mega Gengar ex");
t("", "かがやくリザードン", "Radiant Charizard");
t("Boss's Orders", "ボスの指令", "Boss's Orders");     // trainer: no species, left alone
t("Clefairy Doll", "ピッピにんぎょう", "Clefairy Doll");
t("Pokemon Fan Club", "ポケモンだいすきクラブ", "Pokemon Fan Club");
t("Raichu", "", "Raichu");
is(parseJp("ハイパーボール"), null, "item");
console.log(`${n - bad} passed, ${bad} failed`); process.exit(bad ? 1 : 0);
