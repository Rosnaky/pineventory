import asyncio
import json
import socket

import aiohttp
import pytest
import uvicorn

from app.db.models import UpdateItemRequest
from app.web import realtime
from app.web.discord_api import DiscordApi, DiscordUnavailable, DiscordUser
from app.web.main import create_app
from tests.conftest import TEST_DB_URL
from tests.fake_discord import FakeDiscord

GUILD, OTHER_GUILD = 1100000000000000001, 1100000000000000002
ALICE = DiscordUser(900000000000000001, "alice")
BOB = DiscordUser(900000000000000002, "bob")
MALLORY = DiscordUser(900000000000000003, "mallory")
API = f"/api/guilds/{GUILD}"


def item_body(**overrides):
    return {
        "item_name": "Motor", "quantity": 10, "location": "Lab", "subteam": "mechanical",
        "point_of_contact": str(ALICE.id), "purchase_order": "PO 1", **overrides,
    }


class Server:
    def __init__(self, url, discord, app, frontend):
        self.url, self.discord, self.app, self.frontend = url, discord, app, frontend
        self.sessions = []

    async def client(self, user=None) -> aiohttp.ClientSession:
        session = aiohttp.ClientSession(
            self.url, headers={"Origin": self.url}, cookie_jar=aiohttp.CookieJar(unsafe=True)
        )
        self.sessions.append(session)
        if user:
            self.discord.login_as = user.id
            async with session.get("/auth/login") as resp:
                assert resp.status == 200, await resp.text()
        return session


@pytest.fixture
async def server(db, tmp_path):
    (tmp_path / "assets").mkdir()
    (tmp_path / "index.html").write_text("<title>app</title>")
    await db.upsert_guild_settings(GUILD, "Team")
    await db.upsert_guild_settings(OTHER_GUILD, "Other")

    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]
    url = f"http://127.0.0.1:{port}"
    discord = FakeDiscord({GUILD: [ALICE, BOB], OTHER_GUILD: [MALLORY]}, ALICE.id)
    app = create_app(TEST_DB_URL, discord, "s" * 32, url, frontend_dir=tmp_path)
    uv = uvicorn.Server(uvicorn.Config(app, port=port, log_level="warning"))
    task = asyncio.create_task(uv.serve())
    while not uv.started:
        await asyncio.sleep(0.01)
    await app.state.hub._listener.connected.wait()
    running = Server(url, discord, app, tmp_path)
    yield running
    for session in running.sessions:
        await session.close()
    uv.should_exit = True
    await task


async def receive(ws, wanted, timeout=3):
    """The next message of the wanted type."""
    async with asyncio.timeout(timeout):
        while True:
            message = json.loads(await ws.receive_str())
            if message["type"] == wanted:
                return message


# ===== Access =====

async def test_requires_login(server):
    client = await server.client()
    assert (await client.get("/api/me")).status == 401
    assert (await client.get(f"{API}/snapshot")).status == 401


async def test_me_lists_only_your_servers(server):
    client = await server.client(ALICE)
    me = await (await client.get("/api/me")).json()
    assert me["user"] == {"id": str(ALICE.id), "username": "alice", "avatar_url": None}
    assert me["guilds"] == [{"id": str(GUILD), "name": "Team", "sheet_url": None}]


async def test_other_servers_are_off_limits(server):
    alice, mallory = await server.client(ALICE), await server.client(MALLORY)
    item = await (await alice.post(f"{API}/items", json=item_body())).json()

    assert (await mallory.get(f"{API}/snapshot")).status == 403
    assert (await mallory.get(f"{API}/audit")).status == 403
    assert (await mallory.get(f"{API}/members")).status == 403
    assert (await mallory.patch(f"{API}/items/{item['id']}", json={"location": "x"})).status == 403

    # Going through her own server must not reach the item either
    own = f"/api/guilds/{OTHER_GUILD}"
    assert (await mallory.patch(f"{own}/items/{item['id']}", json={"location": "x"})).status == 404
    assert (await mallory.delete(f"{own}/items/{item['id']}")).status == 404
    checkout = await mallory.post(f"{own}/checkouts", json={"item_id": item["id"], "quantity": 1})
    assert checkout.status == 404


async def test_cross_site_writes_are_blocked(server):
    client = await server.client(ALICE)
    for origin in ("https://evil.example", ""):
        resp = await client.post(f"{API}/items", json=item_body(), headers={"Origin": origin})
        assert resp.status == 403


async def test_login_rejects_forged_state(server):
    client = await server.client()
    resp = await client.get(f"/auth/callback?state=forged&code={ALICE.id}")
    assert resp.url.query["login"] == "failed"
    assert (await client.get("/api/me")).status == 401


@pytest.mark.parametrize("target,expected", [
    (f"/g/{GUILD}", f"/g/{GUILD}"), ("https://evil.example", "/"), ("//evil.example", "/"),
])
async def test_login_only_redirects_within_the_app(server, target, expected):
    client = await server.client()
    resp = await client.get("/auth/login", params={"next": target})
    assert str(resp.url) == server.url + expected


