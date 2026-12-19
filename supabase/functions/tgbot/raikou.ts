// /raikou <words> (admin only): look up a card in the admin's Raikou collection list and reply with its picture,
// overseas and Singapore prices (with dates) and owned status. Data: raikou_data.ts, built from the private
// Raikou collection list (/mnt/project-files/raikou/raikou-master.json in the project files).
import { RAIKOU } from "./raikou_data.ts";

type Card = (typeof RAIKOU.cards)[number];
const CARDS = RAIKOU.cards as readonly Card[];

const norm = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "");
const numKey = (s: string) => norm(s).replace(/^([a-z]*)0+(?=\d)/, "$1");
const day = (d: string) => {
  if (!d) return "";
  const [y, m, dd] = d.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, dd)).toLocaleDateString("en-SG", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
};
const money = (v: number | null) => v == null ? "" : "S$" + (v >= 100 ? Math.round(v).toLocaleString("en-SG") : v.toFixed(2));
const ref = (c: Card) => (c.os_sgd ?? c.sg_sgd ?? -1) as number;

// every word must appear somewhere; a word that is a card number also matches "136" against "136/103" and "033" against "33"
export function search(q: string): Card[] {
  const words = norm(q).split(/\s+/).filter(Boolean).filter(w => w !== "raikou");
  const lang = words.includes("jp") || words.includes("japanese") ? "JP" : words.includes("en") || words.includes("english") ? "EN" : "";
  const rest = words.filter(w => !["jp", "japanese", "en", "english"].includes(w));
  const hits = CARDS.filter(c => {
    if (lang && c.lang !== lang) return false;
    const hay = norm(`${c.name} ${c.set} ${c.num} ${c.var}`), toks = hay.split(/[^a-z0-9☆]+/);
    const nums = String(c.num).split(/[\/+]/).map(numKey);
    // short words (v, ex, gx, a) must be whole words, so "raikou v" doesn't match every card with a "v" in it
    return rest.every(w => (w.length <= 2 ? toks.includes(w) : hay.includes(w)) || nums.includes(numKey(w)));
  });
  return [...hits].sort((a, b) => ref(b) - ref(a));
}

export function caption(c: Card): string {
  const lines = [`${c.name} (${c.lang})`, `${c.set} · ${c.num}${c.var ? ` · ${c.var}` : ""}`, ""];
  lines.push(c.os_sgd != null ? `🌏 Overseas: ${money(c.os_sgd)} (${c.os_orig}, ${day(c.os_date)})` : "🌏 Overseas: no price yet");
  lines.push(c.sg_sgd != null ? `🇸🇬 Singapore: ${money(c.sg_sgd)} (${day(c.sg_date)})` : "🇸🇬 Singapore: no local listing");
  lines.push(c.owned === "yes" ? "✅ Owned" : c.owned === "no" ? "❌ Missing" : "❔ Owned: not set yet");
  if (c.os_src) lines.push("", `Source: ${c.os_src}${c.sg_src ? `; ${c.sg_src}` : ""}`);
  else if (c.sg_src) lines.push("", `Source: ${c.sg_src}`);
  if (c.note) lines.push(c.note);
  return lines.join("\n").slice(0, 1000);
}

export function listText(cs: Card[], q: string): string {
  const top = cs.slice(0, 15).map(c => `• ${c.name} (${c.lang}) ${c.set} ${c.num}: ${c.os_sgd != null ? money(c.os_sgd) : c.sg_sgd != null ? money(c.sg_sgd) + " SG" : "no price"}`);
  return `${cs.length} Raikou cards match "${q}". Add the set or number to narrow it down, e.g. /raikou delta reign 136\n\n${top.join("\n")}${cs.length > 15 ? `\n…and ${cs.length - 15} more` : ""}`;
}

export function summary(): string {
  const en = CARDS.filter(c => c.lang === "EN").length, own = CARDS.filter(c => c.owned === "yes").length;
  const unset = CARDS.every(c => c.owned === "unknown");
  return `⚡ Raikou collection: ${CARDS.length} cards (${en} English, ${CARDS.length - en} Japanese). ${unset ? "Owned cards aren't set yet." : `You own ${own}.`} Prices checked ${day(RAIKOU.meta.updated)}.\n\nSend /raikou and a name, set or number, e.g.\n/raikou gold star\n/raikou delta reign 136\n/raikou jp storm emeralda\n/raikou missing  (cards you don't own yet)`;
}

type Deps = {
  send: (chat: string, text: string) => Promise<unknown>;
  photo: (chat: string, url: string, caption: string) => Promise<boolean>;
  listingPhoto: (c: Card) => Promise<string | null>;
};
export async function raikouCmd(chat: string, q: string, deps: Deps) {
  q = q.trim();
  if (!q) { await deps.send(chat, summary()); return; }
  let cs: Card[];
  if (/^(missing|need|wants?|owned|have|got)$/i.test(q) && CARDS.every(c => c.owned === "unknown")) {
    await deps.send(chat, "Your owned cards aren't set in the list yet, so I can't split owned from missing. Search by name, set or number in the meantime.");
    return;
  }
  if (/^(missing|need|wants?)$/i.test(q)) cs = CARDS.filter(c => c.owned !== "yes").sort((a, b) => ref(b) - ref(a));
  else if (/^(owned|have|got)$/i.test(q)) cs = CARDS.filter(c => c.owned === "yes").sort((a, b) => ref(b) - ref(a));
  else cs = search(q);
  if (!cs.length) { await deps.send(chat, `No Raikou card matches "${q}". Try a set name or card number, or just /raikou for examples.`); return; }
  if (cs.length > 3) { await deps.send(chat, listText(cs, q)); return; }
  for (const c of cs) {
    const cap = caption(c);
    let shown = false;
    for (const u of c.img || []) { if (await deps.photo(chat, u, cap)) { shown = true; break; } }
    if (!shown) { const lp = await deps.listingPhoto(c).catch(() => null); if (lp) shown = await deps.photo(chat, lp, cap + "\n(Picture from a janksmarket.sg listing)"); }
    if (!shown) await deps.send(chat, cap + "\n(No picture found for this card yet)");
  }
}
