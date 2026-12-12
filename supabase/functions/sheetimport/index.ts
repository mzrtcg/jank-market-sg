// Price-list sheets (Google Sheets shared as "anyone with the link") -> listings under the seller's own account.
// Reads the Inventory tab as CSV and matches each row to a real card by SET + NUMBER (the name only has to agree; typos within 2 letters are fixed).
// Rows that don't match are reported, never guessed. Safe to re-run: cards already listed are skipped.
//   ?dry=1&off=0&n=400                match and report (nothing is written)
//   ?publish=1&range=0,400            list rows off..off+n (400 at most per call; ~100 if the platform runs out of compute)
//   ?publish=1&pick=1,5,9             list those data rows
// Authorised with the x-hook-secret header (same secret the agents use). Listings: source 'sheet', condition UNK, no source_url (so they behave like a normal seller's).
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const URL_ = Deno.env.get("SUPABASE_URL")!;
const admin = createClient(URL_, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });

const SHEET_ID = "18KgXXwbippPR0gjzVF7V5d1lMfTFuq5ZHsABIMDRefQ";
const SELLER = { handle: "Josefuteo", name: "@Josefuteo" };
const STANDARD = ["H", "I", "J"];

function csv(t: string): string[][] {
  const rows: string[][] = []; let r: string[] = [], c = "", q = false;
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (q) { if (ch === '"') { if (t[i + 1] === '"') { c += '"'; i++; } else q = false; } else c += ch; }
    else if (ch === '"') q = true;
    else if (ch === ",") { r.push(c); c = ""; }
    else if (ch === "\n" || ch === "\r") { if (ch === "\r" && t[i + 1] === "\n") i++; r.push(c); rows.push(r); r = []; c = ""; }
    else c += ch;
  }
  if (c || r.length) { r.push(c); rows.push(r); }
  return rows;
}
async function tab(name: string) {
  const r = await fetch(`https://docs.google.com/spreadsheets/d/${SHEET_ID}/gviz/tq?tqx=out:csv&sheet=${encodeURIComponent(name)}`, { signal: AbortSignal.timeout(30000) });
  if (!r.ok) throw new Error(`Couldn't read the "${name}" tab (${r.status}) - is the sheet shared as "anyone with the link"?`);
  return csv(await r.text());
}
type Row = { i: number; series: string; name: string; code: string; qty: number; price: number; tier: string };
async function inventory(): Promise<{ rows: Row[]; skipped: Record<string, number> }> {
  const t = await tab("Inventory"), h = t[0].map(x => x.trim().toLowerCase()), col = (n: string) => h.indexOf(n);
  const ix = { series: col("series"), name: col("card name"), code: col("card code"), qty: col("quantity"), tier: col("tier"), price: col("price (sgd)"), check: col("check") };
  if (Object.values(ix).some(v => v < 0)) throw new Error("The Inventory tab's columns aren't what I expected: " + h.join(" | "));
  const rows: Row[] = [], skipped: Record<string, number> = {}; const skip = (w: string) => skipped[w] = (skipped[w] || 0) + 1;
  for (const r of t.slice(1)) {
    if (!r[ix.name]?.trim()) continue;
    const qty = Math.round(+r[ix.qty] || 0), price = +r[ix.price] || 0, check = (r[ix.check] || "").trim();
    if (check !== "OK") { skip(`Check says "${check || "blank"}"`); continue; }
    if (qty < 1) { skip("no stock"); continue; }
    if (!(price > 0)) { skip("no price"); continue; }
    rows.push({ i: rows.length, series: r[ix.series].trim(), name: r[ix.name].trim().replace(/\s+/g, " "), code: r[ix.code].trim(), qty, price, tier: r[ix.tier].trim() });
  }
  return { rows, skipped };
}
const norm = (s: string) => s.toLowerCase().replace(/[’‘`]/g, "'").replace(/[^a-z0-9' ]/g, " ").replace(/\s+/g, " ").trim();
const first = (s: string) => norm(s).split(" ")[0] || "";
const swap = (s: string) => s.includes("’") ? s.replace(/’/g, "'") : s.replace(/'/g, "’");
const lev = (a: string, b: string) => { const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]); for (let j = 1; j <= b.length; j++) d[0][j] = j; for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); return d[a.length][b.length]; };

type Hit = { id: string; name: string; number: string; set: { name: string; ptcgoCode?: string; id: string }; images?: { small?: string }; supertype?: string; regulationMark?: string };
async function api(q: string, page = 1, size = 12): Promise<Hit[] | null> {
  for (let a = 0; a < 3; a++) {
    try {
      const r = await fetch(`https://api.pokemontcg.io/v2/cards?q=${encodeURIComponent(q)}&page=${page}&pageSize=${size}&select=id,name,number,set,images,supertype,regulationMark`, { signal: AbortSignal.timeout(40000) });
      if (r.ok) return (await r.json())?.data || [];
    } catch { /* retry */ }
    await new Promise(res => setTimeout(res, 800 * (a + 1)));
  }
  return null;   // the card database didn't answer - different from "no such card"
}
// one request per set instead of one per card: the whole set, matched here by number
const setCache = new Map<string, Promise<Hit[] | null>>();
function setCards(series: string) {
  if (!setCache.has(series)) setCache.set(series, (async () => {
    const all: Hit[] = [];
    for (let p = 1; p <= 5; p++) { const h = await api(`set.name:"${series}"`, p, 250); if (h === null) return all.length ? all : null; all.push(...h); if (h.length < 250) break; }
    return all;
  })());
  return setCache.get(series)!;
}
async function match(r: Row) {
  const num = r.code.split("/")[0].replace(/^0+(?=\d)/, ""), total = r.code.split("/")[1]?.replace(/^0+(?=\d)/, "") || "";
  if (!num) return { why: "no card number" };
  const series = r.series.replace(/"/g, "");
  const cards = await setCards(series);
  let hits: Hit[] = (cards || []).filter(c => c.number.replace(/^0+(?=\d)/, "").toLowerCase() === num.toLowerCase());
  let via = "set+number";
  if (!hits.length) {
    const a = await api(`name:"${r.name.replace(/"/g, "")}" number:${num}`), b = await api(`name:"${swap(r.name).replace(/"/g, "")}" number:${num}`);
    if (a === null && b === null && cards === null) return { why: "the card database didn't answer - try again" };
    hits = [...(a || []), ...(b || [])]; via = "name+number";
  }
  if (!hits.length) return { why: cards && cards.length ? `${series} has no card #${num} in the database` : "set not in the card database yet" };
  const inSet = hits.filter(c => norm(c.set.name) === norm(series));
  const pool = inSet.length ? inSet : hits;
  const sameName = pool.find(c => norm(c.name) === norm(r.name)) || pool.find(c => first(c.name) === first(r.name))
    || (inSet.length && norm(r.name).length >= 5 ? pool.find(c => lev(norm(c.name), norm(r.name)) <= 2) : undefined);   // a typo in the sheet: the set + number pin the card down
  if (!sameName) return { why: `${series} #${num} is "${pool[0].name}" in the database, not "${r.name}"`, cand: pool[0].name };
  if (!inSet.length && norm(sameName.set.name) !== norm(series)) return { why: `the name and number fit ${sameName.set.name}, not ${series}`, cand: sameName.name };
  const exact = norm(sameName.name) === norm(r.name);
  return { ok: sameName, exact, via, total };
}
async function sheetAccount(): Promise<string> {
  const key = `sheet_${SELLER.handle.toLowerCase()}`;
  const { data } = await admin.from("import_settings").select("value").eq("key", key).maybeSingle();
  if (data?.value) return String(data.value).replace(/"/g, "");
  const email = `sheet-${SELLER.handle.toLowerCase()}@janksmarket.sg`;
  let id = (await admin.auth.admin.createUser({ email, email_confirm: true })).data?.user?.id;
  if (!id) { const { data: l } = await admin.auth.admin.listUsers({ perPage: 1000 }); id = l?.users?.find(u => u.email === email)?.id; }
  if (!id) throw new Error("Couldn't set up the seller account");
  const { error } = await admin.from("profiles").upsert({ id, display_name: SELLER.handle, telegram: SELLER.handle, is_system: true,
    bio: "Sells from his own price list (a spreadsheet) - we mirror it here. Add the cards you want to your basket, then copy the message and DM him on Telegram." });
  if (error) throw new Error(error.message);
  await admin.from("import_settings").upsert({ key, value: id });
  return id;
}
async function pool<T, R>(xs: T[], n: number, f: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(xs.length); let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < xs.length) { const k = i++; out[k] = await f(xs[k]); } }));
  return out;
}

