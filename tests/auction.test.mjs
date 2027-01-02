// Run:  node tests/auction.test.mjs
import { parseAuction, endsAt, snipeMins, bidOf, finalBid } from "../supabase/functions/_shared/auction.ts";
import { isAuction } from "../supabase/functions/_shared/text.ts";
let pass = 0, fail = 0;
const eq = (label, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); ok ? pass++ : fail++; if (!ok) console.log(`FAIL ${label}: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`); };

const umbreon = "15. Umbreon Promo - PSA 9\n\nSB: $1.00\nCurrent Bid: $115.00\nBidding ends: Sunday, 03 Jan @ 22:01\nRules: 5-min Anti-Snipe 🚫🎯";
const posted = "2027-01-01T03:00:00+00:00";
eq("is auction", isAuction(umbreon), true);
eq("umbreon", parseAuction(umbreon, posted), { title: "Umbreon Promo", grade: "PSA 9", startBid: 1, currentBid: 115, endsAt: "2027-01-03T14:01:00.000Z", snipe: 5 });
const absol = "Mega Absol SAR\n\nSB FREE\nNo RP\nMin increments of $0.50\n\nEnding 25th Dec 9pm (+3mins antisnipe)";
eq("absol", parseAuction(absol, "2026-12-25T09:10:00Z"), { title: "Mega Absol SAR", grade: "", startBid: 0, currentBid: null, endsAt: "2026-12-25T13:00:00.000Z", snipe: 3 });
eq("year given", endsAt("⏰ Auction Ends: 25 Dec 2026, 8:30PM", posted), "2026-12-25T12:30:00.000Z");
eq("over new year", endsAt("Ends 2 Jan 9pm", "2026-12-30T00:00:00Z"), "2027-01-02T13:00:00.000Z");
eq("no time", endsAt("Ends 2 Jan", posted), null);
eq("no end line", endsAt("Posted 2 Jan 9pm", posted), null);
eq("snipe", [snipeMins("anti snipe: 2 min"), snipeMins("no sniping")], [2, 0]);
eq("bids", ["18.5", "$20", "bid 25", "5 min pm", "Yours", "1,200"].map(bidOf), [18.5, 20, 25, null, null, 1200]);

const a = parseAuction(absol, "2026-12-25T09:10:00Z");
const at = t => `2026-12-25T${t}+00:00`, c = (who, text, t, seller) => ({ who, text, at: at(t), seller });
const talk = [c("y", "5", "10:00:00"), c("m", "6", "10:05:00"), c("y", "18", "12:58:00"), c("m", "18.5", "13:00:30"), c("z", "19", "13:10:00"), c("shop", "Yours ❤️", "13:20:00", true)];
eq("snipe extends, late bid ignored", finalBid(a, talk, Date.parse(at("14:00:00"))), { state: "ended", price: 18.5, bids: 4, confirmed: true, end: "2026-12-25T13:03:30.000Z" });
eq("still running", finalBid(a, talk.slice(0, 3), Date.parse(at("12:59:00"))).state, "open");
eq("nobody bid", finalBid(a, [c("x", "nice card", "10:00:00")], Date.parse(at("14:00:00"))).state, "no_bids");
eq("comments missing", finalBid(a, [], Date.parse(at("14:00:00"))).state, "unclear");
const g = "💌 N #153/103\n\n💰 sb: $free\n🟢 rp: none\n🔴 bo: none\n\n🏁 auction ends: 31 december, 2359h sgt";
eq("one-letter name, free start", (p => [p.title, p.startBid, p.endsAt])(parseAuction(g, "2026-12-30T00:00:00Z")), ["N #153/103", 0, "2026-12-31T15:59:00.000Z"]);
eq("round-up post", parseAuction("current bids !!!\n\ngengar vmax : $6\nquaxwell : $0.50\n\nauction ends: 31 december, 2359h sgt", posted).title, "");
eq("sb comment", finalBid({ ...a, startBid: 1 }, [c("x", "sb", "10:00:00")], Date.parse(at("14:00:00"))).price, 1);
eq("empty thread", finalBid(a, [], Date.parse(at("14:00:00")), true).state, "no_bids");
const u = parseAuction(umbreon, posted);
eq("post's current bid", finalBid(u, [], Date.parse("2027-01-04")).price, 115);
eq("silly comment ignored", finalBid(u, [{ who: "t", text: "99999", at: "2027-01-03T10:00:00Z" }], Date.parse("2027-01-04")).price, 115);
eq("untouched start bid", finalBid({ ...u, currentBid: 1 }, [{ who: "t", text: "hi", at: "2027-01-03T10:00:00Z" }], Date.parse("2027-01-04")).state, "no_bids");
console.log(`${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
