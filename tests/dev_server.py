"""The web app with a fake Discord, for UI work and browser tests. Never use in production.

    make dev-api      then, in another terminal:  make dev-web
"""
import asyncio
import os
import sys
from urllib.parse import urlencode, urlparse

import uvicorn
from fastapi import Request
from fastapi.responses import HTMLResponse
from starlette.routing import Route

from app.db.db_manager import DatabaseManager
from app.db.migrations.migrate import MigrationManager
from app.db.models import CheckoutRequest, CreateItemRequest, Subteam
from app.web.discord_api import DiscordUser
from app.web.main import create_app
from tests.fake_discord import FakeDiscord

DB_URL = os.getenv("DEV_DB_URL", "postgresql://test:test@localhost:5433/pineventory_test")
PORT = int(os.getenv("WEB_PORT", "8080"))
BASE_URL = os.getenv("WEB_BASE_URL", "http://localhost:5173")
ITEM_COUNT = int(os.getenv("DEV_ITEMS", "40"))

GUILD = 1100000000000000001
USERS = [DiscordUser(900000000000000001 + i, name) for i, name in enumerate(["alice", "bob", "carol"])]
NAMES = ["Brushless motor", "ESC 40A", "LiPo battery", "Carbon tube", "GPS module", "Servo", "Telemetry radio", "M3 bolts"]
PLACES = ["Bay 1", "Bay 2", "Lab shelf", "Machine shop"]


class DevDiscord(FakeDiscord):
    def authorize_url(self, redirect_uri: str, state: str) -> str:
        return "/dev/login?" + urlencode({"state": state})


async def choose_user(request: Request):
    links = "".join(
        f'<p><a href="/auth/callback?{urlencode({"state": request.query_params["state"], "code": u.id})}">{u.username}</a></p>'
        for u in USERS
    )
    return HTMLResponse(f"<h1>Log in as</h1>{links}")


async def seed():
    await MigrationManager(DB_URL).run_migrations()
    db = DatabaseManager(DB_URL)
    await db.connect()
    await db.pool.execute(
        "TRUNCATE audit_log, checkouts, items, guild_permissions, guild_settings, users RESTART IDENTITY CASCADE"
    )
    await db.upsert_guild_settings(GUILD, "Dev Team")
    for user in USERS:
        await db.ensure_user_exists(user.id, user.username)
    subteams = list(Subteam)
    for start in range(0, ITEM_COUNT, 500):
        await db.batch_items(GUILD, [
            CreateItemRequest(
                item_name=f"{NAMES[i % len(NAMES)]} {i + 1}", quantity=i % 12 + 1,
                location=PLACES[i % len(PLACES)], subteam=subteams[i % len(subteams)],
                point_of_contact=USERS[i % len(USERS)].id, purchase_order=f"PO-{1000 + i}",
            )
            for i in range(start, min(start + 500, ITEM_COUNT))
        ], [], USERS[0].id)
    if ITEM_COUNT:
        await db.checkout_item(CheckoutRequest(item_id=2, quantity=1, notes="Flight test"), GUILD, USERS[1].id)
    await db.close()


if __name__ == "__main__":
    # Seeding wipes the database, so only ever run against a local throwaway one.
    target = urlparse(DB_URL)
    if target.hostname not in ("localhost", "127.0.0.1") or "_test" not in target.path:
        sys.exit("DEV_DB_URL must be a local database with _test in its name")
    asyncio.run(seed())
    app = create_app(DB_URL, DevDiscord({GUILD: USERS}, USERS[0].id), "dev" * 12, BASE_URL)
    app.router.routes.insert(0, Route("/dev/login", choose_user))
    uvicorn.run(app, host="127.0.0.1", port=PORT, log_level="warning", ws_max_size=4096, timeout_graceful_shutdown=5)
