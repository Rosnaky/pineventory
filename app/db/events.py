import asyncio
import inspect
import json
from dataclasses import dataclass
from typing import Any, Callable, Optional

import asyncpg

from app.utils.logger import logger

CHANNEL = "pineventory_changes"
MAX_BATCH = 500


@dataclass(frozen=True)
class ChangeEvent:
    table: str
    op: str
    id: int
    guild_id: int
    version: int


class ChangeListener:
    """Delivers committed database changes, reconnecting whenever the connection drops.

    `on_events` receives whatever has built up since it last finished, in commit order.
    `on_connect` runs after every (re)connect. Notifications sent while disconnected
    are lost, so callers should use it to refresh whatever state they keep.
    """

    def __init__(
        self,
        db_url: str,
        on_events: Callable[[list[ChangeEvent]], Any],
        on_connect: Optional[Callable[[], Any]] = None,
        keepalive_s: float = 30,
        max_backoff_s: float = 30,
    ):
        self._db_url = db_url
        self._on_events = on_events
        self._on_connect = on_connect
        self._keepalive_s = keepalive_s
        self._max_backoff_s = max_backoff_s
        self._queue: asyncio.Queue[ChangeEvent] = asyncio.Queue()
        self._tasks: list[asyncio.Task] = []
        self.connected = asyncio.Event()

    async def start(self):
        self._tasks = [
            asyncio.create_task(self._listen()),
            asyncio.create_task(self._dispatch()),
        ]

    async def stop(self):
        for task in self._tasks:
            task.cancel()
        await asyncio.gather(*self._tasks, return_exceptions=True)
        self._tasks = []

    def _receive(self, _conn, _pid, _channel, payload: str):
        try:
            self._queue.put_nowait(ChangeEvent(**json.loads(payload)))
        except (TypeError, ValueError):
            logger.exception("Ignoring malformed change notification")

    async def _dispatch(self):
        # A single consumer keeps events in commit order.
        while True:
            events = [await self._queue.get()]
            while not self._queue.empty() and len(events) < MAX_BATCH:
                events.append(self._queue.get_nowait())
            try:
                result = self._on_events(events)
                if inspect.isawaitable(result):
                    await result
            except Exception:
                logger.exception("Change event handler failed")

    async def _listen(self):
        backoff = 1.0
        while True:
            conn = None
            try:
                conn = await asyncpg.connect(self._db_url, timeout=10)
                lost = asyncio.Event()
                conn.add_termination_listener(lambda _c: lost.set())
                await conn.add_listener(CHANNEL, self._receive)
                backoff = 1.0
                self.connected.set()
                logger.info("Listening for database changes")

                if self._on_connect:
                    result = self._on_connect()
                    if inspect.isawaitable(result):
                        await result

                while not lost.is_set():
                    try:
                        await asyncio.wait_for(lost.wait(), self._keepalive_s)
                    except asyncio.TimeoutError:
                        # Detects connections that died without closing.
                        await conn.execute("SELECT 1", timeout=10)
                logger.warning("Database change listener disconnected")
            except asyncio.CancelledError:
                raise
            except Exception as e:
                logger.warning(f"Database change listener error: {type(e).__name__}: {e}")
            finally:
                self.connected.clear()
                if conn and not conn.is_closed():
                    conn.terminate()

            await asyncio.sleep(backoff)
            backoff = min(backoff * 2, self._max_backoff_s)