Deno.serve(async (req) => {
  const u = new URL(req.url), sec = req.headers.get("x-hook-secret") || "";
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const ok = await fetch(URL_ + "/rest/v1/rpc/agent_hook_ok", { method: "POST", headers: { apikey: key, Authorization: "Bearer " + key, "content-type": "application/json" }, body: JSON.stringify({ s: sec }) }).then(r => r.json()).catch(() => false);
  if (ok !== true) return json({ error: "no" }, 401);
  try {
    const { rows, skipped } = await inventory();
    let minOrder = 0;
    try { const s = await tab("Settings"); minOrder = +(s.find(r => /^minimum order/i.test(r[0] || ""))?.[1] || 0) || 0; } catch { /* optional */ }
    if (u.searchParams.get("dry")) {
      const off = +(u.searchParams.get("off") || 0), n = Math.min(+(u.searchParams.get("n") || 40), 400);
      const slice = rows.slice(off, off + n), res = await pool(slice, 6, async r => ({ r, m: await match(r) }));
      const good = res.filter(x => "ok" in x.m), bad = res.filter(x => !("ok" in x.m));
      return json({ rows: rows.length, skipped, minOrder, tried: slice.length, matched: good.length, exact: good.filter(x => (x.m as { exact?: boolean }).exact).length,
        unmatched: bad.map(x => `#${x.r.i} ${x.r.series} ${x.r.name} ${x.r.code}: ${(x.m as { why: string }).why}`),
        nameDiffers: good.filter(x => !(x.m as { exact?: boolean }).exact).map(x => `${x.r.name} -> ${((x.m as { ok: Hit }).ok).name}`) });
    }
    if (u.searchParams.get("publish")) {
      const rg = (u.searchParams.get("range") || "").split(",").map(Number), pick = (u.searchParams.get("pick") || "").split(",").map(Number).filter(n => Number.isInteger(n));
      const seller = await sheetAccount(), made: unknown[] = [], failed: string[] = [];
      const chosen = rg.length === 2 && rg.every(Number.isFinite) ? rows.slice(rg[0], rg[0] + Math.min(rg[1], 400)) : rows.filter(r => pick.includes(r.i)), res = await pool(chosen, 6, async r => ({ r, m: await match(r) }));
      for (const { r, m } of res) {
        if (!("ok" in m)) { failed.push(`#${r.i} ${r.series} ${r.name} ${r.code}: ${(m as { why: string }).why}`); continue; }
        const c = m.ok as Hit, setName = c.set.name;
        const { data: dup } = await admin.from("listings").select("id").eq("source", "sheet").eq("seller_id", seller).eq("set_name", setName).eq("card_number", c.number).eq("status", "active").limit(1);
        if (dup?.length) continue;
        const row = { seller_id: seller, card_name: c.name.slice(0, 120), set_name: setName.slice(0, 80), set_code: /^[A-Za-z0-9.-]{1,12}$/.test(c.set.ptcgoCode || "") ? c.set.ptcgoCode : null,
          card_number: c.number.slice(0, 16), lang: "EN", condition: "UNK", variant: "Normal", price: r.price, qty: Math.min(999, r.qty),
          image_url: /^https:\/\//.test(c.images?.small || "") ? c.images!.small : null, photos: [], ext_card_id: c.id.slice(0, 40),
          notes: `${minOrder ? `Min order S$${minOrder} · ` : ""}Add cards to your basket, copy the message and DM ${SELLER.name} on Telegram - he confirms the total and postage`.slice(0, 280),
          supertype: ((st: string) => ["Pokémon", "Trainer", "Energy"].includes(st) ? st : null)(c.supertype === "Pokemon" ? "Pokémon" : String(c.supertype)),
          regulation_mark: c.regulationMark && /^[A-Z]$/.test(c.regulationMark) ? c.regulationMark : null, playable: STANDARD.includes(String(c.regulationMark)),
          source: "sheet", source_url: null, source_name: SELLER.name };
        const { data, error } = await admin.from("listings").insert(row).select("id").single();
        if (error) failed.push(`#${r.i} ${r.name}: ${error.message}`); else made.push(data.id);
      }
      return json({ rows: rows.length, tried: chosen.length, listed: made.length, failed });
    }
    return json({ rows: rows.length, skipped, minOrder, sample: rows.slice(0, 3), account: await sheetAccount() });
  } catch (e) { return json({ error: String((e as Error).message || e) }, 500); }
});
