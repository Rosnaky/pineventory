import asyncio
import secrets
from collections import defaultdict
from typing import Optional

from fastapi import WebSocket, WebSocketDisconnect
from pydantic import BaseModel, TypeAdapter, ValidationError

from app.db.db_manager import DatabaseManager
from app.db.events import ChangeEvent, ChangeListener
from app.utils.logger import logger
from app.web.discord_api import DiscordApi, DiscordUnavailable, DiscordUser
from app.web.schemas import (
    AuditMsg, AuditOut, CheckoutMsg, CheckoutOut, ClientMsg, DeletedMsg, ItemMsg, ItemOut,
    LeftMsg, PingIn, PongMsg, Presence, PresenceMsg, ResyncMsg, UserOut, WelcomeMsg,
)

CURSOR_INTERVAL_S = 0.05
MEMBERSHIP_CHECK_S = 60
QUEUE_LIMIT = 5000

# Close codes the frontend treats as final instead of reconnecting
CLOSE_LOGGED_OUT = 4401
CLOSE_FORBIDDEN = 4403

client_msg = TypeAdapter(ClientMsg)


class Client:
    def __init__(self, ws: WebSocket, guild_id: int, user: DiscordUser):
        self.ws = ws
        self.guild_id = guild_id
        self.user = user
        self.presence = Presence(id=secrets.token_hex(8), user=UserOut.model_validate(user))
        self.cursor_moved = False
        self.queue: asyncio.Queue[str] = asyncio.Queue(QUEUE_LIMIT)
        self.stopped = asyncio.Event()
        self.close_code = 1000

    def send(self, text: str):
        try:
            self.queue.put_nowait(text)
        except asyncio.QueueFull:
            # Too slow to keep up. It will reconnect and load a fresh snapshot.
            self.stop(1013)

    def stop(self, code: int):
        if not self.stopped.is_set():
            self.close_code = code
            self.stopped.set()


