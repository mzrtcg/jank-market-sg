# Janks Market SG

An open-source marketplace for Pokémon TCG cards in Singapore.

- **Anyone can list cards**: one at a time, or paste a whole binder or bulk list (prices can be set automatically as a % of TCGplayer market).
- **Deck import**: paste a decklist from Pokémon TCG Live or Limitless. It finds which local sellers have the cards, plans the cheapest buy or the fewest sellers, and writes one ready-to-send message per seller. For cards nobody has listed, it writes a want-to-buy (WTB) post you can copy into local groups.
- **No payments through the site.** Buyers message sellers on Telegram, WhatsApp or Carousell. That keeps it free to run, with no business registration or payment licensing needed to start.

The whole app is one file, `index.html`. The database is [Supabase](https://supabase.com) (free tier).

---

## Try it now (demo mode)

Open `index.html` in your browser. With no database connected it runs in **demo mode**: sample listings, a pretend login, and data stored only in your browser. Everything works, including the deck import (click "use an example").

## Go live (about 20 minutes, free)

### 1. Create the database
1. Sign up at [supabase.com](https://supabase.com) and click **New project**. Choose the **Southeast Asia (Singapore)** region and save the database password somewhere safe.
2. When it's ready, open **SQL Editor → New query**, paste everything in `supabase/schema.sql`, and click **Run**. You should see "Success. No rows returned".
3. Go to **Project Settings → API** (in newer dashboards: **Project Settings → API Keys**) and copy:
   - the **Project URL** (looks like `https://abcdxyz.supabase.co`)
   - the **anon public** key (newer dashboards call it the **publishable** key)

   Never use the `service_role` / secret key in the website.

### 2. Turn on email login codes
1. **Authentication → Sign In / Providers → Email**: make sure Email is enabled.
2. **Authentication → Emails → Templates → Magic Link**: add the code to the email so people can type it in, for example:
   ```
   <h2>Your login code</h2>
   <p>Your code is <b>{{ .Token }}</b></p>
   <p>Or tap: <a href="{{ .ConfirmationURL }}">Log in</a></p>
   ```
3. Supabase's built-in email sender is limited to a few emails per hour, which is fine for testing. Before you share the site widely, set up a free email service such as Resend or Brevo under **Authentication → Emails → SMTP Settings**. Otherwise logins will fail once that limit is hit.

### 3. Connect the site
Open `index.html` in any text editor and fill in the settings block near the top:
```js
SUPABASE_URL: "https://abcdxyz.supabase.co",
SUPABASE_ANON_KEY: "eyJ...your anon key...",
REPO_URL: "https://github.com/you/jank-market",
```
The anon key is meant to be public. The database's row-level security rules (in `schema.sql`) are what protect the data.

### 4. Put it online (pick one)
- **Netlify Drop**: go to [app.netlify.com/drop](https://app.netlify.com/drop) and drag the project folder in. You get a link straight away.
- **GitHub Pages**: push this folder to a public GitHub repo, then **Settings → Pages → Deploy from branch → main / root**.

### 5. Tell Supabase your site's address
**Authentication → URL Configuration**: set **Site URL** to your live link (e.g. `https://jank-market.netlify.app`) and add the same link under **Redirect URLs**. Login links in emails won't work until you do this; typed-in codes will.

---

## Bulk import (how sellers list a whole binder)

**Sell → Bulk import** accepts almost anything, so sellers don't have to reformat their lists:

| What they have | Example |
|---|---|
| Exports from collection apps | TCGplayer app, Collectr, Eyevo, PriceCharting, ManaBox-style CSVs |
| Spreadsheets | Excel `.xlsx`, CSV, or cells copied from Google Sheets / Excel and pasted in |
| Carousell-style text | `Iono PAL 185 x3 $1 each` · `2x Boss's Orders (PAL 172) S$0.80` · `Charizard ex 199/165 NM $85` · `Mew ex sv2a 151 JP 4sgd` |
| Decklists | Pokémon TCG Live / Limitless exports |
| Lists grouped by set | `Paldea Evolved:` then `3 Iono 185` |

What happens:
1. **Read.** The file type is detected (comma/tab/semicolon tables, JSON, Excel, or free text). Column names from the common apps are recognised, and unlabelled columns are guessed from their values. Conditions (*Near Mint*, *Lightly Played*, Cardmarket's *EX/GD/PL*…), languages (*English*, *JPN*, *日本語*…), printings (*Reverse Holofoil*, *1st Edition*, *Master Ball*…) and prices (*S$1.50*, *$2*, *1,50*, *¥3000*) are normalised. Notes like "WTS… meetup Tampines" are skipped.
2. **Check columns.** For spreadsheets the seller sees which column was read as what, and can change it.
3. **Check cards.** English cards are matched to the card database by set code, set name, card ID, or "number/total" (e.g. 199/165 finds *151*). Each set is downloaded once, so a 1,000-card binder takes seconds. If the name and number disagree, the name wins and the row is flagged. Name-only rows ("Ralts x4") are priced from the cheapest printing.
4. **Review.** Every row is marked *ready*, *worth a look* or *needs fixing* (e.g. no price, or a price in yen), and every cell is editable. Rows that need fixing are left out.
5. **List**, either adding to the seller's listings or replacing them all.

**The standard template**: a button on the Bulk import tab gives the template, with columns
`quantity, name, set_code, number, language, condition, variant, price_sgd, notes`. Leave `price_sgd` empty to use the seller's pricing rule.
**Round trip**: *My listings → Export my listings (CSV)* uses the same format. Sellers can reprice in Excel, then re-import with *Replace all my active listings*. New listings are saved before old ones are removed, so a failed upload loses nothing.

## Tests
- `node tests/importer.test.mjs`: 43 checks on the importer, using real export formats, free text, Japanese lists, European number formats and Excel files. `python3 tests/make_xlsx.py` rebuilds the Excel fixtures (needs `openpyxl`).
- The importer lives inside `index.html` between the `IMPORTER START` / `IMPORTER END` markers. The test reads it straight from there, so there's only one copy.

## Looking after it

- **Reports** land in the `reports` table (**Table Editor → reports**). To take a listing down, set its `status` to `hidden` in **Table Editor → listings**.
- **Banning someone**: **Authentication → Users → … → Delete user** removes them and all their listings.
- **Listings don't expire**: they stay up until marked sold, hidden or deleted, or until the Telegram post they came from is deleted or crossed out. If the seller posted the same cards again in that group, they follow the newer post (`supabase/listings_stay_on.sql`, which also says how to undo it).
- **Limits** built into the database: 3,000 active listings per seller and 20 reports per person per day. Photos are capped at 1 MB; the site shrinks them before uploading.
- **Free tier**: Supabase's free plan pauses a project after a week with no activity. Any visit wakes it up, but the first load can be slow. Upgrade if the site gets regular traffic.

## How the data stays safe

All of this is enforced by the database, not the website, so it holds even if someone edits the page:

- Sellers can only create, edit and delete their **own** listings and photos.
- Anyone can see **live** listings only (active and not held for checking). Sellers also see their own sold, hidden and held ones.
- Reports can be sent but not read through the site.
- Prices, quantities, contact formats and image links are all validated.

## Data sources
- Card search and images: [pokemontcg.io](https://pokemontcg.io) (English) and [TCGdex](https://tcgdex.dev) (Japanese and Chinese sets in the Set completer). Buyers never see US market prices; sellers see a US reference only while pricing.
- USD→SGD rate: [open.er-api.com](https://www.exchangerate-api.com/docs/free), falling back to the rate in the settings.

## Licence
MIT, see `LICENSE`. Not affiliated with Nintendo, Creatures, GAME FREAK or The Pokémon Company.

## Donations (Support button)

Fill in `CONFIG.DONATE` near the top of `index.html`. Anything left `""` is hidden, and the ♥ Support button only appears once at least one option is set (the demo shows example details).

- **Keeping your phone number private:** a PayNow QR made from your mobile number contains that number - anyone can read it out of the QR. To avoid that, open a free personal **Wise** account, go to SGD → Receive → *Get PayNow QR code*, and save that QR as `paynow.png` (set `PAYNOW_QR_IMAGE`, leave `PAYNOW_MOBILE` empty). Payers see "Wise Asia-Pacific Pte. Ltd." instead of you. Ko-fi (via Stripe) and crypto don't reveal your number either.
- **PayNow (no UEN needed):** set `PAYNOW_MOBILE` to the number registered with PayNow at your bank, and `PAYNOW_NAME` to the name your bank shows payers. The site generates a PayNow QR code that any Singapore bank app can scan, with the amount left for the payer to enter. **Before going live, scan it with your own bank app and check your name comes up.** If you'd rather use the QR from your bank app, save it as `paynow.png` next to `index.html` and set `PAYNOW_QR_IMAGE: "paynow.png"`. `PAYNOW_UEN` is only for later, if you register a business.
- **Ko-fi (cards, Apple Pay, Google Pay):** Ko-fi pays out through PayPal *or* Stripe. Connect Stripe as an individual with your Singapore bank account; no PayPal needed. Put your page link in `KOFI_URL`.
- **Crypto:** add one line per coin to `CRYPTO`, always with the network, e.g. `{ coin: "USDT", network: "Tron (TRC20)", address: "T..." }`. Each gets a Copy button, a QR code and a "send only on this network" warning. Double-check every address character by character; a wrong one can't be reversed.

## Themes and fonts

Dark (black) is the default. The ball button in the header opens a menu: themes (**Dark**, **Light**, **Poké / Master / Dream / Great / Ultra / Premier / Luxury / Dusk Ball**) and fonts (**Nunito** default, Fredoka, Outfit, Plus Jakarta Sans, Space Grotesk, system). Only the chosen font is downloaded. Both are remembered on that device.

## Contact us

Fill in `CONFIG.CONTACT` (email, Telegram, Instagram - any you want). They show on the About page, in the footer and in the account menu. Use a separate email/Telegram for the site if you want to keep your personal ones private.

## Search

Search matches every word against the start of words in the card name, set name, set code, number and printing, so `raikou gold star`, `raikou 114`, `neo revelation 1st` and `014/033` all work. Language words (`jp`, `japanese`, `en`, ...) act as the language filter. Already set up the database before this? Re-run `supabase/schema.sql` once - it adds the search column and the delete-account function without touching your data.

## Delete account

Users can delete their account from **My listings → Delete account** (they type DELETE to confirm). It removes their photos, then calls `delete_my_account()`, which deletes the login and, through the database links, their profile, listings and reports.

## Demo data

The demo includes 72 Raikou listings with photos from `img/rk/` so you can try search and see how cards look. They only appear in demo mode; on the live site, card pictures come from the card database when sellers pick a card. You can delete the `img/` folder before going live.

## AI moderation agent

Every new report is sent (by a database trigger) to the `agent-report` Supabase Edge Function, which gathers the evidence (listing, seller history, other reports, the reporter's recent reports), asks Claude for a verdict, and:
- **pauses the listing** (valid report, confidence ≥ 85%), **dismisses** the report (false positive / spam report), or leaves it as **needs human**;
- writes every decision, with its evidence and confidence, to `agent_log`.

Admins see the queue, paused listings and the full log under **Account → Moderation & agent log**, can override any decision (overrides are logged too) and can switch the agent off or to "suggestions only".
Setup: run `supabase/agent.sql` after `schema.sql`, add yourself to `public.admins`, deploy `supabase/functions/agent-report` (JWT verification off - it checks its own secret), and set the function secret `ANTHROPIC_API_KEY`. Default model: Claude Haiku 5.5 (about US$0.0005 per report). Optional: set `AGENT_MODEL` to use another model.

## Profiles, mute/ban and appeals

- Sellers can add a profile photo (checked by the AI agent / admin under **Moderation → To check**) and a 300-character bio, shown on their binder page.
- **Mute** stops someone adding or editing listings and filing reports; **ban** also hides all their listings and locks their profile. Both can be timed (1-30 days) or open-ended, and are enforced in the database (`supabase/moderation.sql`), not just the page.
- People see the reason on My listings / Sell and can send **one appeal** per decision. Admins answer under **Moderation → Appeals**; accepting lifts it. Everything is logged.
- Admins can pause or delete any listing straight from its card, and mute/ban from a seller's page or **Moderation → Users**.
- Content checks (non-Pokémon listings, obscene photos/bios) are done by the AI agent (`agent-scan` function) when it's on; listings that don't match the card database wait under **To check** until then.

## Logins, activity and layouts

- **No passwords.** Login is by one-time email code only; `supabase/activity.sql` clears any stored password hashes and blanks them on every save.
- **Activity** (Moderation → Activity): every account with email, join date, last login and listing count, plus a timeline of sign-ups, first logins, new seller profiles and deletions.
- **Layouts:** buyers can switch between **Cards**, **Compact** and **List**; the choice is remembered per device.

## Playables, selecting and more layouts

- **Standard playables:** listings record the card's type (Pokémon/Trainer/Energy) and regulation mark from the card database. A listing is "playable" if its mark is in `CONFIG.STANDARD_MARKS` (H, I, J for 2026-27), it's basic Energy, or it's a Trainer/Energy with a legal reprint. Buyers filter with **⚔ Playables** and the type chips; playable cards carry a **STD** badge. Update `STANDARD_MARKS` after each rotation.
- **Select & delete:** admins can select any listings on browse pages; sellers can select their own on their profile page. My listings has checkboxes with Mark sold / Hide / Relist / Delete.
- **Layouts:** Cards, Compact and List.

## Meetups, offers, vacation mode, alerts, card designs

Run `supabase/marketplace.sql` after `activity.sql`.

- **Meetups:** sellers tick the MRT lines they can meet on, pick a region and list usual spots. Buyers filter by line or region; lines show as coloured dots on listings.
- **Offers:** buyers tap **Offer** on a listing (price, qty, message). Sellers accept, counter or decline under **Offers**; buyers can accept a counter or withdraw. Once accepted, both see each other's contact buttons. One open offer per buyer per listing, 30 offers a day.
- **Vacation mode:** in the seller profile, with a return date. Listings drop out of search (enforced in the database) and the profile shows a banner.
- **Alerts:** **🔔 Alert me** saves the current search and filters; **Alerts** also turns a pasted want list into one alert per card. New matching listings ping the 🔔 bell.
- **Card designs:** a chosen design applies to every layout (Cards, Compact, List). Users get one switch, **Minimal** (photo, name, price). The admin-only **Card designs** page (account menu) compares Classic, Marketplace, Overlay, Slab, Price tag and Minimal on real listings.

## Set completer

**Sets** (bottom nav) loads a whole set, or every printing of a Pokémon/card, from the card database - including reverse holos. Tap what you own (saved to your account, or this device if logged out). The summary shows what's **available locally** (cheapest live listing per missing card, one tap to add them all to a message, grouped by seller) and what isn't (market estimate, one tap to set alerts). Owned cards live in `public.owned_cards`.

- **Languages:** English (pokemontcg.io); Japanese from Limitless TCG (every set from Black & White on, with English names) plus TCGdex for older sets; Simplified Chinese (mainland) from tcgcollector.com's China set list - real mainland releases only, with English card names.
- **By Pokémon, any mix of languages:** tick English, Japanese and/or Chinese and search a name. Japanese/Chinese printings are found by Pokédex number, so typing "Raikou" also finds ライコウ and 雷公.
- **`cardsrc` edge function** (`supabase/functions/cardsrc`, table in `supabase/cardsrc.sql`): browsers can't read Limitless directly, so this fetches its public Japanese set list and set pages (plus the official Traditional Chinese card search and tcgcollector.com's China sets), parses them and caches them for a week. Deploy it with JWT verification off (it only reads public pages). Every set is listed, newest first, with how many local listings each has; tick **Only sets with local listings** to narrow it.
- **Japanese/Chinese matching:** listings match a set by its set code (e.g. `SV8`, `SV2a`) and card number, so sellers should fill in the set code.
- **Progress:** the panel shows **owned/total** (e.g. 166/210), "44 printings still needed", and a Normal / Holo / Reverse holo breakdown - tap one to see just those missing.
- **Reset:** **↺ Reset** unticks everything (export first if you might want it back); importing can also **replace** your ticks instead of adding to them.
- **Import / export:** **⇪ Import** takes a collection CSV - the Dex app's export works as is (UTF-16, semicolons) - and ticks every owned card it can match (English by set name + number, Japanese/Chinese by set code). **⇩ Export** downloads every tick as a CSV you can re-import anywhere.
- **No market prices:** the total is what local sellers are asking; cards nobody lists have no price.

## Moderation shortcuts

Actions on **To check** and **Needs you** update in place (no page reload). **To check** has tick boxes and a bar for **Looks fine / Pause / Delete** on many listings at once.

## Guest mode (for testing)

Admins can switch **Guest mode** on under **Moderation**. The login page then shows **Continue as a guest**: a throwaway Supabase anonymous account with no email, which can list, make offers, set alerts and tick Sets. Turning it off stops guests posting; **Delete all guest accounts** removes them and everything they posted. One-time setup: Supabase → Authentication → Sign In / Providers → **Allow anonymous sign-ins** (schema in `supabase/guest.sql`).

## Hosting on GitHub Pages (free, no deploy limits)

`.github/workflows/pages.yml` publishes `public/` on every push to `main`. One-time setup:
1. GitHub repo → **Settings → Pages → Source: GitHub Actions**.
2. Supabase → **Authentication → URL Configuration**: add `https://<user>.github.io/<repo>/` to **Redirect URLs** (and set it as **Site URL** if it's the main address) so email login links come back to the right place.

Netlify (`netlify.toml`) still works if you prefer it; both can run side by side.

## Listing photos

Sellers can add up to **4 photos** per listing (front, back, close-ups, high-quality scans; resized to 1600px) when listing, or later from **My listings → 📷**. The first photo is the main picture; buyers tap **📷 N** on a card to flip through them.

## Bug reports / feedback

`/feedback/` (footer and account menu) - anyone can send a bug, idea or other note, no account needed. Admins read them under **Moderation → Feedback** (mark done / delete). Schema: `supabase/feedback_photos.sql`.

## Imports (Telegram claim channels, and other sources later)

- **Moderation → Imports**: add a public Telegram channel (only with the owner's OK), press **↻ Fetch latest**. The `tgsync` edge function reads the channel's public web preview (`t.me/s/<channel>` - no Telegram account or API keys needed), keeps posts that have a photo and a price, and copies the photos into our storage.
- Tag each post with the card (🔍 searches the card database), check price/qty/condition, **Publish**. Or **Skip**.
- Published listings carry `source` (`telegram`, later `carousell`, `tiktok`, …), `source_url` and `source_name`. They show a **✈ Telegram** pill and a **Claim on Telegram ↗** button that opens the original post instead of Add / Offer. Add new marketplaces to `SOURCES` in `index.html`.
- Private groups would need a Telegram account login (Telethon) - not built.

## Seller apps (ListAllNow)

A seller's own stock software can put up, reprice and take down their cards here, and see and answer the offers on them. ListAllNow is the first. It's a separate business with its own code and database, so it comes in like any outside service: one address and a key.

- **Connecting:** My profile → **My shop** → Stock software → **Make a key** → paste it into ListAllNow. A shop connects under My shop, and its cards go up as the shop (Janks TCG), never under the account that runs it. My profile only points there. Someone without a shop connects under My profile, and their cards go up under their own name. The key is shown once and only its fingerprint is stored. A new key stops the old one, and connecting again later picks up the same listings instead of listing everything twice. For now only the owner is offered this, because ListAllNow isn't open to other shops yet (`loadAppPanel` in `index.html`).
- **What it can do:** `functions/sellerapi` takes `hello`, `put`, `drop`, `news`, `prices`, `answer`, `forget` and `bye` (all described at the top of the file). It only sees cards it put up itself, for the one seller the key belongs to.
- **The site's rules still apply.** `supabase/seller_apps.sql` acts as the seller, so mutes, bans, the 3,000 limit, the content checks and the offer rules decide the same way they do on the site. S$0 is refused, because here it means free to claim.
- **Both sides can change things.** Price and count follow the app, except for the price of a card that was already up (below). Anything else the seller edits here stays. If they mark a card sold, hide it or delete it here, the app is told and doesn't put it back by itself. A card that sold and came back in stock gets a new listing, and only cards sold through this site are marked sold, at what they really went for. So the price history stays right. Cards sold anywhere else are hidden.
- **Cards already listed by hand** are linked when the same card (name, number, language, condition and version) goes up from the app, so nothing is listed twice. Nothing changes for buyers: the listing keeps its price, set code and notes, and only gets the details that were empty. The app is told what the card costs here, and the price follows the app once the app sends another one. A card that's free to claim is never linked.
- **Prices:** an app can ask what a card goes for here: how many others list it, the lowest and middle price, and what it sold for in the last 180 days. Totals only, never whose listing it was. The seller's own listings don't count.
- **Photos** are copied into our own store, and only ever fetched from ListAllNow's own photo store.
- **Setup (done on 26 December 2026):** `supabase/seller_apps.sql` was run, then `sellerapi` deployed with JWT verification off. The last lines of the SQL file remove all of it.

### Recent changes
- **Sets:** the English backup card list (used when pokemontcg.io is down) now includes Holo and Reverse holo printings, read from TCGdex through the `cardsrc` proxy (`?envar=<set>`, cached for a week). The progress line reads "N left to collect". Condition chips (Any / NM / LP / MP / HP / DMG, pick several) choose which local listings count towards "Cheapest way to finish".
- **Browse:** the condition filter is a multi-select. Tick any mix of NM, LP, MP, HP and DMG.
- **Basket:** "Add to message" is now "Add to basket". The basket gathers cards by seller so you can message each one in one go. There is still no payment on the site.
- **Imports:** each channel has a ✕ to remove it. Fetch latest explains when a source is a Telegram group or has no public preview. 🤖 Read photos also re-checks earlier readings against TCGdex when pokemontcg.io is down.
- **Claim checker** (`supabase/claims.sql`, `tgsync?check=1`): every 4 hours (pg_cron) each imported Telegram post is re-read together with its comments.
  - **Taken down as sold** when any of these happens: the post is edited to SOLD / $OLD / claimed, the price is struck out, the post is deleted, or a "claim" comment gets a reply like "yours" / "confirmed" / "noted" from someone else.
  - **Claim pending badge** when a "claim" comment has no reply yet. Those posts are also left out of "Publish all confirmed".
  - New posts that already say SOLD are never imported.
  - Moderation → Imports → 🔎 Check claims runs the check straight away.
- **Import autopilot** (`tgsync`, pg_cron every 4 hours). It fetches, reads photos, checks claims, then decides:
  - **Lists by itself** when it's ≥90% sure, the card is confirmed in a database (pokemontcg.io / TCGdex for EN, Limitless for JP by set code + number, tcgcollector for CN) and nobody has claimed it.
  - **Skips** anything that isn't a single card.
  - **Leaves the rest in the inbox** with its reason, and pings the admin on Telegram.
  - Imported listings belong to the system account **Telegram claims** (`profiles.is_system`, see `supabase/system_importer.sql`), not the admin.
  - Moderation → Imports → "Listed by the agent" has Undo / Remove.
  - Telegram pings need the Supabase secrets `TG_BOT_TOKEN` (from @BotFather) and `TG_ADMIN_CHAT` (your numeric user id). Message your bot once first.
- **Admin bot** (`functions/tgbot`, `supabase/tgbot.sql`): send your bot `/stats`, `/yesterday`, `/week` or `/month` for visitors (GoatCounter), top pages, where visitors came from, new listings, accounts and offers. `/note` shows what needs you now; the same note arrives every evening at 9:40 pm SGT. `/log`, `/lot`, `/raikou` and `/donations` are listed in the bot. It needs the `GOATCOUNTER_TOKEN` secret (a GoatCounter API key with "Read statistics" only). It only answers the owner (`TG_OWNER_CHAT`), privately or in `TG_ADMIN_CHAT`.
- **Mini App:** the public bot's site buttons open janksmarket.sg inside Telegram. `public/tgapp.js` (loaded only there) sets the height, colours, Back button and links. `functions/tglogin` checks Telegram's signature: an account that is already linked is signed in by itself; anyone else taps **Continue** on the login page. To switch it on: redeploy `tgpublic` and `tglogin`; for the button beside the message box call `tgpublic?menus=1&app=1` (or @BotFather → Bot Settings → Menu Button); for **Open App** on the bot's profile and `t.me/<bot>?startapp` links use @BotFather → Bot Settings → Configure Mini App. Telegram on the web shows the site in a frame, so don't host it with `X-Frame-Options` (the Netlify copy has it).
- **Search engines:** `public/robots.txt` points to `sitemap.xml`. At deploy, `scripts/section-pages.mjs` writes `public/sets/`, `/sell/`, `/deck/`, `/about/` and `/feedback/`. These are copies of the app with their own title, description and canonical address, so each section can be indexed. It also writes one small page per card name on sale (`/card/<name>/`), and one page per Pokémon with two or more different cards on sale (`/pokemon/<name>/`, plus a `/pokemon/` index). The Pokémon pages show the Pokémon's artwork, types, base stats and evolution line from `scripts/pokemon-data.json`, and use the visitor's chosen site theme; refresh that file with `node tools/pokemon-data.mjs` when new Pokémon come out. It also writes one page per illustrator with two or more different cards on sale (`/artist/<name>/`, plus an `/artist/` index; the illustrator comes from `card_meta`, which needs the read policy in `supabase/card_meta_public.sql`), and price pages for everything under S$2, S$5 and S$10 (`/cards/under-2/` and so on, each written once it has 20 cards). It also writes the sitemap. Submit `https://janksmarket.sg/sitemap.xml` in Google Search Console.
- **From Carousell** (Sell → One card): a seller pastes the link to their own Carousell listing and adds a photo. `functions/cardread` reads the card from the photo; it allows signed-in sellers only, 30 reads a day each, using the same reading and matching as the Telegram agent. The listing then shows an "Also on Carousell ↗" button. `listings.carousell_url` only accepts carousell.* listing links (`supabase/carousell.sql`). Nothing is scraped from Carousell.
