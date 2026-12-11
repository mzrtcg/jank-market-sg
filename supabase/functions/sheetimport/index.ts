// Price-list sheets (Google Sheets shared as "anyone with the link") -> listings.
// Reads the Inventory tab as CSV, matches every row to a real card by set + number (the name has to agree),
// and only lists rows that match. Everything else is reported, never guessed.
//   ?dry=1[&off=0&n=40]         match rows and report (nothing is written)
//   ?publish=1&pick=1,5,9       list those data rows (0-based, after skipping blank / sold-out rows)
// Authorised with the x-hook-secret header (same secret the agents use).
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const URL_ = Deno.env.get("SUPABASE_URL")!;
const admin = createClient(URL_, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });

const SHEET_ID = "18KgXXwbippPR0gjzVF7V5d1lMfTFuq5ZHsABIMDRefQ";
const SELLER = { handle: "Josefuteo", name: "@Josefuteo" };   // his own account on the site, so his listings sit together in one binder
const STANDARD = ["G", "H", "I"];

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

type Hit = { id: string; name: string; number: string; set: { name: string; ptcgoCode?: string; id: string }; images?: { small?: string }; supertype?: string; regulationMark?: string };
async function api(q: string): Promise<Hit[]> {
  for (let a = 0; a < 2; a++) {
    try {
      const r = await fetch(`https://api.pokemontcg.io/v2/cards?q=${encodeURIComponent(q)}&pageSize=12&select=id,name,number,set,images,supertype,regulationMark`, { signal: AbortSignal.timeout(15000) });
      if (r.ok) return (await r.json())?.data || [];
    } catch { /* retry */ }
  }
  return [];
}
async function match(r: Row) {
  const num = r.code.split("/")[0].replace(/^0+(?=\d)/, ""), total = r.code.split("/")[1]?.replace(/^0+(?=\d)/, "") || "";
  if (!num) return { why: "no card number" };
  const series = r.series.replace(/"/g, "");
  let hits = await api(`set.name:"${series}" number:${num}`);
  let via = "set+number";
  if (!hits.length) { hits = [...await api(`name:"${r.name.replace(/"/g, "")}" number:${num}`), ...await api(`name:"${swap(r.name).replace(/"/g, "")}" number:${num}`)]; via = "name+number"; }
  if (!hits.length) return { why: "not found in the card database" };
  const inSet = hits.filter(c => norm(c.set.name) === norm(series));
  const pool = inSet.length ? inSet : hits;
  const sameName = pool.find(c => norm(c.name) === norm(r.name)) || pool.find(c => first(c.name) === first(r.name));
  if (!sameName) return { why: `${series} #${num} is "${pool[0].name}" in the database, not "${r.name}"`, cand: pool[0].name };
  if (!inSet.length && norm(sameName.set.name) !== norm(series)) return { why: `the name and number fit ${sameName.set.name}, not ${series}`, cand: sameName.name };
  const exact = norm(sameName.name) === norm(r.name);
  return { ok: sameName, exact, via, total };
}
async function sheetAccount(): Promise<string> {
  const { data } = await admin.from("import_settings").select("value").eq("key", `sheet_${SELLER.handle.toLowerCase()}`).maybeSingle();
  if (data?.value) return String(data.value).replace(/"/g, "");
  const email = `sheet-${SELLER.handle.toLowerCase()}@janksmarket.sg`;
  let id = (await admin.auth.admin.createUser({ email, email_confirm: true })).data?.user?.id;
  if (!id) { const { data: l } = await admin.auth.admin.listUsers({ perPage: 1000 }); id = l?.users?.find(u => u.email === email)?.id; }
  if (!id) throw new Error("Couldn't set up the sheet account");
  const { error } = await admin.from("profiles").upsert({ id, display_name: SELLER.handle, telegram: SELLER.handle, is_system: true,
    bio: "Sells from his own price list (a spreadsheet) - we mirror it here. Add the cards you want to your basket, then copy the message and DM him on Telegram." });
  if (error) throw new Error(error.message);
  await admin.from("import_settings").upsert({ key: `sheet_${SELLER.handle.toLowerCase()}`, value: id });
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
      const off = +(u.searchParams.get("off") || 0), n = Math.min(+(u.searchParams.get("n") || 40), 80);
      const slice = rows.slice(off, off + n), res = await pool(slice, 6, async r => ({ r, m: await match(r) }));
      const good = res.filter(x => "ok" in x.m), bad = res.filter(x => !("ok" in x.m));
      return json({ rows: rows.length, skipped, minOrder, tried: slice.length, matched: good.length, exact: good.filter(x => (x.m as { exact?: boolean }).exact).length,
        unmatched: bad.map(x => ({ i: x.r.i, series: x.r.series, name: x.r.name, code: x.r.code, why: (x.m as { why: string }).why })),
        nameDiffers: good.filter(x => !(x.m as { exact?: boolean }).exact).map(x => ({ i: x.r.i, sheet: x.r.name, db: ((x.m as { ok: Hit }).ok).name })) });
    }
    if (u.searchParams.get("publish")) {
      const pick = (u.searchParams.get("pick") || "").split(",").map(Number).filter(n => Number.isInteger(n));
      const seller = await sheetAccount(), made: unknown[] = [], failed: unknown[] = [];
      const chosen = rows.filter(r => pick.includes(r.i)), res = await pool(chosen, 6, async r => ({ r, m: await match(r) }));
      for (const { r, m } of res) {
        if (!("ok" in m)) { failed.push({ i: r.i, name: r.name, why: (m as { why: string }).why }); continue; }
        const c = m.ok as Hit, setName = c.set.name;
        const { data: dup } = await admin.from("listings").select("id").eq("source", "sheet").eq("seller_id", seller).eq("set_name", setName).eq("card_number", c.number).eq("status", "active").limit(1);
        if (dup?.length) { failed.push({ i: r.i, name: r.name, why: "already listed" }); continue; }
        const row = { seller_id: seller, card_name: c.name.slice(0, 120), set_name: setName.slice(0, 80), set_code: /^[A-Za-z0-9.-]{1,12}$/.test(c.set.ptcgoCode || "") ? c.set.ptcgoCode : null,
          card_number: c.number.slice(0, 16), lang: "EN", condition: "UNK", variant: "Normal", price: r.price, qty: Math.min(999, r.qty),
          image_url: /^https:\/\//.test(c.images?.small || "") ? c.images!.small : null, photos: [], ext_card_id: c.id.slice(0, 40),
          notes: `${minOrder ? `Min order S$${minOrder} · ` : ""}Add cards to your basket, copy the message and DM ${SELLER.name} on Telegram - he confirms the total and postage`.slice(0, 280),
          supertype: ((st: string) => ["Pokémon", "Trainer", "Energy"].includes(st) ? st : null)(c.supertype === "Pokemon" ? "Pokémon" : String(c.supertype)),
          regulation_mark: c.regulationMark && /^[A-Z]$/.test(c.regulationMark) ? c.regulationMark : null, playable: STANDARD.includes(String(c.regulationMark)),
          source: "sheet", source_url: null, source_name: SELLER.name };
        const { data, error } = await admin.from("listings").insert(row).select("id").single();
        if (error) failed.push({ i: r.i, name: r.name, why: error.message }); else made.push({ id: data.id, name: row.card_name, set: setName, no: row.card_number, price: row.price, qty: row.qty });
      }
      return json({ listed: made.length, made, failed });
    }
    return json({ rows: rows.length, skipped, minOrder, sample: rows.slice(0, 3) });
  } catch (e) { return json({ error: String((e as Error).message || e) }, 500); }
});
