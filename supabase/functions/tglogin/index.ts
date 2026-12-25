// "Log in with Telegram": the site's Telegram Login Widget hands the browser a signed payload; we check Telegram's signature with the bot token,
// then give the browser a one-time token to open a normal session (Supabase magic-link token, redeemed client-side with verifyOtp).
// A Mini App sends {initData, auto?} instead: same result, checked with its own signature; auto signs in linked accounts only.
// Nothing is stored beyond the Telegram numeric id + public @username (tg_identities). Public function (the signature is the auth).
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const BOT = Deno.env.get("TG_PUBLIC_BOT_TOKEN") || Deno.env.get("TG_BOT_TOKEN") || "";
const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "content-type, apikey, authorization", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });
const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, "0")).join("");

async function valid(d: Record<string, unknown>) {
  const hash = String(d.hash || ""); if (!hash || !BOT) return false;
  const str = Object.keys(d).filter(k => k !== "hash").sort().map(k => `${k}=${d[k]}`).join("\n");
  const key = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(BOT));
  const k = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = hex(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(str)));
  if (sig !== hash) return false;
  return Math.abs(Date.now() / 1000 - Number(d.auth_date)) < 600;   // login data older than 10 minutes is refused
}

// Opened as a Mini App inside Telegram: Telegram signs the launch data with the bot token (a different key from the widget's).
async function fromMiniApp(initData: string): Promise<Record<string, unknown> | null> {
  const p = new URLSearchParams(initData), hash = p.get("hash"); if (!hash || !BOT) return null;
  p.delete("hash");
  const enc = new TextEncoder(), hmac = async (key: BufferSource, msg: string) => crypto.subtle.sign("HMAC", await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]), enc.encode(msg));
  const sig = hex(await hmac(await hmac(enc.encode("WebAppData"), BOT), [...p].map(([k, v]) => `${k}=${v}`).sort().join("\n")));
  if (sig !== hash) return null;
  const age = Date.now() / 1000 - Number(p.get("auth_date"));
  if (!(age > -60 && age < 3600)) return null;   // an hour: people browse before they log in
  try { const u = JSON.parse(p.get("user") || ""); return u?.id ? u : null; } catch { return null; }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: cors });
  try {
    const b = await req.json(), app = typeof b?.initData === "string";
    const d = app ? await fromMiniApp(b.initData) : b;
    if (!d || (!app && !(await valid(d)))) return json({ error: app ? "Telegram login couldn't be verified. Close this and open it from the bot again." : "Telegram login couldn't be verified. Try again." }, 401);
    const tgId = Number(d.id), uname = d.username ? String(d.username).slice(0, 32) : null;
    let { data: ident } = await admin.from("tg_identities").select("user_id").eq("tg_id", tgId).maybeSingle();
    let email: string | undefined;
    if (ident) {
      email = (await admin.auth.admin.getUserById(ident.user_id)).data.user?.email;
      await admin.from("tg_identities").update({ username: uname }).eq("user_id", ident.user_id);
    } else if (app && b.auto) {
      return json({ linked: false });   // opening the Mini App never creates an account by itself
    } else {
      email = `tg${tgId}@telegram.janksmarket.sg`;
      let uid = (await admin.auth.admin.createUser({ email, email_confirm: true })).data?.user?.id;
      if (!uid) { const { data: l } = await admin.auth.admin.listUsers({ perPage: 1000 }); uid = l?.users?.find(u => u.email === email)?.id; }
      if (!uid) return json({ error: "Couldn't create your account" }, 500);
      const { error } = await admin.from("tg_identities").upsert({ user_id: uid, tg_id: tgId, username: uname });
      if (error) return json({ error: error.message }, 500);
    }
    if (!email) return json({ error: "Account has no email to sign in with" }, 500);
    const { data, error } = await admin.auth.admin.generateLink({ type: "magiclink", email });
    if (error || !data?.properties?.hashed_token) return json({ error: error?.message || "Couldn't start your session" }, 500);
    return json({ token_hash: data.properties.hashed_token });
  } catch (e) { return json({ error: String((e as Error).message || e) }, 500); }
});
