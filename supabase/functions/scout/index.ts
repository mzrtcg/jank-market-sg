// Carousell scout: searches Carousell for Pokémon single cards, reads each new listing with the same reader the Sell form uses
// (cardread), and lists only the ones it is sure about under the "Carousell listings" account, with a Claim on Carousell link.
// Also checks that listings it brought over are still up (a 404/410 marks them sold).
// Sure = a single card (not graded, not a bundle), >= 75% confident, found in the card database by name + number, has a price and photos.
// Caps: cardread allows 30 reads and 30 listings a day per account, so the scout can never flood the site. The scout's own
// account can be given another limit with import_settings 'carousell_daily_reads'; each of the 8 daily runs reads its share.
// Trial: ?reads=N (authed, up to 150) reads N listings in this run and skips bulk lots and the still-up check; &q=words searches just that.
// A listing whose read failed for a reason on our side (AI reader down, Carousell not answering) is not marked seen, so it's retried.
// Sellers who asked to be removed (carousell_optout) are never listed again.
// Bulk lots: a few extra searches ("pokemon bulk" etc.) find bulk/jank lot sales. Those are never listed as singles: up to
// LOTS_PER_RUN new ones a run go to Sourcing (lotintake, source 'carousell') with the listing's text, photo and link, like the
// Telegram reader's bulk posts. Reading a lot page is a plain page fetch, not a cardread read; lotintake keeps its own daily cap.
// Auth: x-run-token (pg_cron) or x-hook-secret. ?dry=1 searches and filters only.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const URL_ = Deno.env.get("SUPABASE_URL")!;
const admin = createClient(URL_, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
const UA = "Mozilla/5.0 (compatible; JankMarketSG scout; +https://janksmarket.sg)";
const QUERIES = ["pokemon tcg single", "pokemon card", "japanese pokemon card", "pokemon holo rare card"];
const LOT_QUERIES = ["pokemon bulk", "pokemon jank", "pokemon cards lot"], LOTS_PER_RUN = 2;
// a bulk-lot sale title (wanted/buying posts are not sales); the Telegram reader uses the same words
const BULK = /\b(bulk|janks?|lots?)\b/i, WANTED = /\b(wtb|want to buy|wanted|buying|buyback|looking for|lf)\b/i;
// bulk-word titles that are sealed product, grading services or another game: not a card lot, so they fall through to the usual skip
const NOT_LOT = /\b(psa|bgs|cgc|grading|slabs?|graded|box(es)?|packs?|booster|etb|sealed|tins?|one piece|yu-?gi-?oh|digimon|lorcana|mtg|dragon ball)\b/i;
const PER_RUN = 4, MIN_CONF = 0.75, STANDARD = ["H", "I", "J"], MAX_PRICE = 2000;
// titles that aren't one raw single card
const NOT_SINGLE = /\b(wtb|want to buy|wanted|buyback|buying|bulk|lots?|bundles?|booster|packs?|boxe?s?|etb|tins?|sealed|decks?|sleeves?|binders?|toploaders?|playmats?|dice|plush|figures?|psa|bgs|cgc|slabs?|graded|albums?|mystery|random|proxy|proxies|custom|fake|replica|orica|digimon|yu-?gi-?oh|one piece|lorcana|mtg|magic the gathering|dragon ball|collection|set of|cards? set|full set|complete set|\d+\s?(pcs|pieces|cards))\b/i;

// a card number in the title ("076 095") means words like "collection" or "deck" name its set, not a pile of cards
const NUMBERED = /\b\d{1,3} \d{2,3}\b/, SET_WORDS = /\b(decks?|collection|albums?)\b/gi;
const notSingle = (t: string) => NOT_SINGLE.test(NUMBERED.test(t) ? t.replace(SET_WORDS, " ") : t) || (t.match(/\b\d{1,3} \d{2,3}\b/g) || []).length >= 3;
// listing links carry the title, accents and emoji included ("pok\u00e9mon"): keep the link valid, read the title without them
const decode = (s: string) => { try { return decodeURIComponent(s); } catch { return s; } };
const encode = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, c => "%" + c.charCodeAt(0).toString(16).toUpperCase());
const titleOf = (s: string) => s.normalize("NFKD").replace(/\p{M}+/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
const links = (html: string) => [...html.matchAll(/href="\/p\/([^"\/?#]+?)-(\d{8,})\//g)].map(m => { const s = decode(m[1]); return [`https://www.carousell.sg/p/${encode(s)}-${m[2]}`, titleOf(s)] as const; });

const run = async (c: string, f: () => Promise<unknown>) => { try { return await f(); } catch (e) { return { error: `${c}: ${(e as Error).message || e}` }; } };

async function authed(req: Request) {
  const tok = req.headers.get("x-run-token"), sec = req.headers.get("x-hook-secret");
  if (tok) { const { data } = await admin.rpc("check_run_token", { t: tok }); if (data === true) return true; }
  if (sec) { const { data } = await admin.rpc("agent_hook_ok", { s: sec }); if (data === true) return true; }
  return false;
}
// a session for the "Carousell listings" system account, so cardread's own limits and checks apply to the scout like to any poster
async function session() {
  const { data: s } = await admin.from("import_settings").select("value").eq("key", "carousell_id").maybeSingle();
  const id = String(s?.value || "").replace(/"/g, ""); if (!id) throw new Error("The Carousell account isn't set up yet");
  const { data: u } = await admin.auth.admin.getUserById(id); const email = u?.user?.email; if (!email) throw new Error("Carousell account has no email");
  const { data: l, error } = await admin.auth.admin.generateLink({ type: "magiclink", email });
  if (error || !l?.properties?.hashed_token) throw new Error("Couldn't start the scout's session");
  const anon = createClient(URL_, Deno.env.get("SUPABASE_ANON_KEY")!, { auth: { persistSession: false } });
  const { data: v, error: e2 } = await anon.auth.verifyOtp({ token_hash: l.properties.hashed_token, type: "magiclink" });
  if (e2 || !v?.session) throw new Error("Couldn't start the scout's session");
  return { token: v.session.access_token, id };
}
async function search(queries: string[]) {
  const found = new Map<string, string>();   // url -> slug title
  for (const q of queries) {
    try {
      const r = await fetch(`https://www.carousell.sg/search/${encodeURIComponent(q)}?sort_by=3`, { headers: { "User-Agent": UA, "Accept-Language": "en-SG" }, signal: AbortSignal.timeout(25000) });
      if (!r.ok) continue;
      const html = await r.text();
      for (const [url, title] of links(html)) found.set(url, title);
    } catch { /* next query */ }
  }
  return found;
}
async function cardread(token: string, body: unknown) {
  const r = await fetch(`${URL_}/functions/v1/cardread`, { method: "POST", headers: { Authorization: `Bearer ${token}`, "content-type": "application/json", apikey: Deno.env.get("SUPABASE_ANON_KEY")! }, body: JSON.stringify(body), signal: AbortSignal.timeout(60000) });
  return { status: r.status, body: await r.json().catch(() => ({})) };
}
const clean = (s: unknown, n: number) => String(s ?? "").replace(/\s+/g, " ").trim().slice(0, n);

async function consider(token: string, url: string, sellerBlocked: Set<string>) {
  const rd = await cardread(token, { carousell: url });
  if (rd.status === 429) return { stop: true, verdict: "daily read limit reached" };
  if (rd.status !== 200) { const why = clean((rd.body as { error?: string }).error, 80);
    return { verdict: `couldn't read it (${why})`, retry: rd.status >= 500 || /didn't answer|timed? ?out/i.test(why) }; }
  const ai = rd.body as Record<string, any>, L = ai.listing || {};
  const conf = +(ai.confidence || 0), m = ai.match;
  if (ai.error) return { verdict: "reading failed", retry: true, readerDown: clean(ai.error, 160) };
  const seen = { card: clean(ai.card_name, 60), number: clean(ai.number, 16), set: clean(ai.set_code || ai.set_hint, 40), lang: clean(ai.lang, 5), price: +L.price || null, listed: +L.listed_price || null, seller: clean(L.seller, 40), in: +ai.tokens_in || 0, out: +ai.tokens_out || 0 };
  const no = (verdict: string) => ({ verdict, seen });
  if (ai.is_card === false) return no("not a single card");
  if (ai.graded) return no("graded");
  if (L.auction) return no("auction, not a fixed price");
  if (!m) return no("couldn't confirm the card in the database");
  if (conf < MIN_CONF) return no(`only ${Math.round(conf * 100)}% sure`);
  if (!(+L.price > 0) || +L.price > MAX_PRICE) return no("no usable price");
  if (!Array.isArray(L.photos) || !L.photos.length) return no("no photos");
  if (sellerBlocked.has(String(L.seller || "").toLowerCase())) return no("seller asked to be removed");
  const reg = clean(m.regulationMark, 1), cond = ["NM", "LP", "MP", "HP", "DMG"].includes(String(ai.condition)) ? ai.condition : "UNK";
  const row: Record<string, unknown> = {
    card_name: clean(m.name, 120), set_name: clean(m.set_name, 80), set_code: /^[A-Za-z0-9.-]{1,12}$/.test(String(m.set_code || "")) ? m.set_code : null, card_number: clean(m.number, 16),
    ext_card_id: clean(m.id, 40), lang: ["EN", "JP", "CN", "KR", "OTHER"].includes(String(ai.lang)) ? ai.lang : "EN", condition: cond, variant: clean(ai.variant || "Normal", 30) || "Normal",
    price: +L.price, qty: 1, supertype: ["Pokémon", "Trainer", "Energy"].includes(String(m.supertype)) ? m.supertype : null,
    regulation_mark: /^[A-Z]$/.test(reg) ? reg : null, playable: STANDARD.includes(reg), notes: clean(ai.summary, 200) || null, photos: L.photos,
    meet_lines: ai.meet_lines, meet_region: ai.meet_region, meet_spots: ai.meet_spots, hold_reason: L.price_hold || undefined };
  const pub = await cardread(token, { publish: { carousell: url, row } });
  if (pub.status !== 200) { const why = clean((pub.body as { error?: string }).error, 80); return { verdict: `couldn't list it (${why})`, retry: pub.status >= 500, seen }; }
  if (L.price_hold) return no(`held for price check #${(pub.body as { id: number }).id}`);
  return { listed: { id: (pub.body as { id: number }).id, name: row.card_name, price: row.price, seller: L.seller, conf }, verdict: `listed #${(pub.body as { id: number }).id}`, seen };
}
// a bulk lot -> Sourcing: read the listing page's own title, description and first photo, and hand them to lotintake
const meta = (html: string, k: string) => { const m = html.match(new RegExp(`<meta[^>]+(?:property|name)="${k}"[^>]+content="([^"]*)"`, "i")) || html.match(new RegExp(`<meta[^>]+content="([^"]*)"[^>]+(?:property|name)="${k}"`, "i")); return m ? m[1].replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">") : ""; };
async function toSourcing(req: Request, url: string) {
  const r = await fetch(url, { headers: { "User-Agent": UA, "Accept-Language": "en-SG" }, signal: AbortSignal.timeout(20000) });
  if (!r.ok) return { verdict: `lot page ${r.status}` };
  const html = await r.text(), title = clean(meta(html, "og:title"), 200), desc = clean(meta(html, "og:description") || meta(html, "description"), 1200);
  if (WANTED.test(title)) return { verdict: "lot: wanted post" };
  let image: string | undefined, media_type: string | undefined;
  const img = meta(html, "og:image");
  if (/^https:\/\//.test(img)) {
    try {
      const ir = await fetch(img, { signal: AbortSignal.timeout(15000) }), ct = (ir.headers.get("content-type") || "").split(";")[0];
      const buf = new Uint8Array(await ir.arrayBuffer());
      if (ir.ok && /^image\/(jpeg|png|webp|gif)$/.test(ct) && buf.length < 1_800_000) {
        let bin = ""; for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
        image = btoa(bin); media_type = ct;
      }
    } catch { /* text only */ }
  }
  const seller = clean((html.match(/"seller"\s*:\s*\{[^}]*?"username"\s*:\s*"([A-Za-z0-9_.-]{2,40})"/) || [])[1], 40);
  const hdr: Record<string, string> = { "Content-Type": "application/json" }, sec = req.headers.get("x-hook-secret"), tok = req.headers.get("x-run-token");
  if (sec) hdr["x-hook-secret"] = sec; if (tok) hdr["x-run-token"] = tok;
  const lr = await fetch(`${URL_}/functions/v1/lotintake`, { method: "POST", headers: hdr, signal: AbortSignal.timeout(90000),
    body: JSON.stringify({ post: { source: "carousell", url, caption: `${title}\n\n${desc}`.trim(), chat_title: "Carousell", username: seller || undefined, image, media_type } }) });
  const lb = await lr.json().catch(() => ({})) as Record<string, any>;
  if (lb.skipped === "daily cap") return { stop: true, verdict: "lot: Sourcing daily cap" };
  if (lb.paused) return { stop: true, verdict: "lot: Sourcing paused" };
  if (!lr.ok || lb.error) return { verdict: `lot: Sourcing error (${clean(lb.error, 60)})` };
  return { lot: lb.ok ? lb.lot : null, verdict: lb.ok ? `lot -> Sourcing #${lb.lot}` : lb.dup ? "lot: already a lead" : `lot: not a bulk lot (${clean(lb.skipped, 20)})` };
}
// a Carousell page that is still up can say Sold or Reserved. Only the page's own product data (JSON-LD) is read, so a
// "more from this seller" item can't trip it. Best guess at the markers (20 Dec 2026): no marker = still for sale, as before.
const ldJson = (html: string) => [...html.matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)].map(m => m[1]).filter(t => /"@type"\s*:\s*"Product"/.test(t)).join("\n");
const C_SOLD = /"availability"\s*:\s*"(?:https?:\/\/schema\.org\/)?(?:SoldOut|OutOfStock|Discontinued)"/i;
const C_RESERVED = /"availability"\s*:\s*"(?:https?:\/\/schema\.org\/)?(?:LimitedAvailability|Reserved)"/i;
// ?recheck=1,2: what the Carousell page says now for those listings, to correct old prices. Writes nothing.
async function recheck(ids: number[]) {
  const { data } = await admin.from("listings").select("id, source_url").eq("source", "carousell").in("id", ids);
  const out: unknown[] = [];
  for (const l of data || []) {
    try {
      const r = await fetch(l.source_url, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(15000) });
      const html = r.ok ? await r.text() : "", desc = meta(html, "og:description") || meta(html, "description");
      out.push({ id: l.id, status: r.status, title: clean(meta(html, "og:title"), 200), description: clean(desc, 1500) });
    } catch (e) { out.push({ id: l.id, error: String((e as Error).message || e) }); }
  }
  return out;
}
// listings we brought over that Carousell says are gone, sold or reserved
async function stillUp() {
  const { data } = await admin.from("listings").select("id, card_name, source_url, source_name, claim_state").eq("source", "carousell").eq("status", "active").not("source_url", "is", null)
    .order("source_checked_at", { ascending: true, nullsFirst: true }).limit(12);
  let gone = 0, sold = 0, reserved = 0;
  for (const l of data || []) {
    try {
      const r = await fetch(l.source_url, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(15000) }), now = new Date().toISOString();
      if (r.status === 404 || r.status === 410) { await admin.from("listings").update({ status: "sold", source_checked_at: now, sold_reason: "source_deleted", sold_note: "Carousell page removed", sold_at: now }).eq("id", l.id); gone++;
        await admin.from("agent_log").insert({ actor: "scout", kind: "listing", action: "scout_gone", listing_id: l.id, summary: `${l.card_name} (${l.source_name}) is gone from Carousell - marked sold` }); continue; }
      const html = r.ok ? ldJson(await r.text()) : "";
      if (html && C_SOLD.test(html)) { await admin.from("listings").update({ status: "sold", source_checked_at: now, claim_state: "sold", sold_reason: "marked_sold", sold_note: "Carousell shows it as sold", sold_at: now }).eq("id", l.id); sold++;
        await admin.from("agent_log").insert({ actor: "scout", kind: "listing", action: "scout_sold", listing_id: l.id, summary: `${l.card_name} (${l.source_name}) is marked sold on Carousell` }); continue; }
      const res = !!html && C_RESERVED.test(html); if (res) reserved++;
      await admin.from("listings").update({ source_checked_at: now, ...(r.ok ? { claim_state: res ? "reserved" : null } : {}) }).eq("id", l.id);
    } catch { /* try next time */ }
  }
  return { checked: (data || []).length, gone, sold, reserved };
}

Deno.serve(async (req) => {
  if (!(await authed(req))) return json({ error: "no" }, 401);
  const params = new URL(req.url).searchParams, dry = !!params.get("dry"), t0 = Date.now();
  const trial = Math.min(Math.max(parseInt(params.get("reads") || "0", 10) || 0, 0), 150), only = trial ? clean(params.get("q"), 60) : "";
  try {
    const ids = (params.get("recheck") || "").split(",").map(Number).filter(n => n > 0).slice(0, 30);
    if (ids.length) return json({ rows: await recheck(ids) });
    const { data: cap } = await admin.from("import_settings").select("value").eq("key", "carousell_daily_reads").maybeSingle();
    const perRun = trial || Math.max(Math.ceil((parseInt(String(cap?.value || "").replace(/"/g, ""), 10) || 0) / 8), PER_RUN);
    const found = await search(only ? [only] : [...QUERIES, ...LOT_QUERIES]);
    const urls = [...found.keys()];
    // look the URLs up in small chunks: one .in() with ~150 long URLs overflows the request-URL limit and silently returns nothing
    const knownUrls: string[] = [];
    for (let i = 0; i < urls.length; i += 20) {
      const part = urls.slice(i, i + 20);
      const [a, b] = await Promise.all([admin.from("scout_seen").select("url").in("url", part), admin.from("listings").select("source_url").eq("source", "carousell").in("source_url", part)]);
      if (a.error || b.error) throw new Error(`Couldn't check which listings are new: ${(a.error || b.error)!.message}`);
      for (const x of a.data || []) knownUrls.push(x.url); for (const x of b.data || []) knownUrls.push(x.source_url);
    }
    const { data: opt } = await admin.from("carousell_optout").select("username");
    const known = new Set(knownUrls), blocked = new Set((opt || []).map(x => x.username));
    const fresh = urls.filter(u => !known.has(u)), skipped: Record<string, number> = {}, queue: string[] = [], lotQ: string[] = [];
    for (const u of fresh) {
      const title = found.get(u) || "";
      if (BULK.test(title) && !WANTED.test(title) && !NOT_LOT.test(title)) lotQ.push(u);
      else if (notSingle(title)) { skipped["not a single card (title)"] = (skipped["not a single card (title)"] || 0) + 1; if (!dry) await admin.from("scout_seen").upsert({ url: u, verdict: "title: not a single card" }); }
      else queue.push(u);
    }
    // spend the few reads on the likeliest single cards first: a card number like "076 095" or a rarity word beats a vague title
    const score = (u: string) => { const t = found.get(u) || ""; return (/\b\d{1,3} \d{2,3}\b/.test(t) ? 2 : 0) + (/\b(ex|vmax|vstar|sar|sr|ar|ur|hr|rr|holo|promo|full art|illustration)\b/i.test(t) ? 1 : 0) - (/\b(cards|singles|collection|assorted|various)\b/i.test(t) && !/\b\d{1,3} \d{2,3}\b/.test(t) ? 1 : 0); };
    queue.sort((a, b) => score(b) - score(a));
    if (dry) return json({ found: urls.length, fresh: fresh.length, skippedByTitle: skipped, wouldRead: queue.slice(0, perRun), titles: queue.slice(0, 12).map(u => found.get(u)), bulkLots: lotQ.slice(0, 12).map(u => found.get(u)) });
    // bulk lots first (cheap page fetches, Sourcing's own cap); ones left over wait for a later run
    const lots: number[] = []; let lotsTried = 0;
    for (const u of lotQ.slice(0, trial ? 0 : LOTS_PER_RUN)) {
      lotsTried++;
      const res = await run("lot", () => toSourcing(req, u)) as { stop?: boolean; verdict?: string; lot?: number; error?: string };
      if (res.stop) { skipped[res.verdict || "lot stop"] = 1; break; }
      const v = res.verdict || res.error || "lot error";
      if (!/Sourcing error|^lot page (?!404|410)|^lot: /.test(v) || /^lot: (wanted|not a bulk|already)/.test(v)) await admin.from("scout_seen").upsert({ url: u, verdict: v.slice(0, 120) });
      if (res.lot) lots.push(res.lot); else skipped[v.replace(/#\d+/, "").replace(/\(.*\)/, "").trim()] = (skipped[v.replace(/#\d+/, "").replace(/\(.*\)/, "").trim()] || 0) + 1;
    }
    const { token } = await session(), listed: unknown[] = [], results: unknown[] = []; let read = 0, down = 0;
    for (const u of queue.slice(0, perRun)) {
      if (Date.now() - t0 > 110000) break;
      const res = await run("consider", () => consider(token, u, blocked)) as { stop?: boolean; retry?: boolean; readerDown?: string; seen?: Record<string, unknown>; verdict?: string; listed?: { id: number; name: string; price: number; seller: string; conf: number }; error?: string };
      const verdict = res.verdict || res.error || "error";
      // out of reads for today: leave it unmarked so a later run reads it, and stop
      if (res.stop) { skipped["daily read limit reached"] = 1; break; }
      read++;
      results.push({ u: u.replace("https://www.carousell.sg/p/", ""), v: verdict.slice(0, 120), ...(res.seen || {}) });
      // a failure on our side leaves it unmarked, to be read again
      if (!res.retry && !res.error) await admin.from("scout_seen").upsert({ url: u, verdict: verdict.slice(0, 120) });
      down = res.readerDown ? down + 1 : 0;
      if (down >= 3) {   // the reader itself is down (out of credit, bad key): say so and stop using up reads
        skipped["reading failed"] = (skipped["reading failed"] || 0) + 1;
        await admin.from("agent_log").insert({ actor: "scout", kind: "error", action: "error", summary: `Carousell photo reader failed: ${res.readerDown}` });
        break;
      }
      if (res.listed) {
        listed.push(res.listed);
        await admin.from("agent_log").insert({ actor: "scout", kind: "listing", action: "scout_list", listing_id: res.listed.id, confidence: res.listed.conf,
          summary: `Found "${res.listed.name}" S$${res.listed.price} on Carousell (@${res.listed.seller}) and listed it` });
      } else skipped[verdict.replace(/\d+%/, "N%").replace(/#\d+/, "")] = (skipped[verdict.replace(/\d+%/, "N%").replace(/#\d+/, "")] || 0) + 1;
    }
    const up = (trial ? {} : await run("stillUp", stillUp)) as { checked?: number; gone?: number; sold?: number; reserved?: number };
    const why = Object.entries(skipped).map(([k, v]) => `${v} ${k}`).join(", ");
    await admin.from("agent_log").insert({ actor: "scout", kind: "scout", action: "scout_run",
      summary: `${trial ? `Trial${only ? ` ("${only}")` : ""}: s` : "S"}earched Carousell: ${urls.length} results, ${fresh.length} new · read ${read}, listed ${listed.length}${lotsTried ? ` · ${lots.length} bulk lot${lots.length === 1 ? "" : "s"} to Sourcing` : ""}${why ? ` (skipped: ${why})` : ""}${up.checked ? ` · checked ${up.checked} listings still up${up.gone ? `, ${up.gone} gone` : ""}${up.sold ? `, ${up.sold} sold` : ""}${up.reserved ? `, ${up.reserved} reserved` : ""}` : ""}`,
      detail: { found: urls.length, fresh: fresh.length, queued: queue.length, trial, q: only, read, listed, lots, skipped, stillUp: up, results } });
    return json({ found: urls.length, fresh: fresh.length, queued: queue.length, read, listed: listed.length, skipped });
  } catch (e) {
    await admin.from("agent_log").insert({ actor: "scout", kind: "error", action: "error", summary: `Scout failed: ${String((e as Error).message || e).slice(0, 200)}` });
    return json({ error: String((e as Error).message || e) }, 500);
  }
});
