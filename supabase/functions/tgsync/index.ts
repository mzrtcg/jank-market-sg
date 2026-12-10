// Pulls the latest posts from public Telegram channels listed in public.import_sources (kind = 'telegram')
// via Telegram's public web preview (https://t.me/s/<channel> - no account or API keys needed for public channels).
// Posts with a photo and a price ("$6", "S$6") go into public.import_inbox for an admin to tag and publish.
// Photos are copied into our storage (photos/imports/...) because Telegram's image links expire.
// Only admins can run it (checked with the caller's own login).
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const URL_ = Deno.env.get("SUPABASE_URL")!;
const admin = createClient(URL_, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info", "Access-Control-Allow-Methods": "POST, GET, OPTIONS" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...CORS, "Content-Type": "application/json" } });
const unesc = (s: string) => s.replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, "").replace(/&#036;/g, "$").replace(/&#33;/g, "!").replace(/&amp;/g, "&").replace(/&quot;/g, '"')
  .replace(/&#0?39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&nbsp;/g, " ").replace(/[ \t]+/g, " ").trim();

function parse(html: string, handle: string) {
  const out: { id: string; url: string; text: string; images: string[]; date: string }[] = [];
  for (const seg of html.split("tgme_widget_message_wrap js-widget_message_wrap").slice(1)) {
    const post = seg.match(/data-post="([^"]+\/(\d+))"/); if (!post) continue;
    const t = seg.match(/class="tgme_widget_message_text[^"]*"[^>]*>([\s\S]*?)<\/div>/);
    const images = [...seg.matchAll(/tgme_widget_message_photo_wrap[^>]*background-image:url\('([^']+)'\)/g)].map(m => m[1]);
    const d = seg.match(/datetime="([^"]+)"/);
    out.push({ id: post[2], url: `https://t.me/${handle}/${post[2]}`, text: t ? unesc(t[1]) : "", images, date: d ? d[1] : "" });
  }
  return out;
}
const priceOf = (t: string) => { const m = t.match(/(?:S\$|\$)\s*(\d+(?:\.\d{1,2})?)/i); return m ? +m[1] : null; };
const qtyOf = (t: string) => { const m = t.match(/(\d+)\s*(?:pcs|pieces|copies|x\b|available|left)/i); return m ? Math.min(+m[1], 99) : null; };

Deno.serve(async req => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  // admins only
  const auth = req.headers.get("Authorization") || "";
  const userClient = createClient(URL_, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: auth } }, auth: { persistSession: false } });
  const { data: isAdmin } = await userClient.rpc("is_admin");
  if (isAdmin !== true) return json({ error: "admins only" }, 403);

  const { data: sources } = await admin.from("import_sources").select("handle, label").eq("kind", "telegram").eq("active", true);
  const report: Record<string, { seen: number; added: number; skipped: number }> = {};
  for (const s of sources ?? []) {
    const r = await fetch(`https://t.me/s/${encodeURIComponent(s.handle)}`, { headers: { "User-Agent": "Mozilla/5.0 (JankMarketSG importer)" } });
    if (!r.ok) { report[s.handle] = { seen: 0, added: 0, skipped: 0 }; continue; }
    const posts = parse(await r.text(), s.handle), rep = report[s.handle] = { seen: posts.length, added: 0, skipped: 0 };
    const urls = posts.map(p => p.url);
    const { data: have } = await admin.from("import_inbox").select("source_url").in("source_url", urls);
    const known = new Set((have ?? []).map(x => x.source_url));
    for (const p of posts) {
      const price = priceOf(p.text);
      if (known.has(p.url) || !p.images.length || price === null) { rep.skipped++; continue; }   // only priced posts with a photo
      const stored: string[] = [];
      for (const [i, src] of p.images.slice(0, 4).entries()) {
        try {
          const img = await fetch(src); if (!img.ok) continue;
          const path = `imports/telegram/${s.handle}/${p.id}-${i}.jpg`;
          const { error } = await admin.storage.from("photos").upload(path, await img.arrayBuffer(), { contentType: img.headers.get("content-type") || "image/jpeg", upsert: true });
          if (!error) stored.push(admin.storage.from("photos").getPublicUrl(path).data.publicUrl);
        } catch { /* keep going */ }
      }
      const { error } = await admin.from("import_inbox").insert({ source: "telegram", source_name: `@${s.handle}`, source_url: p.url, posted_at: p.date || null,
        text: p.text.slice(0, 1000), price, qty: qtyOf(p.text), images: stored });
      if (!error) rep.added++;
    }
  }
  return json({ ok: true, report });
});
