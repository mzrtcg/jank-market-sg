// Shared by the two Telegram bots. No imports, so the tests can run it in Node.

// The / menus. One copy: tgpublic (?menus=1) and tgprofile both set them, and used to carry different lists.
export const SELLER_COMMANDS = [
  { command: "menu", description: "Buttons for everything" },
  { command: "alerts", description: "Your alerts (pinged the moment a match is listed)" },
  { command: "alert", description: "Add one: /alert charizard ex under 50" },
  { command: "price", description: "Quick price check: /price umbreon vmax" },
  { command: "mute", description: "Pause or resume Telegram pings" },
  { command: "mylistings", description: "Your listings, mark one sold" },
  { command: "sold", description: "Mark one sold: /sold 123" },
  { command: "offers", description: "Offers you've got and made: accept, counter, decline" },
  { command: "link", description: "Link Telegram to your site account" },
  { command: "manage", description: "Your listings copied from the groups" },
  { command: "pause", description: "Stop copying new group posts of yours" },
  { command: "resume", description: "Start copying them again" },
  { command: "remove", description: "Take group-copied listings down for good" },
  { command: "help", description: "What I can do" }];
export const OWNER_COMMANDS = [
  { command: "note", description: "What needs you now" },
  { command: "log", description: "Agent detail (/log 12, bulk, needs)" },
  { command: "stats", description: "Today so far" },
  { command: "yesterday", description: "Yesterday" },
  { command: "week", description: "Last 7 days" },
  { command: "month", description: "Last 30 days" },
  { command: "lot", description: "Log a bulk lot you found" },
  { command: "raikou", description: "Look up a Raikou card" },
  { command: "donations", description: "Crypto donations received" }];

// Finish the work after Telegram has its "ok". Telegram sends an update again when the answer is slow or an error,
// which ran slow commands (/lot, /stats) twice. Without the Supabase runtime (tests) it simply waits.
export async function later(work: Promise<unknown>): Promise<void> {
  // deno-lint-ignore no-explicit-any
  const rt = (globalThis as any).EdgeRuntime;
  if (rt?.waitUntil) rt.waitUntil(work); else await work;
}
