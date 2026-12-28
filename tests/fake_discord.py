from typing import Optional

from app.web.discord_api import DiscordUnavailable, DiscordUser, LoginFailed


class FakeDiscord:
    """Stands in for DiscordApi. Logging in with a user's id as the code signs them in."""

    def __init__(self, guilds: dict[int, list[DiscordUser]], login_as: int):
        self.guilds = guilds
        self.login_as = login_as
        self.down = False

    async def start(self): ...

    async def close(self): ...

    def authorize_url(self, redirect_uri: str, state: str) -> str:
        return f"{redirect_uri}?state={state}&code={self.login_as}"

    async def login(self, code: str, redirect_uri: str) -> DiscordUser:
        for members in self.guilds.values():
            for member in members:
                if str(member.id) == code:
                    return member
        raise LoginFailed("unknown user")

    async def get_member(self, guild_id: int, user_id: int) -> Optional[DiscordUser]:
        if self.down:
            raise DiscordUnavailable()
        return next((m for m in self.guilds.get(guild_id, []) if m.id == user_id), None)

    async def search_members(self, guild_id: int, query: str) -> list[DiscordUser]:
        return [m for m in self.guilds.get(guild_id, []) if m.username.startswith(query)]
