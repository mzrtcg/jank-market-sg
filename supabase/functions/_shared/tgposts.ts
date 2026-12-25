// Which Telegram post a copied listing came from, and what to do with it when that post is deleted. No imports, so the tests can run it in Node.
export type Row = { id: number; card_name: string; card_number?: string | null; source_name?: string | null; photos: string[] | null; post_url?: string | null };
export type List = { key: string; value: string };   // import_settings 'textlist_text_<chat>_<msg>': the text price lists the reader has seen

// photo posts: the post id is in the stored photo's file name; cards from a text price list: in post_url
const fromPhoto = (l: Row) => /\/(-?\d+)-(\d+)-\d+\.jpg/.exec(String((l.photos || [])[0] || ""));
export const isPhotoPost = (l: Row) => !!fromPhoto(l);
export function postOf(l: Row): { c: number; m: number } | null {
  const p = fromPhoto(l); if (p) return { c: +p[1], m: +p[2] };
  const u = /^https:\/\/t\.me\/c\/(\d+)\/(\d+)$/.exec(String(l.post_url || ""));
  return u ? { c: -Number(`100${u[1]}`), m: +u[2] } : null;
}
export const urlOf = (c: number, m: number) => `https://t.me/c/${String(c).replace(/^-100/, "")}/${m}`;

const flat = (s: unknown) => String(s ?? "").toLowerCase().replace(/é/g, "e").replace(/[^a-z0-9]+/g, " ").trim();
function names(text: string, l: Row): boolean {
  const t = ` ${flat(text)} `, n = flat(l.card_name), no = String(l.card_number || "").split("/")[0].replace(/^0+/, "").toLowerCase();
  if (n && t.includes(` ${n} `)) return true;
  return !!no && t.includes(` ${n.split(" ")[0]} `) && t.split(" ").some(w => w.replace(/^0+/, "") === no);   // "Umbreon 217" for "Umbreon ex" #217
}
// Sellers bump a price list by posting it again and deleting the old copy; the cards in the new copy were skipped as already listed.
// So before a card comes down, look for a newer list by the same seller in the same group that still has it. Returns that post's id, or null.
export function newerList(l: Row, c: number, m: number, lists: List[], gone: Set<string>): number | null {
  const who = String(l.source_name || "").replace(/^@/, "").toLowerCase();
  let old = ""; const next: { m: number; text: string }[] = [];
  for (const x of lists) {
    const k = /^textlist_text_(-?\d+)_(\d+)$/.exec(x.key); if (!k || +k[1] !== c) continue;
    let v: { user?: string; text?: string }; try { v = JSON.parse(x.value); } catch { continue; }
    if (String(v?.user || "").replace(/^@/, "").toLowerCase() !== who) continue;
    if (+k[2] === m) old = String(v.text || ""); else if (+k[2] > m && !gone.has(`${c}:${k[2]}`)) next.push({ m: +k[2], text: String(v.text || "") });
  }
  // a card we can't find in its own post's text is written some other way there: then the newer list decides nothing, so it stays up
  const hit = next.filter(x => names(x.text, l) || !names(old, l)).map(x => x.m);
  return hit.length ? Math.max(...hit) : null;
}
