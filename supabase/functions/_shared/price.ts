// What a Carousell card really costs. Sellers often list S$1 (Carousell's minimum) and write the price in the description.
// `listed` is the page's S$ price; `ai` is the card reader's answer, including what the description asks for one copy.
// Returns the price to use, and `hold` (why) when a person should look before it goes live. No imports: tested in tests/price.test.mjs.
const HIGH_RARITY = /^(AR|SR|SAR|SIR|IR|UR|HR|CHR|CSR|MUR|MA)$|illustration|secret|hyper|ultra|full art|alt/i;
export function carousellPrice(listed: number | null, ai: Record<string, any>): { price: number | null; hold: string } {
  const page = Number(listed) > 0 ? Number(listed) : 0;
  const said = Number(ai.price_from_text) > 0 ? Math.round(Number(ai.price_from_text) * 100) / 100 : 0;
  // S$1 or less, or a keyboard-mash number like 123, 888, 9999
  const placeholder = page <= 1 || [111, 123, 888, 999, 1111, 1234, 8888, 9999, 12345, 88888, 99999].includes(page);
  const why = String(ai.price_why || "").replace(/\s+/g, " ").trim().slice(0, 80);
  const shown = page ? `Carousell shows S$${page}` : "Carousell shows no price";
  if (ai.price_unclear) return { price: said || page || null, hold: `${shown}; the description's price is unclear${why ? ` (${why})` : ""}` };
  if (said) {
    if (said === page || placeholder) return { price: said, hold: "" };
    return { price: said, hold: `${shown} but the description says S$${said}, so that price is filled in` };
  }
  if (!page) return { price: null, hold: "" };
  const [n, total] = String(ai.number || "").split("/").map(x => /^\d+$/.test(x.trim()) ? +x : 0);
  const valuable = HIGH_RARITY.test(String(ai.rarity || "").trim()) || (!!total && n > total);
  if (placeholder && (page !== 1 || valuable)) return { price: page, hold: `${shown}, likely a placeholder, and the description gives no price` };
  return { price: page, hold: "" };
}
