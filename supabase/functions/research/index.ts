// Research agent (weekly, Sundays 8:30 PM Singapore, cron research-weekly). Shared tools.
// 1. Asks Claude (AGENT_MODEL, default Haiku) with up to 3 web searches which artists, Pokémon and playable commons
//    collectors want right now, and adds them to research_ref (seed rows are never removed).
// 2. Profiles the owner's personal collection (owner_collection, from the Dex export) on TCGdex, scores each card by
//    artist, Pokémon, rarity, variant and raw price, and puts the best into tcg_prices so the grading watch scores them.
//    Research only: nothing here lists, prices or sells the owner's cards.
// 3. Flags live listings on the site whose card matches the list and is priced under 80% of market.
// 4. Leaves one note in bot_log for the 9:40 PM evening digest.
// Switch: agents.enabled for key "research". Auth: x-hook-secret. Query: ?ai=0 skips the Claude call, ?limit=N profiles up to N cards (default 250).
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const MODEL = Deno.env.get("AGENT_MODEL") ?? "claude-haiku-5-5";
const DEX = "https://api.tcgdex.net/v2";
const USD_SGD = 1.35, EUR_SGD = 1.47;
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
const clean = (s: unknown, n: number) => String(s ?? "").replace(/[\u0000-\u001f<>]/g, " ").trim().slice(0, n);

