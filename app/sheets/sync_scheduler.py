import asyncio
from typing import Awaitable, Callable

from app.utils.logger import logger


class SheetsSyncScheduler:
    """Coalesces bursts of changes into at most one sync per guild per interval."""

    def __init__(self, sync: Callable[[int], Awaitable[object]], interval_s: float = 5):
        self._sync = sync
        self._interval_s = interval_s
        self._dirty: set[int] = set()
        self._tasks: dict[int, asyncio.Task] = {}

    def request(self, guild_id: int):
        self._dirty.add(guild_id)
        if guild_id not in self._tasks:
            self._tasks[guild_id] = asyncio.create_task(self._run(guild_id))

    async def _run(self, guild_id: int):
        try:
            while guild_id in self._dirty:
                await asyncio.sleep(self._interval_s)
                self._dirty.discard(guild_id)
                try:
                    await self._sync(guild_id)
                except Exception:
                    logger.exception(f"Google Sheets sync failed for guild {guild_id}")
        finally:
            self._tasks.pop(guild_id, None)

    async def stop(self):
        tasks = list(self._tasks.values())
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
