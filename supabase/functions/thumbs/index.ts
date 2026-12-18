// Small copies of listing photos for the card grid. Each photo in the "photos" bucket gets a 480 px wide JPEG
// at thumbs/<same path>; the original is never touched. A copy whose original is gone is removed.
// Called every few minutes by pg_cron (thumbs.sql) with the run token; does a few photos per call to stay inside the CPU limit.
// Auth: x-run-token only. Body: {} (pick the next photos itself) or {names:[...]} (these originals).
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import { Image } from "https://deno.land/x/imagescript@1.3.0/mod.ts";

const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
const W = 480, Q = 60, N = 2;

// EXIF orientation of a JPEG (1 = as stored), so a phone photo taken sideways stays upright
function orientation(b: Uint8Array): number {
  if (b[0] !== 0xff || b[1] !== 0xd8) return 1;
  let i = 2;
  while (i + 4 < b.length) {
    if (b[i] !== 0xff) return 1;
    const m = b[i + 1], len = (b[i + 2] << 8) | b[i + 3];
    if (m === 0xe1 && b[i + 4] === 0x45 && b[i + 5] === 0x78) {   // "Exif"
      const t = i + 10, le = b[t] === 0x49, u16 = (o: number) => le ? b[o] | (b[o + 1] << 8) : (b[o] << 8) | b[o + 1];
      const u32 = (o: number) => le ? (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16)) + b[o + 3] * 2 ** 24 : b[o] * 2 ** 24 + ((b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]);
      const ifd = t + u32(t + 4), n = u16(ifd);
      for (let k = 0; k < n; k++) { const e = ifd + 2 + k * 12; if (u16(e) === 0x0112) return u16(e + 8); }
      return 1;
    }
    if (m === 0xda) return 1;
    i += 2 + len;
  }
  return 1;
}

Deno.serve(async (req) => {
  const tok = req.headers.get("x-run-token");
  if (!tok || (await admin.rpc("check_run_token", { t: tok })).data !== true) return json({ error: "not allowed" }, 401);
  const body = await req.json().catch(() => ({}));
  const todo: { name: string; kind: string }[] = Array.isArray(body?.names)
    ? body.names.slice(0, N).map((name: string) => ({ name: String(name), kind: "make" }))
    : ((await admin.rpc("thumb_todo", { n: N })).data || []);
  const b = admin.storage.from("photos"), out: unknown[] = [];
  for (const t of todo) {
    if (t.kind === "drop") { if (t.name.startsWith("thumbs/")) { await b.remove([t.name]); out.push({ dropped: t.name }); } continue; }
    if (t.name.startsWith("thumbs/") || !/\.(jpe?g|png)$/i.test(t.name)) continue;
    try {
      const { data, error } = await b.download(t.name); if (error) throw error;
      const bytes = new Uint8Array(await data.arrayBuffer());
      let img = await Image.decode(bytes) as Image;
      const o = orientation(bytes);
      if (o === 3) img = img.rotate(180); else if (o === 6) img = img.rotate(270); else if (o === 8) img = img.rotate(90);
      if (img.width > W) img = img.resize(W, Image.RESIZE_AUTO);
      const jpg = await img.encodeJPEG(Q);
      const { error: e2 } = await b.upload("thumbs/" + t.name, jpg, { contentType: "image/jpeg", upsert: true, cacheControl: "31536000" });
      if (e2) throw e2;
      out.push({ made: t.name, kb: Math.round(jpg.length / 1024), from_kb: Math.round(bytes.length / 1024) });
    } catch (e) {
      await admin.rpc("thumb_failed", { nm: t.name, e: String((e as Error)?.message || e).slice(0, 300) });
      out.push({ failed: t.name });
    }
  }
  return json({ done: out });
});