async function refresh(): Promise<string> {
  const key = Deno.env.get("ANTHROPIC_API_KEY"); if (!key) return "no Anthropic key, list not refreshed";
  const prompt = "Search the web for what Pokémon TCG collectors want right now (this month), then call save_list once with what you found. Write no other text. " +
    "artists: illustrators whose cards sell above similar cards. species: Pokémon with strong collector demand, with National Dex number. " +
    "playable: common or uncommon cards that sell above bulk because they are played in decks. At most 8 of each, only what your search results support, why under 15 words.";
  const item = (extra: Record<string, unknown>) => ({ type: "array", maxItems: 8, items: { type: "object", properties: { name: { type: "string" }, why: { type: "string" }, ...extra }, required: ["name"] } });
  const saveList = { name: "save_list", description: "Save the list of what collectors want now.", input_schema: { type: "object",
    properties: { artists: item({}), species: item({ dex: { type: "integer" } }), playable: item({}) }, required: ["artists", "species", "playable"] } };
  const r = await fetch("https://api.anthropic.com/v1/messages", { method: "POST", signal: AbortSignal.timeout(100000),
    headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({ model: MODEL, max_tokens: 4000, tools: [{ type: "web_search_20250305", name: "web_search", max_uses: 3 }, saveList], messages: [{ role: "user", content: prompt }] }) });
  const out = await r.json().catch(() => null);
  if (!r.ok || !out) return `Claude call failed (${r.status})`;
  // the list arrives as the save_list tool call; fall back to JSON in the text if the model wrote it out instead
  let j: any = (out.content || []).find((b: any) => b.type === "tool_use" && b.name === "save_list")?.input;
  if (!j) {
    const text = (out.content || []).filter((b: any) => b.type === "text").map((b: any) => b.text).join("").replace(/```(json)?/g, "");
    const m = text.match(/\{[\s\S]*\}/); try { j = m ? JSON.parse(m[0]) : null; } catch { j = null; }
    if (!j) return `Claude gave no list (stop: ${out.stop_reason})`;
  }
  const rows: any[] = [], now = new Date().toISOString();
  for (const a of (j.artists || []).slice(0, 8)) { const k = clean(a.name, 40).toLowerCase(); if (/^[\p{L}0-9 .'&-]{2,40}$/u.test(k)) rows.push({ kind: "artist", key: k, weight: 2, note: clean(a.why, 140), source: "ai", updated_at: now }); }
  for (const s of (j.species || []).slice(0, 8)) { const d = Number(s.dex); if (Number.isInteger(d) && d > 0 && d < 1100) rows.push({ kind: "species", key: String(d), weight: 2, note: clean(`${s.name}: ${s.why}`, 140), source: "ai", updated_at: now }); }
  for (const p of (j.playable || []).slice(0, 8)) { const k = clean(p.name, 40).toLowerCase(); if (/^[\p{L}0-9 .'&-]{2,40}$/u.test(k)) rows.push({ kind: "playable", key: k, weight: 2, note: clean(p.why, 140), source: "ai", updated_at: now }); }
  // never lower a seed weight: only insert new keys, and refresh notes on rows the agent added earlier
  const { data: have } = await db.from("research_ref").select("kind,key,source");
  const seen = new Map((have || []).map((x: any) => [`${x.kind}|${x.key}`, x.source]));
  const fresh = rows.filter(x => !seen.has(`${x.kind}|${x.key}`) || seen.get(`${x.kind}|${x.key}`) === "ai");
  if (fresh.length) await db.from("research_ref").upsert(fresh);
  const added = rows.filter(x => !seen.has(`${x.kind}|${x.key}`));
  const u = out.usage || {};
  return `${added.length} new on the list${added.length ? ` (${added.map(x => x.key).slice(0, 6).join(", ")})` : ""}; ${u.input_tokens ?? "?"} in / ${u.output_tokens ?? "?"} out tokens`;
}

async function fetchCard(ext: string) {
  const ja = ext.startsWith("jp/"), id = ja ? ext.slice(3) : ext;
  try { const r = await fetch(`${DEX}/${ja ? "ja" : "en"}/cards/${encodeURIComponent(id)}`, { signal: AbortSignal.timeout(8000) }); return r.ok ? await r.json() : null; } catch { return null; }
}
const pricesOf = (c: any) => {
  const tp = c?.pricing?.tcgplayer, cm = c?.pricing?.cardmarket, prices: Record<string, unknown> = {}; let pid: number | null = null;
  if (tp && typeof tp === "object") for (const [k, v] of Object.entries(tp) as [string, any][]) if (v && typeof v === "object" && v.marketPrice != null) { prices[k] = { market: v.marketPrice, low: v.lowPrice ?? null, high: v.highPrice ?? null }; pid = pid ?? v.productId ?? null; }
  return { prices: Object.keys(prices).length ? prices : null, url: pid ? `https://www.tcgplayer.com/product/${pid}` : null,
    cm: cm && typeof cm === "object" && cm.trend != null ? { trendPrice: cm.trend, averageSellPrice: cm.avg ?? null } : null, image: c?.image ? `${c.image}/high.webp` : null };
};
// raw price in US$ for the variant owned (n normal/holo, r and p reverse); Japanese cards use Cardmarket
const rawFor = (p: any, v: string) => {
  const t = p.prices || {};
  const usd = v === "r" || v === "p" ? t["reverse-holofoil"]?.market : (t.normal?.market ?? t.holofoil?.market);
  if (usd != null) return Number(usd);
  return p.cm?.trendPrice != null ? Number(p.cm.trendPrice) * EUR_SGD / USD_SGD : null;
};

async function run(limit: number, ai: boolean) {
  const notes: string[] = [];
  if (ai) notes.push(await refresh().catch(e => `Claude call failed (${String(e).slice(0, 80)})`));
  const { data: refs } = await db.from("research_ref").select("kind,key,weight");
  const art = new Map<string, number>(), spc = new Map<number, number>(), play = new Map<string, number>();
  for (const r of refs || []) { if (r.kind === "artist") art.set(r.key, r.weight); else if (r.kind === "species") spc.set(Number(r.key), Math.max(spc.get(Number(r.key)) || 0, r.weight)); else play.set(r.key, r.weight); }

  // profile owned cards that TCGdex knows and card_meta doesn't have yet
  const { data: owned } = await db.from("owner_collection").select("dex_id,variant,lang,tcgdex_id,rarity_class").not("tcgdex_id", "is", null).limit(5000);
  const extOf = (o: any) => o.lang === "ja" ? `jp/${o.tcgdex_id}` : o.tcgdex_id;
  const exts = [...new Set((owned || []).map(extOf))];
  // card_meta is small (a few thousand rows): load it whole rather than send 1,500 ids in a URL
  const { data: metaAll } = await db.from("card_meta").select("ext_card_id,name,rarity,illustrator,dex").not("name", "is", null).limit(20000);
  const want = new Set(exts), metaAllMap = new Map((metaAll || []).map((m: any) => [m.ext_card_id, m]));
  const meta = new Map((metaAll || []).filter((m: any) => want.has(m.ext_card_id)).map((m: any) => [m.ext_card_id, m]));
  const fetched = new Map<string, any>();
  const todo = exts.filter(e => !meta.has(e)).slice(0, limit);
  for (let i = 0; i < todo.length; i += 15) await Promise.all(todo.slice(i, i + 15).map(async e => {
    const c = await fetchCard(e); if (!c) return;
    const row = { ext_card_id: e, name: c.name ?? null, set_name: c.set?.name ?? null, num: c.localId ?? null, rarity: c.rarity ?? null, illustrator: c.illustrator ?? null, dex: Array.isArray(c.dexId) ? c.dexId : [], fetched_at: new Date().toISOString() };
    meta.set(e, row); fetched.set(e, pricesOf(c)); await db.from("card_meta").upsert(row);
  }));
  const left = exts.filter(e => !meta.has(e)).length;

  // score owned cards
  const base = (m: any, v: string) => {
    let s = 0; const why: string[] = [];
    const sw = Math.max(0, ...((m.dex || []) as number[]).map(d => spc.get(d) || 0)); if (sw) { s += sw; why.push(sw >= 3 ? "top Pokémon" : "popular Pokémon"); }
    const aw = art.get(String(m.illustrator || "").toLowerCase()); if (aw) { s += aw; why.push(`artist ${m.illustrator}`); }
    const pw = play.get(String(m.name || "").toLowerCase()); if (pw) { s += pw; why.push("played in decks"); }
    if (/illustration|special|hyper|ultra|secret|gold|shiny/i.test(m.rarity || "")) { s += 2; why.push(m.rarity); }
    if (v === "r" || v === "p") s += 1;
    return { s, why };
  };
  const cand = (owned || []).map(o => { const e = extOf(o), m = meta.get(e); return m ? { o, e, m, ...base(m, o.variant) } : null; }).filter((x: any) => x && x.s >= 3) as any[];
  cand.sort((a, b) => b.s - a.s);
  const top = cand.slice(0, 40);
  // current prices for the top candidates (fresh from TCGdex), saved to tcg_prices so the grading watch scores them
  await Promise.all(top.filter(x => !fetched.has(x.e)).map(async x => { const c = await fetchCard(x.e); if (c) fetched.set(x.e, pricesOf(c)); }));
  const priceRows = top.filter(x => fetched.get(x.e)?.prices || fetched.get(x.e)?.cm).map(x => ({ ext_card_id: x.e, ...fetched.get(x.e), updated_at: new Date().toISOString() }));
  if (priceRows.length) await db.from("tcg_prices").upsert([...new Map(priceRows.map(r => [r.ext_card_id, r])).values()]);
  for (const x of top) { const raw = fetched.get(x.e) ? rawFor(fetched.get(x.e), x.o.variant) : null; x.raw = raw; if (raw != null && raw >= 1) { x.s += 2; x.why.push(`raw ≈ US$${raw.toFixed(2)}`); } else if (raw != null && raw >= 0.5) { x.s += 1; x.why.push(`raw ≈ US$${raw.toFixed(2)}`); } }
  top.sort((a, b) => b.s - a.s);
  const { data: prev } = await db.from("research_picks").select("ext_card_id").eq("source", "owned");
  const old = new Set((prev || []).map((p: any) => p.ext_card_id));
  const newOwned = top.filter(x => x.s >= 6 && !old.has(x.e));
  if (newOwned.length) await db.from("research_picks").upsert(newOwned.map(x => ({ source: "owned", ext_card_id: x.e, name: x.m.name, score: x.s, reasons: x.why, raw_usd: x.raw })), { onConflict: "source,ext_card_id" });

  // live listings that match the list and are priced under 80% of market
  const { data: lst } = await db.from("listings").select("id,card_name,ext_card_id,price,variant").eq("status", "active").not("ext_card_id", "is", null).gt("price", 0).limit(5000);
  const lids = [...new Set((lst || []).map((l: any) => l.ext_card_id))];
  const { data: lp } = await db.from("tcg_prices").select("ext_card_id,prices,cm").limit(20000);
  const lset = new Set(lids), lmeta = metaAllMap, lprice = new Map((lp || []).filter((p: any) => lset.has(p.ext_card_id)).map((p: any) => [p.ext_card_id, p]));
  const deals = (lst || []).map((l: any) => {
    const m = lmeta.get(l.ext_card_id), p = lprice.get(l.ext_card_id); if (!m || !p) return null;
    const b = base(m, /reverse/i.test(l.variant || "") ? "r" : "n"); if (b.s < 3) return null;
    // only modern cards with a TCGplayer price for that variant: Cardmarket's trend and vintage editions mix up prices
    const t = p.prices || {}, rev = /reverse/i.test(l.variant || "");
    const raw = rev ? t["reverse-holofoil"]?.market : (t.normal?.market ?? t.holofoil?.market); if (raw == null || raw < 1) return null;
    const mkt = raw * USD_SGD; if (Number(l.price) > 0.8 * mkt) return null;
    return { id: l.id, e: l.ext_card_id, name: l.card_name, price: Number(l.price), mkt, s: b.s, why: b.why };
  }).filter(Boolean).sort((a: any, b: any) => (b.mkt - b.price) - (a.mkt - a.price)).slice(0, 5) as any[];
  if (deals.length) await db.from("research_picks").upsert(deals.map(d => ({ source: "listing", ext_card_id: d.e, name: d.name, score: d.s, reasons: d.why, raw_usd: d.mkt / USD_SGD })), { onConflict: "source,ext_card_id" });

  const lines = [...notes.map(n => `List: ${n}`), `Your collection: ${meta.size} of ${exts.length} cards profiled${left ? `, ${left} still to do` : ""}, ${newOwned.length} new pick(s) for grading or raw value.`];
  for (const x of newOwned.slice(0, 6)) lines.push(`• ${x.m.name} (${x.e}${x.o.variant === "r" ? ", reverse" : ""}): ${x.why.join(", ")}`);
  if (deals.length) { lines.push("Listings under 80% of market that match the list:"); for (const d of deals) lines.push(`• ${d.name}: S$${d.price.toFixed(2)} vs about S$${d.mkt.toFixed(2)} (listing ${d.id})`); }
  const title = `Research: ${newOwned.length} new pick(s) in your collection${deals.length ? `, ${deals.length} cheap listing(s)` : ""}`;
  await db.from("bot_log").insert({ biz: "shared", agent: "research", level: "info", title: title.slice(0, 140), body: lines.join("\n").slice(0, 4000) }).then(() => {}, () => {});
  return { title, newOwned: newOwned.length, deals: deals.length, profiled: meta.size, total: exts.length, left, notes };
}

Deno.serve(async (req) => {
  const { data: ok } = await db.rpc("agent_hook_ok", { s: req.headers.get("x-hook-secret") ?? "" });
  if (ok !== true) return new Response("forbidden", { status: 403 });
  const ag = (await db.from("agents").select("enabled").eq("key", "research").maybeSingle()).data;
  if (ag && ag.enabled === false) return json({ paused: true });
  const q = new URL(req.url).searchParams;
  const limit = Math.min(2000, Math.max(0, Number(q.get("limit") ?? 250) || 0));
  await db.from("agents").update({ status: "working", current_task: "Weekly research" }).eq("key", "research");
  try {
    const r = await run(limit, q.get("ai") !== "0");
    await db.from("agents").update({ status: "idle", current_task: null, last_run: new Date().toISOString(), last_summary: r.title, last_error: null, updated_at: new Date().toISOString() }).eq("key", "research");
    return json({ ok: true, ...r });
  } catch (e) {
    await db.from("agents").update({ status: "error", current_task: null, last_run: new Date().toISOString(), last_error: String((e as Error).message || e).slice(0, 300) }).eq("key", "research");
    return json({ ok: false, error: String(e) }, 500);
  }
});
