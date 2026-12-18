// Passes hand-offs between agents. Looks at agent_bus for new messages and wakes the agent they're addressed to
// (only if that agent is switched on and has a function). Also answers {flag:"<agent key>"} so GitHub Actions jobs can ask
// whether they're allowed to run. Cron runs this every 5 min, but only when a message is waiting.
// Auth: x-hook-secret or x-run-token.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { "Content-Type": "application/json" } });
async function authed(req: Request) {
  const tok = req.headers.get("x-run-token"), sec = req.headers.get("x-hook-secret");
  if (tok) { const { data } = await admin.rpc("check_run_token", { t: tok }); if (data === true) return true; }
  if (sec) { const { data } = await admin.rpc("agent_hook_ok", { s: sec }); if (data === true) return true; }
  return false;
}

Deno.serve(async (req) => {
  if (!(await authed(req))) return json({ error: "no" }, 401);
  const b = await req.json().catch(() => ({}));
  if (b.flag) {
    const { data } = await admin.from("agents").select("enabled").eq("key", String(b.flag)).maybeSingle();
    return json({ enabled: data ? data.enabled !== false : true });
  }
  const { data: waiting } = await admin.from("agent_bus").select("to_agent").eq("status", "new").limit(200);
  const targets = [...new Set((waiting || []).map(x => x.to_agent))];
  const ran: string[] = [], held: string[] = [];
  const hdr: Record<string, string> = { "Content-Type": "application/json" };
  const sec = req.headers.get("x-hook-secret"), tok = req.headers.get("x-run-token");
  if (sec) hdr["x-hook-secret"] = sec; if (tok) hdr["x-run-token"] = tok;
  for (const t of targets) {
    const { data: a } = await admin.from("agents").select("key,fn,enabled,planned").eq("key", t).maybeSingle();
    if (!a || !a.fn || !a.enabled || a.planned) { held.push(t); continue; }
    await admin.from("agents").update({ status: "working", current_task: "Handling hand-offs" }).eq("key", t);
    try {
      const r = await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/${a.fn}`, { method: "POST", headers: hdr, body: "{}", signal: AbortSignal.timeout(60000) });
      if (!r.ok) throw new Error(`${a.fn} answered ${r.status}`);
      ran.push(t);
    } catch (e) {
      await admin.from("agents").update({ status: "error", current_task: null, last_error: String((e as Error).message).slice(0, 200) }).eq("key", t);
    }
  }
  return json({ ok: true, ran, held });
});
