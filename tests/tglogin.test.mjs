// Run:  node tests/tglogin.test.mjs   (Node 22.18+ reads the .ts file directly)
// The Mini App and Login Widget sign-in checks, against a made-up database. No network.
import { registerHooks } from "node:module";
import { createHmac, createHash } from "node:crypto";
const js = src => ({ url: "data:text/javascript," + encodeURIComponent(src), shortCircuit: true });
registerHooks({ resolve(spec, ctx, next) { return spec.startsWith("jsr:") ? js("") : spec.startsWith("npm:@supabase") ? js("export const createClient = () => globalThis.__db;") : next(spec, ctx); } });
let created = 0, handler;
globalThis.__db = {
  from: () => ({ select: () => ({ eq: (_k, id) => ({ maybeSingle: async () => ({ data: id === 1 ? { user_id: "u1" } : null }) }) }), update: () => ({ eq: async () => ({}) }), upsert: async () => ({ error: null }) }),
  auth: { admin: { getUserById: async () => ({ data: { user: { email: "a@b.c" } } }), createUser: async () => { created++; return { data: { user: { id: "new" } } }; }, generateLink: async () => ({ data: { properties: { hashed_token: "tok" } } }) } } };
globalThis.Deno = { env: { get: k => ({ SUPABASE_URL: "x", SUPABASE_SERVICE_ROLE_KEY: "x", TG_PUBLIC_BOT_TOKEN: "111:PUB" })[k] }, serve: h => { handler = h; } };
await import("../supabase/functions/tglogin/index.ts");
const now = Math.floor(Date.now() / 1000);
const initData = (user, { token = "111:PUB", at = now } = {}) => {
  const f = { query_id: "q", user: JSON.stringify(user), auth_date: String(at), signature: "abc-_" };
  const dcs = Object.keys(f).sort().map(k => `${k}=${f[k]}`).join("\n");
  return new URLSearchParams({ ...f, hash: createHmac("sha256", createHmac("sha256", "WebAppData").update(token).digest()).update(dcs).digest("hex") }).toString(); };
const post = async b => { const r = await handler(new Request("http://x/", { method: "POST", body: JSON.stringify(b) })); return [r.status, await r.json()]; };
let pass = 0, fail = 0;
const ok = (label, c, got) => { c ? pass++ : fail++; if (!c) console.log(`FAIL ${label}`, JSON.stringify(got)); };
let r;
r = await post({ initData: initData({ id: 1, first_name: "Aé & =" }), auto: true }); ok("linked account signs in", r[0] === 200 && r[1].token_hash === "tok", r);
r = await post({ initData: initData({ id: 2 }), auto: true }); ok("opening the app never creates an account", r[0] === 200 && r[1].linked === false && !r[1].token_hash && created === 0, r);
r = await post({ initData: initData({ id: 2 }) }); ok("tapping Continue does", r[1].token_hash === "tok" && created === 1, r);
r = await post({ initData: initData({ id: 2 }).replace("%22id%22%3A2", "%22id%22%3A1") }); ok("changed user is refused", r[0] === 401, r);
r = await post({ initData: initData({ id: 1 }, { token: "222:OTHER" }) }); ok("another bot's data is refused", r[0] === 401, r);
r = await post({ initData: initData({ id: 1 }, { at: now - 3700 }) }); ok("old data is refused", r[0] === 401, r);
r = await post({ initData: initData({ id: 1 }, { at: now + 3600 }) }); ok("data from the future is refused", r[0] === 401, r);
for (const bad of ["", "hash=", "user=1&hash=zz", "%"]) { r = await post({ initData: bad }); ok(`junk "${bad}" is refused`, r[0] === 401, r); }
const w = { id: 1, first_name: "A", auth_date: now }, sig = createHmac("sha256", createHash("sha256").update("111:PUB").digest()).update(Object.keys(w).sort().map(k => `${k}=${w[k]}`).join("\n")).digest("hex");
r = await post({ ...w, hash: sig }); ok("the Login Widget still works", r[1].token_hash === "tok", r);
r = await post({ ...w, id: 2, hash: sig }); ok("a changed widget reply is refused", r[0] === 401, r);
console.log(`${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
