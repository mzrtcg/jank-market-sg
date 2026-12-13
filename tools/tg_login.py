"""One-time login for the Telegram reader. Run this on YOUR computer, not here:

    pip install telethon
    python tg_login.py

It asks for the api_id / api_hash from https://my.telegram.org (API development tools), then your phone number and the
login code Telegram sends you. It prints a SESSION string and the list of groups/channels the account is in (with their ids).
The session string is a password for that Telegram account: put it in GitHub (Settings > Secrets > Actions > TG_SESSION),
never in chat or in the repo. Use a spare account that has joined the buy/sell groups, not your main one.
"""
from telethon.sync import TelegramClient
from telethon.sessions import StringSession

api_id = int(input("api_id: ").strip())
api_hash = input("api_hash: ").strip()
with TelegramClient(StringSession(), api_id, api_hash) as c:
    print("\n=== SESSION (secret - save as the TG_SESSION secret) ===\n" + c.session.save())
    print("\n=== groups / channels this account is in (id | name) ===")
    for d in c.iter_dialogs():
        if d.is_group or d.is_channel:
            print(f"{d.id} | {d.name}")
