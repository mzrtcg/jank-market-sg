"""Reads the Singapore Pokemon buy/sell Telegram groups with a spare Telegram account and sends each new photo post to the
tgphoto edge function, which reads the photo with AI and lists the cards (see supabase/functions/tgphoto).
Runs on GitHub Actions every few hours (.github/workflows/tg-reader.yml). Needs these secrets/variables:
  TG_API_ID, TG_API_HASH, TG_SESSION (secrets), INGEST_TOKEN (secret), TG_GROUPS (variable: comma-separated group ids).
It only reads. It never posts, reacts or marks anything as read. The one thing it does besides reading: it joins up to 2 PUBLIC buy/sell or claims groups per run
that the Facebook scan found (table tg_group_finds, via the tggroups function), then reads them like the rest."""
import re, asyncio, base64, io, json, os, sys, time, urllib.request
from datetime import datetime, timedelta, timezone
from telethon import TelegramClient
from telethon.sessions import StringSession
from PIL import Image
from telethon.tl import functions
from telethon.utils import get_peer_id

SB = os.environ.get("SUPABASE_URL", "https://zxbnbssnxctzyghhwjxx.supabase.co").rstrip("/")
TOKEN = os.environ["INGEST_TOKEN"]
# fail with a plain message that never echoes a secret's value (run logs of a public repo are public)
for _k in ("TG_API_ID", "TG_API_HASH", "TG_SESSION", "TG_GROUPS"):
    if not os.environ.get(_k, "").strip(): sys.exit(f"{_k} is not set")
if not os.environ["TG_API_ID"].strip().isdigit(): sys.exit("TG_API_ID must be the number from my.telegram.org (digits only) - check the secrets weren't entered in the wrong boxes")
def switched_off():
    """The control room can switch this agent off. If the check itself fails, carry on as before."""
    try:
        req = urllib.request.Request(f"{SB}/functions/v1/agenthub", data=json.dumps({"flag": "tg_reader"}).encode(), method="POST",
                                     headers={"content-type": "application/json", "x-run-token": TOKEN})
        with urllib.request.urlopen(req, timeout=20) as r:
            return json.loads(r.read()).get("enabled") is False
    except Exception:
        return False
if switched_off(): sys.exit("Telegram reader is switched off in the control room - nothing read")
GROUPS = [int(x) for x in os.environ["TG_GROUPS"].replace("\n", ",").split(",") if x.strip()]
LOOKBACK = timedelta(hours=int(os.environ.get("LOOKBACK_HOURS", "24")))   # only posts this recent are looked at
DEAD_AFTER = timedelta(days=14)                                         # a group with nothing newer than this is skipped
MAX_POSTS = int(os.environ.get("MAX_POSTS", "60"))                      # AI reads per run (cost cap)
PER_GROUP = int(os.environ.get("PER_GROUP", "12"))                      # so one busy group can't use up the whole run
DISCOVER = os.environ.get("DISCOVER") == "1"                            # just print what each group looks like, read nothing
import re
SALE_T = re.compile(r"sell|sale|wts|claim|listing|market|trade|clearance|inventory|shop|store|singles|cards for|price|stock|slab|vault", re.I)   # topics that carry sales (auction topics are left out)
NOT_T = re.compile(r"wtb|want to buy|looking for|chat|general|off.?topic|rules|announce|meme|banter|proof|feedback|vouch|trusted|group buy|giveaway|lounge", re.I)

def call(body, timeout=170):
    req = urllib.request.Request(f"{SB}/functions/v1/tgphoto", data=json.dumps(body).encode(), method="POST",
                                 headers={"content-type": "application/json", "x-run-token": TOKEN})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read())

def call_fn(name, body, timeout=90):
    req = urllib.request.Request(f"{SB}/functions/v1/{name}", data=json.dumps(body).encode(), method="POST",
                                 headers={"content-type": "application/json", "x-run-token": TOKEN})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read())

