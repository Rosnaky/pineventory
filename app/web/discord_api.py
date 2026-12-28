import asyncio
import time
from dataclasses import dataclass
from typing import Optional
from urllib.parse import urlencode

import aiohttp

from app.utils.logger import logger

API = "https://discord.com/api/v10"
MEMBER_CACHE_S = 300
# How long a known membership survives a Discord outage.
MEMBER_STALE_S = 3600


class DiscordUnavailable(Exception):
    pass


class LoginFailed(Exception):
    pass


@dataclass(frozen=True)
class DiscordUser:
    id: int
    username: str
    avatar_url: Optional[str] = None

    @classmethod
    def from_api(cls, data: dict) -> "DiscordUser":
        avatar = data.get("avatar")
        return cls(
            id=int(data["id"]),
            username=data["username"],
            avatar_url=f"https://cdn.discordapp.com/avatars/{data['id']}/{avatar}.png?size=64" if avatar else None,
        )


class DiscordApi:
    def __init__(self, bot_token: str, client_id: str, client_secret: str):
        self._bot_token = bot_token
        self._client_id = client_id
        self._client_secret = client_secret
        self._http: Optional[aiohttp.ClientSession] = None
        self._members: dict[tuple[int, int], tuple[float, Optional[DiscordUser]]] = {}
        self._locks: dict[tuple[int, int], asyncio.Lock] = {}

    async def start(self):
        self._http = aiohttp.ClientSession(timeout=aiohttp.ClientTimeout(total=10))

    async def close(self):
        if self._http:
            await self._http.close()

    def authorize_url(self, redirect_uri: str, state: str) -> str:
        return "https://discord.com/oauth2/authorize?" + urlencode({
            "client_id": self._client_id,
            "redirect_uri": redirect_uri,
            "response_type": "code",
            "scope": "identify",
            "state": state,
            "prompt": "none",
        })

    async def login(self, code: str, redirect_uri: str) -> DiscordUser:
        assert self._http
        try:
            async with self._http.post(f"{API}/oauth2/token", data={
                "grant_type": "authorization_code",
                "code": code,
                "redirect_uri": redirect_uri,
                "client_id": self._client_id,
                "client_secret": self._client_secret,
            }) as resp:
                if resp.status != 200:
                    raise LoginFailed(f"Token exchange returned {resp.status}")
                token = (await resp.json())["access_token"]

            async with self._http.get(
                f"{API}/users/@me", headers={"Authorization": f"Bearer {token}"}
            ) as resp:
                if resp.status != 200:
                    raise LoginFailed(f"User lookup returned {resp.status}")
                return DiscordUser.from_api(await resp.json())
        except (aiohttp.ClientError, asyncio.TimeoutError) as e:
            raise LoginFailed(str(e)) from e

    async def _bot_get(self, path: str, **params) -> tuple[int, object]:
        assert self._http
        try:
            async with self._http.get(
                API + path, params=params, headers={"Authorization": f"Bot {self._bot_token}"}
            ) as resp:
                if resp.status in (200, 403, 404):
                    return resp.status, await resp.json()
                raise DiscordUnavailable(f"Discord returned {resp.status}")
        except (aiohttp.ClientError, asyncio.TimeoutError) as e:
            raise DiscordUnavailable(str(e)) from e

    async def get_member(self, guild_id: int, user_id: int) -> Optional[DiscordUser]:
        """The member, or None if they (or the bot) aren't in the server."""
        key = (guild_id, user_id)
        async with self._locks.setdefault(key, asyncio.Lock()):
            cached = self._members.get(key)
            age = time.monotonic() - cached[0] if cached else float("inf")
            if cached and age < MEMBER_CACHE_S:
                return cached[1]

            try:
                status, data = await self._bot_get(f"/guilds/{guild_id}/members/{user_id}")
            except DiscordUnavailable:
                if cached and age < MEMBER_STALE_S:
                    logger.warning("Discord is unavailable; using cached membership")
                    return cached[1]
                raise

            member = DiscordUser.from_api(data["user"]) if status == 200 else None  # type: ignore
            self._members[key] = (time.monotonic(), member)
            return member

    async def search_members(self, guild_id: int, query: str) -> list[DiscordUser]:
        if query:
            status, data = await self._bot_get(
                f"/guilds/{guild_id}/members/search", query=query, limit=25
            )
        else:
            status, data = await self._bot_get(f"/guilds/{guild_id}/members", limit=100)
        if status != 200:
            raise DiscordUnavailable(f"Member list returned {status}")
        return [
            DiscordUser.from_api(member["user"])
            for member in data  # type: ignore
            if not member["user"].get("bot")
        ]
