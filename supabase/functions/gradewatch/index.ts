// Grading-candidate flagger (no AI, no cost). mode=fill: fetch name/illustrator/Pokemon id/rarity from TCGdex for cards in tcg_prices (up to 60 a call, cached in card_meta).
// mode=report (weekly): score every card by Pokemon popularity, artist and rarity, add the overseas PSA 10 price when known (PokeInvest, cached, max 12 new lookups a run),
// save to grade_flags and post the top picks to the Janks Control group. Draft only: it flags, you decide what to send for grading.
// Auth: x-hook-secret (agent_hook_ok). Secrets: TG_BOT_TOKEN, TG_ADMIN_CHAT.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import { allRows } from "../_shared/text.ts";

const URL_ = Deno.env.get("SUPABASE_URL")!;
const db = createClient(URL_, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const BOT = Deno.env.get("TG_BOT_TOKEN") || "", ADMIN = String(Deno.env.get("TG_ADMIN_CHAT") || "");
const API_ROOT = "https://api.tcgdex.net/v2";
const GRADE_FEE = 25; // rough US$ per card (fee + shipping), used for the "worth it" test
const TIER1 = new Set([6, 25, 133, 150, 151, 197, 249, 384, 94, 448, 282, 658, 143, 243]); // Charizard, Pikachu, Eevee, Mewtwo, Mew, Umbreon, Lugia, Rayquaza, Gengar, Lucario, Gardevoir, Greninja, Snorlax, Raikou
const TIER2 = new Set([1, 3, 4, 5, 7, 9, 38, 39, 54, 59, 104, 130, 131, 134, 135, 136, 149, 155, 175, 196, 244, 245, 250, 380, 381, 445, 470, 471, 487, 493, 570, 700, 745, 778, 1007, 1008]);
const ARTISTS = ["mitsuhiro arita", "yuu nishida", "atsushi furusawa", "narumi sato", "kouki saitou", "akira komayama", "5ban graphics", "shigenori negishi", "aky cg works", "sanosuke sakuma", "ryuta fuse", "tomokazu komiya", "naoki saito", "sowsow", "saya tsuruta", "mizue", "kawayoo", "you iribi", "hideki ishikawa", "midori harada", "ken sugimori", "planeta tsuji", "teeziro", "shin nagasawa", "oswaluigi", "anesaki dynamic", "gidora", "jerky", "eske yoshinob", "toyste beach", "kirisaki", "nelnal", "nagimiso", "satoshi shirai", "kagemaru himeno", "takumi wada", "souichirou gunjima", "tika matsuno", "hasuno", "ayaka yoshida",
  // added 20 Dec 2026 from collector research (janks/research/popular-artists-species.md)
  "shinji kanda", "danciao", "akira egawa", "yoroyuki echigawa", "kantaro", "atsuko nishida"];

// Card ids come in three spellings: pokemontcg.io (me2pt5-136, sv3pt5-25, zsv10pt5-34), TCGdex (me02.5-136, sv03.5-025)
// and Japanese/Chinese ("jp/M6-108", "cn/..."). TCGdex only knows its own, so try each spelling (same rules as tcgprices).
function enCandidates(id: string): string[] {
  const m = id.match(/^(.+)-([^-]+)$/); if (!m) return [id];
  let s = m[1]; const num = m[2];
  if (s === "zsv10pt5") s = "sv10.5b"; else if (s === "rsv10pt5") s = "sv10.5w";
  else s = s.replace(/pt5$/, ".5").replace(/^(sv|me)(\d)(?=\D|$)/, "$10$2");
  const pad = /^\d+$/.test(num) ? num.padStart(3, "0") : num;
  return [...new Set([id, `${s}-${num}`, `${s}-${pad}`])];
}
async function fetchCard(ext: string) {
  let lang = "en", id = ext;
  if (ext.startsWith("jp/")) { lang = "ja"; id = ext.slice(3); } else if (ext.startsWith("cn/")) { lang = "zh-cn"; id = ext.slice(3); }
  // TCGdex pads Japanese/Chinese numbers to 3 digits (M6-001); our ids may not (jp/M6-1)
  const ids = lang === "en" ? enCandidates(id) : [...new Set([id, id.replace(/-(\d{1,2})$/, (_, n) => "-" + n.padStart(3, "0"))])];
  for (const l of lang === "zh-cn" ? ["zh-cn", "zh-tw"] : [lang]) for (const i of ids) {
    try {
      const r = await fetch(`${API_ROOT}/${l}/cards/${encodeURIComponent(i)}`, { signal: AbortSignal.timeout(8000) });
      if (r.status === 404) continue;
      if (r.ok) return await r.json();
      return undefined;   // server trouble: try again next run
    } catch (_) { return undefined; }
  }
  return null;   // not in the catalogue
}

// Rows saved with no name before this fix (or more than a week ago) get another try.
const RETRY_BEFORE = Math.max(Date.parse("2026-12-20T14:00:00Z"), Date.now() - 7 * 864e5);
async function fill() {
  const have = await allRows((a, z) => db.from("card_meta").select("ext_card_id,name,fetched_at").order("ext_card_id").range(a, z));
  const seen = new Set((have || []).filter((r: any) => r.name || (r.fetched_at && Date.parse(r.fetched_at) >= RETRY_BEFORE)).map((r: any) => r.ext_card_id));
  const all = await allRows((a, z) => db.from("tcg_prices").select("ext_card_id").order("ext_card_id").range(a, z));
  const pending = (all || []).map((r: any) => r.ext_card_id).filter((i: string) => !seen.has(i) && /^[A-Za-z0-9._\/-]+$/.test(i));
  const todo = pending.slice(0, 60);
  let done = 0;
  for (let i = 0; i < todo.length; i += 10) {
    await Promise.all(todo.slice(i, i + 10).map(async (id: string) => {
      const c: any = await fetchCard(id);
      if (c === undefined) return;   // TCGdex trouble: leave it for the next run
      const row = c ? { ext_card_id: id, name: c.name ?? null, set_name: c.set?.name ?? null, num: c.localId ?? null, rarity: c.rarity ?? null, illustrator: c.illustrator ?? null, dex: Array.isArray(c.dexId) ? c.dexId : [], fetched_at: new Date().toISOString() }
                    : { ext_card_id: id, name: null, fetched_at: new Date().toISOString() };
      if (c) done++;
      await db.from("card_meta").upsert(row);
    }));
  }
  return { fetched: done, tried: todo.length, left: Math.max(0, pending.length - todo.length) };
}

const rawUsd = (p: any) => { const v: number[] = []; for (const k of Object.keys(p || {})) { const m = Number(p[k]?.market ?? p[k]?.mid); if (m > 0) v.push(m); } return v.length ? Math.min(...v) : null; };
const psa10 = (d: any) => { const g = (d?.graded || []).filter((x: any) => x.grader === "PSA" && String(x.grade) === "10").sort((a: any, b: any) => (b.sales || 0) - (a.sales || 0))[0]; return g ? { usd: Number(g.median_usd) || null, sales: Number(g.sales) || 0 } : null; };

// PSA 9 / PSA 10 sales picture from the cached overseas data (no real population: PSA pop needs a paid source)
const gradeInfo = (d: any) => {
  const L = (d?.graded || []).filter((x: any) => x.grader === "PSA");
  const best = (g: string) => L.filter((x: any) => String(x.grade) === g).sort((a: any, b: any) => (b.sales || 0) - (a.sales || 0))[0];
  const e9 = best("9"), e10 = best("10");
  return { has: L.length > 0, s10: Number(e10?.sales) || 0, m9: Number(e9?.median_usd) || null, s9: Number(e9?.sales) || 0 };
};

async function report(quiet: boolean) {
  const [meta, px, ov, { data: refs }] = await Promise.all([
    allRows((a, z) => db.from("card_meta").select("*").not("name", "is", null).order("ext_card_id").range(a, z)),
    allRows((a, z) => db.from("tcg_prices").select("ext_card_id,prices").order("ext_card_id").range(a, z)),
    allRows((a, z) => db.from("overseas_prices").select("ext_card_id,data").order("ext_card_id").range(a, z)),
    db.from("research_ref").select("kind,key,weight")]);
  // the Research agent's live list (research_ref) adds to the built-in artist and Pokémon lists
  const refArtists = new Set((refs || []).filter((r: any) => r.kind === "artist").map((r: any) => r.key));
  const refTop = new Set((refs || []).filter((r: any) => r.kind === "species" && r.weight >= 3).map((r: any) => Number(r.key)));
  const refFav = new Set((refs || []).filter((r: any) => r.kind === "species" && r.weight < 3).map((r: any) => Number(r.key)));
  const price = new Map((px || []).map((r: any) => [r.ext_card_id, rawUsd(r.prices)]));
  const over = new Map((ov || []).map((r: any) => [r.ext_card_id, r.data]));
  const base = (m: any) => {
    let s = 0; const why: string[] = [];
    const dex: number[] = m.dex || [];
    if (dex.some(d => TIER1.has(d) || refTop.has(d))) { s += 3; why.push("top-tier Pokémon"); } else if (dex.some(d => TIER2.has(d) || refFav.has(d))) { s += 2; why.push("fan-favourite Pokémon"); }
    const il = String(m.illustrator || "").toLowerCase();
    if (il && (ARTISTS.includes(il) || refArtists.has(il))) { s += 2; why.push(`artist ${m.illustrator}`); }
    const r = String(m.rarity || "").toLowerCase();
    if (/illustration|hyper|secret|ultra|rainbow|special|gold|shiny/.test(r)) { s += 2; why.push(m.rarity); } else if (/holo|rare/.test(r)) { s += 1; }
    return { s, why };
  };
  // look up PSA 10 for the best un-priced picks (cached 7 days by the overseas function; max 12 per run)
  const ranked = (meta || []).map((m: any) => ({ m, ...base(m) })).filter(x => x.s >= 3).sort((a, b) => b.s - a.s);
  let looked = 0;
  const lookup = async (id: string) => {
    const r = await fetch(`${URL_}/functions/v1/overseas`, { method: "POST", headers: { "content-type": "application/json", apikey: Deno.env.get("SUPABASE_ANON_KEY") || "" }, body: JSON.stringify({ ext: id }), signal: AbortSignal.timeout(15000) }).then(r => r.json()).catch(() => null);
    looked++; if (r?.data) over.set(id, r.data);
  };
  for (const x of ranked) { if (looked >= 12) break; if (!over.has(x.m.ext_card_id)) await lookup(x.m.ext_card_id); }
  // thin-market scan: also price-check pricier cards of ANY rarity (max 20 new lookups a run; cached 7 days)
  const extra = (meta || []).filter((m: any) => !over.has(m.ext_card_id) && ((price.get(m.ext_card_id) as number) || 0) >= 3).sort((a: any, b: any) => (price.get(b.ext_card_id) as number) - (price.get(a.ext_card_id) as number));
  for (const m of extra) { if (looked >= 32) break; await lookup(m.ext_card_id); }
  const cands = (meta || []).map((m: any) => ({ m, ...base(m) })).filter(x => x.s >= 3 || over.has(x.m.ext_card_id));
  const rows = cands.map(({ m, s, why }) => {
    const raw = price.get(m.ext_card_id) as number | null, g = psa10(over.get(m.ext_card_id));
    let sc = s; const reasons = [...why];
    if (g?.usd && g.sales >= 2) {
      const net = g.usd - (raw ?? 0) - GRADE_FEE;
      if (net >= 30) { sc += 3; reasons.push(`PSA 10 ≈ US$${Math.round(g.usd)} (${g.sales} sales), net ≈ US$${Math.round(net)} after grading`); }
      else if (net >= 10) { sc += 2; reasons.push(`PSA 10 ≈ US$${Math.round(g.usd)} (${g.sales} sales)`); }
      else reasons.push(`PSA 10 only ≈ US$${Math.round(g.usd)}: grading fee eats it`);
    }
    const gi = gradeInfo(over.get(m.ext_card_id));
    if (gi.has && gi.s10 <= 1 && gi.m9 && gi.m9 >= 30 && gi.s9 >= 2) { sc += 5; reasons.unshift(`THIN PSA 10 market (${gi.s10} sale${gi.s10 === 1 ? "" : "s"}) but PSA 9 ≈ US$${Math.round(gi.m9)} (${gi.s9} sales)`); }
    return { ext_card_id: m.ext_card_id, score: sc, reasons, raw_usd: raw, psa10_usd: g?.usd ?? null, psa10_sales: g?.sales ?? null, name: m.name, set_name: m.set_name, num: m.num };
  }).sort((a, b) => b.score - a.score);
  await db.from("grade_flags").upsert(rows.map(({ name, set_name, num, ...r }) => ({ ...r, updated_at: new Date().toISOString() })));
  const thin = rows.filter(r => r.reasons[0]?.startsWith("THIN")).slice(0, 8);
  const top = rows.filter(r => r.score >= 5 && !r.reasons[0]?.startsWith("THIN")).slice(0, 10);
  const lines = ["🔎 Grading watch: cards worth a look for PSA 10 (draft only, you decide)", ""];
  for (const t of top) lines.push(`• ${t.name} ${t.set_name ?? ""} #${t.num ?? ""} (${t.ext_card_id}) score ${t.score}${t.raw_usd ? ` · raw ≈ US$${t.raw_usd.toFixed(0)}` : ""}\n  ${t.reasons.join(" · ")}`);
  if (!top.length) lines.push("Nothing scores high enough yet. More cards are still being profiled.");
  if (thin.length) { lines.push("", "🕳 Thin PSA 10 market (few or no PSA 10 sales, real pop not checked; verify on PSA before submitting):"); for (const t of thin) lines.push(`• ${t.name} ${t.set_name ?? ""} #${t.num ?? ""} (${t.ext_card_id})${t.raw_usd ? ` raw ≈ US$${t.raw_usd.toFixed(0)}` : ""}\n  ${t.reasons[0]}`); }
  const text = lines.join("\n").slice(0, 3900);
  if (BOT && ADMIN && !quiet) await fetch(`https://api.telegram.org/bot${BOT}/sendMessage`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ chat_id: ADMIN, text, disable_web_page_preview: true }) });
  await db.from("agent_log").insert({ actor: "valuation", kind: "grading", action: "grade_watch", summary: `Grading watch: ${rows.length} candidates scored, ${top.length} flagged, ${thin.length} thin-market, ${looked} PSA lookups.` }).then(() => {}, () => {});
  return { scored: rows.length, flagged: top.length, thin: thin.length, looked, text };
}

Deno.serve(async (req) => {
  const { data: ok } = await db.rpc("agent_hook_ok", { s: req.headers.get("x-hook-secret") ?? "" });
  if (ok !== true) return new Response("forbidden", { status: 403 });
  const q = new URL(req.url).searchParams;
  if (q.get("mode") === "report") return Response.json({ ok: true, ...(await report(q.get("quiet") === "1")) });
  return Response.json({ ok: true, ...(await fill()) });
});
