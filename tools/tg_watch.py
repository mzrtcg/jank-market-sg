"""Runs the Telegram group reader and, on the same connection, watches one group for a limited product drop, so the owner bot can
message the owner. One connection on purpose: the same Telegram session in two places at once gets revoked.
It only reads. What to watch comes from the dropalert edge function, not from this public file, and nothing about the watched
group, its people or its messages is printed here (run logs of a public repo are public). With nothing to watch it is just the reader."""
import asyncio, os, re, time
from datetime import datetime, timedelta, timezone
from telethon import TelegramClient
from telethon.sessions import StringSession
import tg_reader as reader

RUN_MINUTES = 340          # a GitHub job can last 6 hours; the next scheduled one takes over
READ_EVERY = 3 * 3600      # the reader keeps its old 3-hour rhythm
CHECK_EVERY = 15
THIRTY = re.compile(r"30\s*th|30\s*周年|thirtieth|30\s*anniv|celebration", re.I)
MSRP = re.compile(r"msrp|\brrp\b|\bsrp\b|retail price|at retail|at cost", re.I)
PRODUCT = re.compile(r"\betb|elite trainer|booster|\bbox|bundle|\bpacks?\b|\btins?\b|collection|premium|\bupc\b|display|blister|product|slot|pre-?order|stock|drop", re.I)

def config():
    try: return reader.call_fn("dropalert", {"config": True}).get("config")
    except Exception as e: print(f"(watch settings unavailable: {type(e).__name__})"); return None

CFG = config()
STATE = {"ent": None, "last": 0, "poster": None, "at": 0.0, "fails": 0}

def active():
    return bool(CFG) and datetime.now(timezone.utc) < datetime.fromisoformat(CFG["until"])

def alert(key, head, text="", link="", strong=False):
    r = reader.call_fn("dropalert", {"alert": {"key": key, "head": head, "text": text, "link": link, "strong": strong}})
    if r.get("sent"): print("alert sent to the owner")

def name_of(s):
    return " ".join(x for x in (getattr(s, k, None) for k in ("first_name", "last_name", "username", "title")) if x)

def grade(text, poster, in_topic, photo):
    """'strong' rings three times, 'weak' once, None is ignored. Leans towards telling over missing."""
    thirty, msrp, product = bool(THIRTY.search(text)), bool(MSRP.search(text)), bool(PRODUCT.search(text))
    if (thirty and msrp) or (poster and (thirty or msrp)): return "strong"
    if (thirty and (product or in_topic)) or (poster and (product or (in_topic and (photo or text)))): return "weak"
    return None

def link_of(m):
    base = f"https://t.me/c/{str(CFG['chat'])[4:]}"
    return f"{base}/{reader.topic_of(m)}/{m.id}" if getattr(STATE["ent"], "forum", False) else f"{base}/{m.id}"

async def start(tg):
    ent = await tg.get_entity(CFG["chat"])
    STATE["ent"] = ent
    linked = await tg.get_messages(ent, ids=CFG["msg"])
    sender = await linked.get_sender() if linked else None
    STATE["poster"] = getattr(linked, "sender_id", None) if linked else None
    # look back two hours, so nothing posted between two runs is missed (the function never repeats an alert)
    cutoff, first = datetime.now(timezone.utc) - timedelta(hours=2), None
    async for m in tg.iter_messages(ent, limit=400):
        if first is None: STATE["last"] = m.id
        first = first or m
        if m.date < cutoff: break
        STATE["last"] = m.id - 1
    tops = await reader.topics_of(tg, ent)
    until = datetime.fromisoformat(CFG["until"]).strftime("%d %b")
    seen = f"The post you linked is from {name_of(sender) or 'unknown'}: {(linked.message or '(no text)')[:250]}" if linked else "I couldn't open the post you linked."
    alert(f"watching:{CFG['until']}", f"✅ Test: I'm now watching {getattr(ent, 'title', 'the group')} until {until}" + (f" (topic: {tops.get(CFG['topic'], 'unnamed')})." if tops else "."),
          seen + "\n\nI only read. Set this chat to a loud sound so a real alert wakes you.")
    print("watching")

async def check(tg):
    if not active() or time.time() - STATE["at"] < CHECK_EVERY: return
    STATE["at"] = time.time()
    try:
        if STATE["ent"] is None: await start(tg)
        async for m in tg.iter_messages(STATE["ent"], min_id=STATE["last"], reverse=True, limit=400):
            if not m.out:
                sender = await m.get_sender()
                poster = CFG["who"].lower() in name_of(sender).lower() or (STATE["poster"] is not None and m.sender_id == STATE["poster"])
                g = grade(m.message or "", poster, reader.topic_of(m) == CFG["topic"], bool(m.photo))
                if g:
                    head = ("🚨 30th drop? " if g == "strong" else "👀 Maybe the 30th drop: ") + (name_of(sender) or "someone") + " posted"
                    alert(f"m:{m.grouped_id or m.id}:{g}", head, (m.message or "(photo, no text)")[:600], link_of(m), g == "strong")
            STATE["last"] = m.id
        STATE["fails"] = 0
    except Exception as e:
        STATE["fails"] += 1
        print(f"(watch check failed: {type(e).__name__})")
        if STATE["fails"] == 8:
            try: alert(f"broken:{datetime.now(timezone.utc):%Y-%m-%d}", "⚠️ The 30th drop watch can't read the group right now. Don't count on it: check the group yourself.", strong=True)
            except Exception: pass

async def read():
    try:
        if not reader.switched_off(): await reader.main()
    except (Exception, SystemExit) as e:
        print(f"(reader run failed: {type(e).__name__}: {str(e)[:100]})")

async def main():
    if reader.DISCOVER or not active():
        # plain reader, at its old pace of every 3 hours
        if os.environ.get("GITHUB_EVENT_NAME") == "schedule" and datetime.now(timezone.utc).hour % 3: return
        if reader.switched_off(): print("Telegram reader is switched off in the control room - nothing read"); return
        await reader.main(); return
    async with TelegramClient(StringSession(os.environ["TG_SESSION"]), int(os.environ["TG_API_ID"]), os.environ["TG_API_HASH"]) as tg:
        await tg.get_dialogs()
        reader.SHARED, reader.TICK = tg, lambda: check(tg)
        end, next_read = time.time() + RUN_MINUTES * 60, 0.0
        while time.time() < end and active():
            await check(tg)
            if time.time() >= next_read:
                next_read = time.time() + READ_EVERY
                await read()
            await asyncio.sleep(5)

if __name__ == "__main__":
    asyncio.run(main())
