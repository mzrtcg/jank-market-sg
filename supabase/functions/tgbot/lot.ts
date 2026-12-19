// /lot <link> <text> (admin chat only): the owner hands Sourcing a bulk-lot post they found themselves, e.g. on Facebook
// Marketplace, which can't be read automatically. Send the link and the post's text, optionally as the caption of a screenshot.
// It goes to lotintake as a lead (source 'facebook' for Facebook links, else 'manual'), then Valuation and Finance like any lead.
// It only reads what the owner sends: it never opens the link, and never contacts anyone.
type Deps = { send: (chat: string, text: string) => Promise<unknown>; bot: string; url: string; key: string };

const USAGE = "Send a bulk lot you found (e.g. on Facebook Marketplace) to Sourcing:\n\n/lot <link> <the post's text: price, how many cards, what's in it>\n\nExample:\n/lot https://www.facebook.com/marketplace/item/123456789/ 2000 JP jank cards, mostly SV era, $80\n\nYou can also send a screenshot with the /lot line as its caption. I only read what you send; I don't open the link or message the seller.";

async function photoB64(bot: string, msg: any): Promise<string | undefined> {
  const ph = Array.isArray(msg?.photo) ? msg.photo : [];
  // the largest size under ~1.5 MB
  const pick = [...ph].reverse().find((p: any) => !p.file_size || p.file_size < 1_500_000);
  if (!pick?.file_id) return undefined;
  const g = await fetch(`https://api.telegram.org/bot${bot}/getFile?file_id=${encodeURIComponent(pick.file_id)}`, { signal: AbortSignal.timeout(10000) }).then(r => r.json()).catch(() => null);
  const path = g?.result?.file_path; if (!path) return undefined;
  const r = await fetch(`https://api.telegram.org/file/bot${bot}/${path}`, { signal: AbortSignal.timeout(20000) });
  if (!r.ok) return undefined;
  const buf = new Uint8Array(await r.arrayBuffer()); if (buf.length > 1_800_000) return undefined;
  let bin = ""; for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  return btoa(bin);
}

export async function lotCmd(chat: string, msg: any, full: string, deps: Deps) {
  const arg = full.replace(/^\/lot(@\S+)?/i, "").trim();
  const hasPhoto = Array.isArray(msg?.photo) && msg.photo.length > 0;
  if (!arg && !hasPhoto) { await deps.send(chat, USAGE); return; }
  const m = arg.match(/https?:\/\/[^\s<>"]+/i);
  const url = m ? m[0].replace(/^http:/i, "https:").replace(/[),.]+$/, "").slice(0, 400) : null;
  let host = ""; try { host = url ? new URL(url).hostname.toLowerCase() : ""; } catch { /* no link */ }
  const source = /(^|\.)(facebook\.com|fb\.com|fb\.me)$/.test(host) ? "facebook" : "manual";
  const caption = (url ? arg.replace(m![0], " ") : arg).replace(/\s+/g, " ").trim().slice(0, 1500);
  if (!caption && !hasPhoto) { await deps.send(chat, "I need the post's text (price, card count, what's in it) or a screenshot, since I can't open the link myself.\n\n" + USAGE); return; }
  const image = hasPhoto ? await photoB64(deps.bot, msg).catch(() => undefined) : undefined;
  const r = await fetch(`${deps.url}/functions/v1/lotintake`, { method: "POST", headers: { "Content-Type": "application/json", "x-service-key": deps.key }, signal: AbortSignal.timeout(90000),
    body: JSON.stringify({ post: { source, url: url || undefined, caption, chat_id: +chat, msg_id: +msg.message_id, chat_title: source === "facebook" ? "Facebook Marketplace (via /lot)" : "Sent with /lot", image } }) });
  const b = await r.json().catch(() => ({})) as Record<string, any>;
  const where = source === "facebook" ? "Facebook" : "your link";
  if (b.paused) { await deps.send(chat, "Sourcing is switched off in the control room, so I didn't log it. Switch it back on and send it again."); return; }
  if (b.dup) { await deps.send(chat, `That one's already a lead${b.lot ? ` (#${b.lot}, ${b.status})` : ""}.`); return; }
  if (b.skipped) { await deps.send(chat, `Not logged as a bulk lot: it reads as ${String(b.skipped).replace("_", " ")}. If it is a bulk lot, add the card count and price and send it again.`); return; }
  if (!r.ok || !b.ok) { await deps.send(chat, `Couldn't log it just now (${String(b.error || r.status).slice(0, 80)}). Try again in a minute.`); return; }
  const x = b.row || {}, n = x.est_low ? `~${x.est_low}${x.est_high && x.est_high !== x.est_low ? `–${x.est_high}` : ""} cards` : "count unclear";
  await deps.send(chat, `📦 Lead #${b.lot} logged from ${where}${image ? " with your screenshot" : ""}.\n${x.contents || ""}\n${x.price ? `S$${x.price}` : "No price read"} · ${n}${x.lang && x.lang !== "unknown" ? ` · ${x.lang}` : ""}\n\nValuation and Finance pick it up within 5 minutes. If it needs your yes, it shows in /note and the control room.`);
}