# auction posts are never listed, but what they end on is kept as price history (the auctions function does the reading of them)
AUCTION = re.compile(r"\bSB\b|anti[\s-]*snip|start(?:ing)?\s+b(?:id|et)|current\s+bid|auction|\bbid(?:s|ding)?\b", re.I)
async def auction_prices(tg, auctions):
    if auctions:
        print("auctions seen:", call_fn("auctions", {"seen": auctions}))
    for d in call_fn("auctions", {"due": True}).get("due", []):
        try:
            if d["c"] not in GROUPS: continue
            m = await tg.get_messages(d["c"], ids=d["m"])
            if m is None or type(m).__name__ == "MessageEmpty":
                call_fn("auctions", {"result": {"id": d["id"], "gone": True}}); continue
            comments = []
            try:   # a channel post's comments
                replies = [r async for r in tg.iter_messages(d["c"], reply_to=m.id, limit=200)]
            except Exception:   # a group: the replies to the post among what came after it
                replies = [r async for r in tg.iter_messages(d["c"], min_id=m.id, limit=1500) if getattr(r.reply_to, "reply_to_msg_id", None) == m.id]
            for r in reversed(replies):
                comments.append({"who": str(r.sender_id), "seller": r.sender_id == m.sender_id, "text": r.message or "", "at": r.date.isoformat()})
            raw = await tg.download_media(m, bytes) if m.photo else None
            print(f"auction #{m.id}:", call_fn("auctions", {"result": {"id": d["id"], "text": m.message or "", "comments": comments, "image": shrink(raw) if raw else None}}))
            time.sleep(1)
        except Exception as e:
            print(f"(auction #{d['m']} skipped: {type(e).__name__}: {str(e)[:100]})")

# bulk-lot sale posts ("WTS japanese janks ... all for 100") are not single cards: they go to the Sourcing agent as leads instead
LOT_SELL = re.compile(r"\b(wts|for sale|selling)\b", re.I)
LOT_BULK = re.compile(r"\b(janks?|bulk|lot|trays?|\d[\d,]{2,5}\s*(?:cards|pcs))\b", re.I)
LOT_NOT = re.compile(r"\b(wtb|want to buy|looking for|lf)\b", re.I)
def is_lot(cap): return bool(cap) and len(cap) < 1200 and LOT_SELL.search(cap) and LOT_BULK.search(cap) and not LOT_NOT.search(cap[:80])

def shrink(raw):
    im = Image.open(io.BytesIO(raw)).convert("RGB")
    im.thumbnail((1280, 1280))
    out = io.BytesIO(); im.save(out, "JPEG", quality=80)
    return base64.b64encode(out.getvalue()).decode()

def topic_of(m):
    r = getattr(m, "reply_to", None)
    if r is None or not getattr(r, "forum_topic", False): return 1          # General
    return getattr(r, "reply_to_top_id", None) or getattr(r, "reply_to_msg_id", None) or 1

async def topics_of(tg, ent):
    """{topic_id: title} for a forum group, {} otherwise"""
    if not getattr(ent, "forum", False): return {}
    try:
        if hasattr(functions.messages, "GetForumTopicsRequest"):
            res = await tg(functions.messages.GetForumTopicsRequest(peer=ent, offset_date=None, offset_id=0, offset_topic=0, limit=100))
        else:
            res = await tg(functions.channels.GetForumTopicsRequest(channel=ent, offset_date=None, offset_id=0, offset_topic=0, limit=100))
        return {t.id: t.title for t in res.topics if getattr(t, 'title', None)}
    except Exception as e:
        print(f"  (couldn't list topics: {type(e).__name__}: {str(e)[:80]})"); return {}