class Hub:
    """Fans committed database changes and cursors out to everyone viewing a server."""

    def __init__(self, db: DatabaseManager, discord: DiscordApi, db_url: str):
        self._db = db
        self._discord = discord
        self._rooms: dict[int, set[Client]] = defaultdict(set)
        self._listener = ChangeListener(db_url, self._on_changes, self._on_listener_connect)
        self._tasks: list[asyncio.Task] = []

    async def start(self):
        await self._listener.start()
        self._tasks = [
            asyncio.create_task(self._flush_cursors()),
            asyncio.create_task(self._check_memberships()),
        ]

    async def stop(self):
        for room in list(self._rooms.values()):
            for client in room:
                client.stop(1012)
        for task in self._tasks:
            task.cancel()
        await asyncio.gather(*self._tasks, return_exceptions=True)
        await self._listener.stop()

    # ===== Connections =====

    async def serve(self, ws: WebSocket, guild_id: int, user: DiscordUser):
        client = Client(ws, guild_id, user)
        room = self._rooms[guild_id]
        client.send(WelcomeMsg(
            connection_id=client.presence.id, presence=[c.presence for c in room]
        ).model_dump_json())
        room.add(client)
        self._broadcast(guild_id, PresenceMsg(presence=client.presence), skip=client)

        tasks = [
            asyncio.create_task(self._read(client)),
            asyncio.create_task(self._write(client)),
            asyncio.create_task(client.stopped.wait()),
        ]
        try:
            await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
        finally:
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
            room.discard(client)
            if room:
                self._broadcast(guild_id, LeftMsg(id=client.presence.id))
            elif self._rooms.get(guild_id) is room:
                del self._rooms[guild_id]
            try:
                await ws.close(client.close_code)
            except (RuntimeError, WebSocketDisconnect):
                pass  # Already closed by the browser

    async def _read(self, client: Client):
        try:
            while True:
                try:
                    message = client_msg.validate_json(await client.ws.receive_text())
                except (ValidationError, KeyError):
                    client.stop(1008)
                    return
                if isinstance(message, PingIn):
                    client.send(PongMsg().model_dump_json())
                else:
                    client.presence.item_id = message.item_id
                    client.presence.column = message.column
                    client.cursor_moved = True
        except WebSocketDisconnect:
            pass

    async def _write(self, client: Client):
        while True:
            await client.ws.send_text(await client.queue.get())

    def _broadcast(self, guild_id: int, message: BaseModel, skip: Optional[Client] = None):
        room = self._rooms.get(guild_id)
        if not room:
            return
        text = message.model_dump_json()
        for client in room:
            if client is not skip:
                client.send(text)

    # ===== Background work =====

    async def _flush_cursors(self):
        # Sends only the latest position, however fast someone moves.
        while True:
            await asyncio.sleep(CURSOR_INTERVAL_S)
            for guild_id, room in self._rooms.items():
                for client in room:
                    if client.cursor_moved:
                        client.cursor_moved = False
                        self._broadcast(guild_id, PresenceMsg(presence=client.presence), skip=client)

    async def _check_memberships(self):
        while True:
            await asyncio.sleep(MEMBERSHIP_CHECK_S)
            for client in [c for room in self._rooms.values() for c in room]:
                try:
                    if not await self._discord.get_member(client.guild_id, client.user.id):
                        client.stop(CLOSE_FORBIDDEN)
                except DiscordUnavailable:
                    pass  # Don't disconnect people because Discord is down
                except Exception:
                    logger.exception("Membership check failed")

    # ===== Database changes =====

    def _on_listener_connect(self):
        for guild_id in list(self._rooms):
            self._broadcast(guild_id, ResyncMsg())

    async def _on_changes(self, events: list[ChangeEvent]):
        by_guild: dict[int, list[ChangeEvent]] = defaultdict(list)
        for event in events:
            if self._rooms.get(event.guild_id):
                by_guild[event.guild_id].append(event)

        for guild_id, guild_events in by_guild.items():
            try:
                messages = await self._load(guild_id, guild_events)
            except Exception:
                logger.exception("Could not load changes; asking clients to resync")
                messages = [ResyncMsg()]
            for message in messages:
                self._broadcast(guild_id, message)

    async def _load(self, guild_id: int, events: list[ChangeEvent]) -> list[BaseModel]:
        def changed(table: str) -> list[int]:
            return list({e.id for e in events if e.table == table and e.op != "delete"})

        items = await self._db.get_items_by_id(guild_id, changed("items"))
        checkouts = await self._db.get_checkouts_by_id(guild_id, changed("checkouts"))
        entries = await self._db.get_audit_entries_by_id(guild_id, changed("audit_log"))
        usernames = await self._db.get_usernames(
            [i.point_of_contact for i in items.values()]
            + [c.user_id for c in checkouts.values()]
            + [e.user_id for e in entries.values()]
        )

        def names(user_id: int) -> dict[str, str]:
            return {str(user_id): usernames[str(user_id)]}

        messages: list[BaseModel] = []
        for event in events:
            if event.op == "delete":
                kind = "item_deleted" if event.table == "items" else "checkout_deleted"
                messages.append(DeletedMsg(type=kind, id=event.id))
            # Popped so a row changed twice is sent once. A row that's missing was
            # deleted before we could load it, and its delete event follows.
            elif event.table == "items" and (item := items.pop(event.id, None)):
                messages.append(ItemMsg(item=ItemOut.model_validate(item), users=names(item.point_of_contact)))
            elif event.table == "checkouts" and (checkout := checkouts.pop(event.id, None)):
                messages.append(CheckoutMsg(
                    checkout=CheckoutOut.model_validate(checkout), users=names(checkout.user_id)
                ))
            elif event.table == "audit_log" and (entry := entries.pop(event.id, None)):
                messages.append(AuditMsg(entry=AuditOut.model_validate(entry), users=names(entry.user_id)))
        return messages