async def test_logout(server):
    client = await server.client(ALICE)
    assert (await client.post("/auth/logout")).status == 204
    assert (await client.get("/api/me")).status == 401


# ===== Items =====

async def test_item_lifecycle(server):
    client = await server.client(ALICE)
    created = await client.post(f"{API}/items", json=item_body())
    assert created.status == 201
    item = await created.json()
    assert item["point_of_contact"] == str(ALICE.id)

    patched = await (await client.patch(f"{API}/items/{item['id']}", json={"location": "Bay"})).json()
    assert (patched["location"], patched["item_name"]) == ("Bay", "Motor")
    assert patched["version"] > item["version"]

    snapshot = await (await client.get(f"{API}/snapshot")).json()
    assert [i["id"] for i in snapshot["items"]] == [item["id"]]
    assert snapshot["users"] == {str(ALICE.id): "alice"}

    assert (await client.delete(f"{API}/items/{item['id']}")).status == 204
    assert (await client.patch(f"{API}/items/{item['id']}", json={"location": "x"})).status == 404

    audit = await (await client.get(f"{API}/audit")).json()
    assert [e["action"] for e in audit["entries"]] == ["delete_item", "edit_item", "add_item"]


@pytest.mark.parametrize("changes,status", [
    ({"item_name": "  "}, 422),
    ({"item_name": None}, 422),
    ({"item_name": "a\x00b"}, 422),
    ({"quantity_total": -1}, 422),
    ({"quantity_total": 2**40}, 422),
    ({"subteam": "marketing"}, 422),
    ({"quantity_available": 3}, 422),
    ({"guild_id": 1}, 422),
    ({"point_of_contact": str(MALLORY.id)}, 422),
])
async def test_invalid_changes_are_rejected(server, changes, status):
    client = await server.client(ALICE)
    item = await (await client.post(f"{API}/items", json=item_body())).json()
    assert (await client.patch(f"{API}/items/{item['id']}", json=changes)).status == status
    snapshot = await (await client.get(f"{API}/snapshot")).json()
    assert snapshot["items"] == [item]


async def test_every_field_can_be_changed(server):
    client = await server.client(ALICE)
    item = await (await client.post(f"{API}/items", json=item_body())).json()
    changes = {
        "item_name": "Prop", "quantity_total": 3, "location": "Bay", "subteam": "embedded flight software",
        "point_of_contact": str(BOB.id), "purchase_order": "PO 2", "description": "Spare",
    }
    for field, value in changes.items():
        resp = await client.patch(f"{API}/items/{item['id']}", json={field: value})
        assert resp.status == 200, await resp.text()
        assert (await resp.json())[field] == value


async def test_batch(server):
    client = await server.client(ALICE)
    item = await (await client.post(f"{API}/items", json=item_body())).json()
    body = {
        "create": [item_body(item_name="Prop", point_of_contact=str(BOB.id))],
        "update": [{"id": item["id"], "changes": {"location": "Bay"}}],
    }
    result = await (await client.post(f"{API}/items/batch", json=body)).json()
    assert [(i["item_name"], i["location"]) for i in result] == [("Prop", "Lab"), ("Motor", "Bay")]

    body["update"].append({"id": 999999, "changes": {"location": "Bay"}})
    assert (await client.post(f"{API}/items/batch", json=body)).status == 404
    assert len((await (await client.get(f"{API}/snapshot")).json())["items"]) == 2


async def test_checkout_and_return(server):
    client = await server.client(BOB)
    item = await (await client.post(f"{API}/items", json=item_body(quantity=2))).json()
    body = {"item_id": item["id"], "quantity": 2, "expected_return_date": "2099-01-01T00:00:00Z"}
    checkout = await (await client.post(f"{API}/checkouts", json=body)).json()
    assert checkout["user_id"] == str(BOB.id)

    assert (await client.post(f"{API}/checkouts", json=body)).status == 409
    assert (await client.delete(f"{API}/items/{item['id']}")).status == 409
    assert (await client.patch(f"{API}/items/{item['id']}", json={"quantity_total": 1})).status == 409

    assert (await client.post(f"{API}/checkouts/{checkout['id']}/return")).status == 204
    assert (await client.post(f"{API}/checkouts/{checkout['id']}/return")).status == 409


async def test_discord_outage_is_reported(server):
    client = await server.client(ALICE)
    server.discord.down = True
    assert (await client.get(f"{API}/snapshot")).status == 503


# ===== Live updates =====