async def main():
    cutoff = datetime.now(timezone.utc) - LOOKBACK
    stats = dict(groups=0, new=0, listed=0, errors=0)
    async with TelegramClient(StringSession(os.environ["TG_SESSION"]), int(os.environ["TG_API_ID"]), os.environ["TG_API_HASH"]) as tg:
        await tg.get_dialogs()          # fills the cache so group ids resolve
        if not DISCOVER:   # groups found by the Facebook scan: read the ones already joined, and join up to 2 new public ones (any failure here must never stop the normal run)
            try:
                info = call_fn("tggroups", {"list": True})
                for g in info.get("groups", []):
                    if g not in GROUPS: GROUPS.append(g)
                for t in info.get("todo", [])[:2]:
                    uname = t["url"].rsplit("/", 1)[1]
                    try:
                        ent = await tg.get_entity(uname)
                        if not (getattr(ent, "megagroup", False) or getattr(ent, "broadcast", False)):
                            call_fn("tggroups", {"mark": {"url": t["url"], "status": "rejected"}}); print(f"not a group/channel: {uname}"); continue
                        await tg(functions.channels.JoinChannelRequest(ent))
                        gid = get_peer_id(ent)
                        call_fn("tggroups", {"mark": {"url": t["url"], "status": "added", "chat_id": gid, "title": getattr(ent, "title", uname)}})
                        if gid not in GROUPS: GROUPS.append(gid)
                        print(f"joined {getattr(ent, 'title', uname)} ({uname})"); await asyncio.sleep(5)
                    except Exception as e:
                        print(f"(could not join {uname}: {type(e).__name__}: {str(e)[:80]})")
                        if "USERNAME" in type(e).__name__.upper() or "NOTOCCUPIED" in type(e).__name__.upper() or "INVALID" in type(e).__name__.upper():
                            call_fn("tggroups", {"mark": {"url": t["url"], "status": "rejected"}})
                await tg.get_dialogs()
            except Exception as e:
                print(f"(facebook-found groups skipped: {type(e).__name__}: {str(e)[:100]})")
        public_names = []               # groups with a public @username: the site links listings to the original post
        sheets = {}
        posts = []                      # (date, chat_id, title, msg_id, username, caption, [messages])
        auctions = []
        for gid in GROUPS:
            try:
                ent = await tg.get_entity(gid)
                title = getattr(ent, "title", str(gid)); broadcast = bool(getattr(ent, "broadcast", False))
                chan_user = getattr(ent, "username", None)
                if chan_user: public_names.append({"chat_id": gid, "username": chan_user})
                msgs = [m async for m in tg.iter_messages(ent, limit=120)]
            except Exception as e:
                print(f"skip {gid}: {e}"); stats["errors"] += 1; continue
            tops = await topics_of(tg, ent)
            if not DISCOVER:   # price-list sheets: a message in a buy/sell topic (or a group with no topics) in the last day that links a Google Sheet is announced to the admin once
                for m in msgs:
                    if m.date < datetime.now(timezone.utc) - timedelta(hours=24) or not m.message: continue
                    if tops:   # forum groups: only the buy/sell topics, same as the photo posts
                        tt = tops.get(topic_of(m), "")
                        if not SALE_T.search(tt) or NOT_T.search(tt): continue
                    for sid in set(re.findall(r"docs\.google\.com/spreadsheets/d/([A-Za-z0-9_-]{20,})", m.message)):
                        try: u = getattr(await m.get_sender(), "username", None)
                        except Exception: u = None
                        sheets[sid] = {"id": sid, "user": u or "", "chat_title": title, "msg_id": m.id, "text": m.message}
                    # long text price lists ("WTS ... $2 tier ... #208 [3x]"): plain text check, no AI; announced to the admin once, listed only on the go-ahead
                    if len(m.message) >= 500 and len(re.findall(r"\$\s?\d", m.message)) >= 3 and len(re.findall(r"(?:#|\b)\d{2,3}(?:/\d{2,3})?\b", m.message)) >= 15 and not re.search(r"\b(wtb|looking for|lf)\b", m.message[:200], re.I):
                        try: u = getattr(await m.get_sender(), "username", None)
                        except Exception: u = None
                        if u:
                            entry = {"id": f"text_{gid}_{m.id}", "kind": "text", "user": u, "chat_title": title, "msg_id": m.id, "text": m.message}
                            # the post's own photos (same album), so the auto-lister can read set and number for cards the text names only
                            alb = [x for x in msgs if x.photo and (x.id == m.id or (m.grouped_id and x.grouped_id == m.grouped_id))][:4]
                            imgs = []
                            for x in alb:
                                try:
                                    raw = await tg.download_media(x, bytes)
                                    if raw: imgs.append(shrink(raw))
                                except Exception: pass
                            if imgs: entry["images"] = imgs
                            sheets[f"text_{gid}_{m.id}"] = entry
            if DISCOVER:
                kind = "forum" if tops else "channel" if broadcast else "group"
                newest = msgs[0].date.strftime("%Y-%m-%d") if msgs else "none"
                recent = [m for m in msgs if m.date >= cutoff and m.photo]
                print(f"[{kind}] {title} | newest {newest} | {len(msgs)} msgs fetched | {len(recent)} photo posts in range" + (f" | public @{chan_user}" if chan_user else ""))
                for tid, tt in tops.items():
                    n = sum(1 for m in recent if topic_of(m) == tid)
                    print(f"    topic {tid}: {tt!r} - {n} photo posts - {'READ' if SALE_T.search(tt) and not NOT_T.search(tt) else 'skip'}")
                continue
            if not msgs or datetime.now(timezone.utc) - msgs[0].date > DEAD_AFTER:
                print(f"dead/empty: {title}"); continue
            stats["groups"] += 1
            for m in msgs:   # auctions, in any topic (auction topics aren't sales topics)
                if m.date < cutoff or m.out or not m.message or not AUCTION.search(m.message): continue
                try: u = chan_user if broadcast else getattr(await m.get_sender(), "username", None)
                except Exception: u = None
                auctions.append({"c": gid, "m": m.id, "chat_username": chan_user, "user": u, "text": m.message, "date": m.date.isoformat()})
            albums = {}
            for m in msgs:
                if m.date < cutoff or not m.photo or m.out: continue
                if tops:   # a forum group: only the topics that carry sales
                    tt = tops.get(topic_of(m), "")
                    if not SALE_T.search(tt) or NOT_T.search(tt): continue
                key = m.grouped_id or m.id
                albums.setdefault(key, []).append(m)
            for ms in albums.values():
                ms.sort(key=lambda m: m.id)
                first = ms[0]
                if broadcast: user = chan_user       # a channel's posts belong to the channel; skip private channels (nobody to contact)
                else:
                    s = await first.get_sender(); user = getattr(s, "username", None)
                if not user: continue
                cap = next((m.message for m in ms if m.message), "")
                posts.append((first.date, gid, title, first.id, user, cap, ms))
        if DISCOVER: return
        try: await auction_prices(tg, auctions)
        except Exception as e: print(f"(auction prices skipped: {type(e).__name__}: {str(e)[:100]})")
        if public_names:
            try: call_fn("tggroups", {"usernames": public_names})
            except Exception as e: print(f"(group usernames skipped: {type(e).__name__})")
        if sheets:
            try:
                req = urllib.request.Request(f"{SB}/functions/v1/tgsheet", data=json.dumps({"sheets": list(sheets.values())}).encode(), method="POST",
                                             headers={"content-type": "application/json", "x-run-token": TOKEN})
                with urllib.request.urlopen(req, timeout=60) as r: print("sheet links:", json.loads(r.read()))
            except Exception as e: print(f"(sheet links skipped: {type(e).__name__})")
        posts.sort(key=lambda p: p[0], reverse=True)
        try:   # bulk-lot leads: keyword match here (free), one cheap look at the photo in the Sourcing agent
            lots = [p for p in posts if is_lot(p[5])]
            if lots:
                newl = {(f["c"], f["m"]) for f in call_fn("lotintake", {"check": [{"c": p[1], "m": p[3]} for p in lots]}).get("fresh", [])}
                for date, gid, title, mid, user, cap, ms in [p for p in lots if (p[1], p[3]) in newl][:5]:
                    raw = await tg.download_media(ms[0], bytes)
                    r = call_fn("lotintake", {"post": {"chat_id": gid, "chat_title": title, "topic": topic_of(ms[0]), "msg_id": mid, "username": user, "caption": cap, "image": shrink(raw) if raw else None}})
                    print(f"bulk lot lead {title} @{user} #{mid}: {r}"); time.sleep(1)
        except Exception as e:
            print(f"(bulk lot leads skipped: {type(e).__name__}: {str(e)[:100]})")
        fresh = call({"check": [{"c": p[1], "m": p[3]} for p in posts]})["fresh"] if posts else []
        want = {(f["c"], f["m"]) for f in fresh}
        todo, per = [], {}
        for p in posts:
            if (p[1], p[3]) in want and per.get(p[1], 0) < PER_GROUP and len(todo) < MAX_POSTS:
                todo.append(p); per[p[1]] = per.get(p[1], 0) + 1
        print(f"{len(posts)} photo posts in range, {len(want)} new, reading {len(todo)}")
        for date, gid, title, mid, user, cap, ms in todo:
            try:
                imgs = []
                for m in ms[:4]:
                    raw = await tg.download_media(m, bytes)
                    if raw: imgs.append(shrink(raw))
                res = call({"post": {"chat_id": gid, "msg_id": mid, "chat_title": title, "username": user, "caption": cap, "date": date.isoformat(), "images": imgs}})
                stats["new"] += 1
                v = str(res.get("verdict", res))
                if v.startswith("listed"): stats["listed"] += int(v.split()[1])
                print(f"{title} @{user} #{mid}: {v}")
            except Exception as e:
                stats["errors"] += 1; print(f"error {title} #{mid}: {e}")
            time.sleep(1)
        # keep the site in step with Telegram: posts the seller deleted come down (free), edited posts are re-read once (cheap) to catch crossed-out cards
        if not DISCOVER:
            try:
                live = call({"live": True}).get("live", []); gone, redo = [], []
                by = {}
                for x in live: by.setdefault(x["c"], []).append(x)
                for gid, xs in by.items():
                    if gid not in GROUPS: continue
                    got = await tg.get_messages(gid, ids=[x["m"] for x in xs])
                    for x, m in zip(xs, got):
                        if m is None or getattr(m, "empty", False) or type(m).__name__ == "MessageEmpty": gone.append({"c": gid, "m": x["m"]}); continue
                        seen_at = datetime.fromisoformat(x["at"].replace("Z", "+00:00")) if x.get("at") else None
                        if m.edit_date and seen_at and m.edit_date > seen_at and len(redo) < 10: redo.append((gid, m, x))
                if gone: print("deleted in Telegram:", call({"gone": gone}))
                for gid, m, x in redo:
                    # the whole album, not just its first photo: a card crossed out on photo 2 is sold too (album ids are consecutive)
                    alb = [m]
                    if m.grouped_id:
                        near = await tg.get_messages(gid, ids=list(range(m.id, m.id + 10)))
                        alb = [y for y in near if y and getattr(y, "photo", None) and y.grouped_id == m.grouped_id][:4] or [m]
                    imgs = [shrink(raw) for raw in [await tg.download_media(y, bytes) for y in alb] if raw]
                    if imgs:
                        cap = next((y.message for y in alb if y.message), "") or m.message or ""
                        r = call({"post": {"chat_id": gid, "msg_id": m.id, "chat_title": "", "username": "recheck", "caption": cap, "images": imgs, "recheck": True}})
                        print(f"re-read edited #{m.id}: {r.get('verdict', r)}")
                    time.sleep(1)
            except Exception as e:
                print(f"(sold-check skipped: {type(e).__name__}: {str(e)[:100]})")
    if not DISCOVER:
        call({"done": stats}); print(stats)

asyncio.run(main())
