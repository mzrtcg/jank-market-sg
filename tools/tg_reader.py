"""Reads the Singapore Pokemon buy/sell Telegram groups with a spare Telegram account and sends each new photo post to the
tgphoto edge function, which reads the photo with AI and lists the cards (see supabase/functions/tgphoto).
Runs on GitHub Actions every few hours (.github/workflows/tg-reader.yml). Needs these secrets/variables:
  TG_API_ID, TG_API_HASH, TG_SESSION (secrets), INGEST_TOKEN (secret), TG_GROUPS (variable: comma-separated group ids).
It only reads. It never posts, joins, reacts or marks anything as read."""
import asyncio, base64, io, json, os, sys, time, urllib.request
from datetime import datetime, timedelta, timezone
from telethon import TelegramClient
from telethon.sessions import StringSession
from PIL import Image

SB = os.environ.get("SUPABASE_URL", "https://zxbnbssnxctzyghhwjxx.supabase.co").rstrip("/")
TOKEN = os.environ["INGEST_TOKEN"]
# fail with a plain message that never echoes a secret's value (run logs of a public repo are public)
for _k in ("TG_API_ID", "TG_API_HASH", "TG_SESSION", "TG_GROUPS"):
    if not os.environ.get(_k, "").strip(): sys.exit(f"{_k} is not set")
if not os.environ["TG_API_ID"].strip().isdigit(): sys.exit("TG_API_ID must be the number from my.telegram.org (digits only) - check the secrets weren't entered in the wrong boxes")
GROUPS = [int(x) for x in os.environ["TG_GROUPS"].replace("\n", ",").split(",") if x.strip()]
LOOKBACK = timedelta(hours=int(os.environ.get("LOOKBACK_HOURS", "72")))   # only posts this recent are looked at
DEAD_AFTER = timedelta(days=14)                                         # a group with nothing newer than this is skipped
MAX_POSTS = int(os.environ.get("MAX_POSTS", "30"))                      # AI reads per run (cost cap), newest first

def call(body, timeout=170):
    req = urllib.request.Request(f"{SB}/functions/v1/tgphoto", data=json.dumps(body).encode(), method="POST",
                                 headers={"content-type": "application/json", "x-run-token": TOKEN})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read())

def shrink(raw):
    im = Image.open(io.BytesIO(raw)).convert("RGB")
    im.thumbnail((1600, 1600))
    out = io.BytesIO(); im.save(out, "JPEG", quality=85)
    return base64.b64encode(out.getvalue()).decode()

async def main():
    cutoff = datetime.now(timezone.utc) - LOOKBACK
    stats = dict(groups=0, new=0, listed=0, errors=0)
    async with TelegramClient(StringSession(os.environ["TG_SESSION"]), int(os.environ["TG_API_ID"]), os.environ["TG_API_HASH"]) as tg:
        await tg.get_dialogs()          # fills the cache so group ids resolve
        posts = []                      # (date, chat_id, title, msg_id, username, caption, [messages])
        for gid in GROUPS:
            try:
                ent = await tg.get_entity(gid)
                title = getattr(ent, "title", str(gid)); broadcast = bool(getattr(ent, "broadcast", False))
                chan_user = getattr(ent, "username", None)
                msgs = [m async for m in tg.iter_messages(ent, limit=120)]
            except Exception as e:
                print(f"skip {gid}: {e}"); stats["errors"] += 1; continue
            if not msgs or datetime.now(timezone.utc) - msgs[0].date > DEAD_AFTER:
                print(f"dead/empty: {title}"); continue
            stats["groups"] += 1
            albums = {}
            for m in msgs:
                if m.date < cutoff or not m.photo or m.out: continue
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
        posts.sort(key=lambda p: p[0], reverse=True)
        fresh = call({"check": [{"c": p[1], "m": p[3]} for p in posts]})["fresh"] if posts else []
        want = {(f["c"], f["m"]) for f in fresh}
        todo = [p for p in posts if (p[1], p[3]) in want][:MAX_POSTS]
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
    call({"done": stats})
    print(stats)

asyncio.run(main())
