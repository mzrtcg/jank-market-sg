// A Japanese card's English species name comes from an exact match on the printed Japanese name, not from the AI's translation.
// (A ライコウ Raikou was once listed as Raichu.) Only a name that parses in full is trusted: known words, one species (two or
// three for tag teams), known suffixes. Trainer cards and anything unfamiliar don't parse, and keep the reader's name.
import { SPECIES } from "./jpspecies.ts";
const norm = (s: unknown) => String(s ?? "").normalize("NFKC").replace(/\s+/g, "");
const BY_JA = new Map(SPECIES.split("|").map(p => p.trim().split("=")).map(([ja, en]) => [norm(ja), en] as [string, string]));
const EN = [...BY_JA.values()];
const PREFIX: [string, string][] = [["アローラの", "Alolan"], ["アローラ", "Alolan"], ["ガラルの", "Galarian"], ["ガラル", "Galarian"], ["ヒスイの", "Hisuian"], ["ヒスイ", "Hisuian"],
  ["パルデアの", "Paldean"], ["パルデア", "Paldean"], ["メガ", "Mega"], ["M", "M"], ["かがやく", "Radiant"], ["ひかる", "Shining"], ["わるい", "Dark"], ["やさしい", "Light"],
  ["ゲンシ", "Primal"], ["Nの", "N's"], ["ロケット団の", "Team Rocket's"]];
// form and rank words after the name, and a level: "LV.43", "Lv.X", "V-UNION", "δ-デルタ種"
const SUFFIX = /^(?:-?(?:ex|EX|GX|V-UNION|VMAX|VSTAR|V|BREAK|LEGEND|LV\.X|Lv\.X|LV\.\d+|Lv\.\d+|δ-?デルタ種|δ|☆|★|◇|GL|FB|G|C|4|X|Y))*$/;
export type JpName = { en: string; prefix: string | null; suffix: string };
export function parseJp(printed: unknown): JpName[] | null {
  const parts = norm(printed).split("&"); if (!parts[0]) return null;
  const out: JpName[] = [];
  for (let [i, part] of parts.entries()) {
    const prefix: string[] = []; let known = true, hit: [string, string] | undefined;
    for (;;) {
      for (let n = Math.min(part.length, 12); n > 0 && !hit; n--) { const en = BY_JA.get(part.slice(0, n)); if (en && SUFFIX.test(part.slice(n))) hit = [en, part.slice(n)]; }
      if (hit) break;
      const p = PREFIX.find(([ja]) => part.startsWith(ja));
      if (p) { prefix.push(p[1]); part = part.slice(p[0].length); continue; }
      const owner = part.match(/^[^の]{1,12}の/);   // "マリィの", "ダイゴの": an owner we don't have the English name for
      if (!owner) return null;
      known = false; part = part.slice(owner[0].length);
    }
    // in a tag team the rank is printed once, after the last name
    if (i < parts.length - 1 && hit[1]) return null;
    out.push({ en: hit[0], prefix: known ? prefix.join(" ") : null, suffix: hit[1] });
  }
  return out;
}
const flat = (s: string) => s.toLowerCase().replace(/[’`]/g, "'");
const word = (en: string) => new RegExp(`(?<![a-z0-9])${flat(en).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![a-z0-9]|-z(?![a-z]))`);
export const hasSpecies = (english: unknown, jp: JpName[]) => jp.every(x => word(x.en).test(flat(String(english ?? ""))));
// the reader's English name, corrected if it doesn't name the species printed on the card
export function englishName(english: unknown, printed: unknown): string {
  const name = String(english ?? "").replace(/\s+/g, " ").trim(), jp = parseJp(printed);
  if (!jp || hasSpecies(name, jp)) return name;
  // one wrong species in an otherwise good name ("Raichu V"): swap just that word, keeping what's around it
  const wrong = EN.filter(en => word(en).test(flat(name))).sort((a, b) => b.length - a.length);
  if (jp.length === 1 && wrong.length) { const m = flat(name).match(word(wrong[0]))!; return name.slice(0, m.index) + jp[0].en + name.slice(m.index! + m[0].length); }
  const rank = jp[jp.length - 1].suffix.replace(/(LV|Lv)\.\d+|δ-?デルタ種|δ|[☆★◇]/g, "").replace(/^-/, "").replace(/LV\.X|Lv\.X/, "LV.X").trim();
  return [jp.map(x => [x.prefix, x.en].filter(Boolean).join(" ")).join(" & "), rank].filter(Boolean).join(" ");
}
// correct an AI reading in place
export function fixJpName(c: Record<string, any>) {
  if (c.jp_name) c.card_name = englishName(c.card_name, c.jp_name);
  return c;
}
export const JP_NAME_FIELD = { type: "string", description: "Japanese cards only: the card's name exactly as printed at the top, in Japanese characters, copied character by character (e.g. 'ライコウ'). Do not translate or correct it. Empty for other languages or if unreadable." };