async def test_changes_from_any_process_reach_everyone(server, db):
    alice, bob = await server.client(ALICE), await server.client(BOB)
    async with alice.ws_connect(f"/ws/{GUILD}") as a, bob.ws_connect(f"/ws/{GUILD}") as b:
        await receive(a, "welcome")
        await receive(b, "welcome")
        item = await (await alice.post(f"{API}/items", json=item_body())).json()
        for ws in (a, b):
            message = await receive(ws, "item")
            assert message["item"] == item
            assert message["users"] == {str(ALICE.id): "alice"}

        # `db` is a separate connection pool, like the Discord bot's
        await db.update_item(GUILD, item["id"], UpdateItemRequest(location="Bay"), ALICE.id)
        assert (await receive(b, "item"))["item"]["location"] == "Bay"
        assert (await receive(b, "audit"))["entry"]["action"] == "edit_item"

        checkout = await (await bob.post(f"{API}/checkouts", json={"item_id": item["id"], "quantity": 1})).json()
        assert (await receive(a, "checkout"))["checkout"]["id"] == checkout["id"]
        await bob.post(f"{API}/checkouts/{checkout['id']}/return")
        assert (await receive(a, "checkout"))["checkout"]["returned_at"]

        await alice.delete(f"{API}/items/{item['id']}")
        assert (await receive(b, "item_deleted"))["id"] == item["id"]


async def test_updates_stay_within_a_server(server):
    alice, mallory = await server.client(ALICE), await server.client(MALLORY)
    async with mallory.ws_connect(f"/ws/{OTHER_GUILD}") as ws:
        await receive(ws, "welcome")
        await alice.post(f"{API}/items", json=item_body())
        with pytest.raises(TimeoutError):
            await receive(ws, "item", timeout=0.4)


async def test_presence(server):
    alice, bob = await server.client(ALICE), await server.client(BOB)
    async with alice.ws_connect(f"/ws/{GUILD}") as a:
        assert (await receive(a, "welcome"))["presence"] == []
        async with bob.ws_connect(f"/ws/{GUILD}") as b:
            assert (await receive(b, "welcome"))["presence"][0]["user"]["username"] == "alice"
            joined = (await receive(a, "presence"))["presence"]
            await b.send_json({"type": "cursor", "item_id": 5, "column": "location"})
            moved = (await receive(a, "presence"))["presence"]
            assert (moved["id"], moved["item_id"], moved["column"]) == (joined["id"], 5, "location")
        assert (await receive(a, "left"))["id"] == joined["id"]


async def test_socket_access(server):
    anonymous, mallory, alice = (
        await server.client(), await server.client(MALLORY), await server.client(ALICE)
    )
    for client, code in ((anonymous, 4401), (mallory, 4403)):
        async with client.ws_connect(f"/ws/{GUILD}") as ws:
            await ws.receive()
            assert ws.close_code == code
    with pytest.raises(aiohttp.WSServerHandshakeError):
        await alice.ws_connect(f"/ws/{GUILD}", headers={"Origin": "https://evil.example"})


async def test_removed_member_is_disconnected(server, monkeypatch):
    alice = await server.client(ALICE)
    async with alice.ws_connect(f"/ws/{GUILD}") as ws:
        await receive(ws, "welcome")
        monkeypatch.setattr(realtime, "MEMBERSHIP_CHECK_S", 0.05)
        hub = server.app.state.hub
        task = asyncio.create_task(hub._check_memberships())
        server.discord.guilds[GUILD] = [BOB]
        try:
            async with asyncio.timeout(3):
                while not ws.closed:
                    await ws.receive()
        finally:
            task.cancel()
        assert ws.close_code == 4403


async def test_resync_after_database_connection_loss(server, db):
    alice = await server.client(ALICE)
    async with alice.ws_connect(f"/ws/{GUILD}") as ws:
        await receive(ws, "welcome")
        await db.pool.execute("""
            SELECT pg_terminate_backend(pid) FROM pg_stat_activity
            WHERE query LIKE 'LISTEN%' AND datname = current_database()
        """)
        await receive(ws, "resync", timeout=5)
        await alice.post(f"{API}/items", json=item_body())
        await receive(ws, "item")


# ===== App shell =====

async def test_health_and_frontend(server):
    client = await server.client()
    assert (await client.get("/health")).status == 200
    page = await client.get(f"/g/{GUILD}")
    assert "<title>app</title>" in await page.text()
    assert "frame-ancestors 'none'" in page.headers["Content-Security-Policy"]
    assert (await client.get("/api/nope")).status == 404
    (server.frontend.parent / "secret.txt").write_text("secret")
    assert "secret" not in await (await client.get("/%2e%2e/secret.txt")).text()


# ===== Discord client =====

async def test_membership_cache_survives_an_outage(monkeypatch):
    api = DiscordApi("t", "c", "s")
    calls = []

    async def respond(path, **_):
        calls.append(path)
        if len(calls) > 1:
            raise DiscordUnavailable()
        return 200, {"user": {"id": str(ALICE.id), "username": "alice"}}

    monkeypatch.setattr(api, "_bot_get", respond)
    assert await api.get_member(GUILD, ALICE.id) == ALICE
    assert await api.get_member(GUILD, ALICE.id) == ALICE
    assert len(calls) == 1

    fetched, member = api._members[(GUILD, ALICE.id)]
    api._members[(GUILD, ALICE.id)] = (fetched - 400, member)
    assert await api.get_member(GUILD, ALICE.id) == ALICE
    api._members[(GUILD, ALICE.id)] = (fetched - 4000, member)
    with pytest.raises(DiscordUnavailable):
        await api.get_member(GUILD, ALICE.id)
