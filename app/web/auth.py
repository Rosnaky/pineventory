import re
import secrets
from typing import Annotated, Optional

from fastapi import APIRouter, Depends, HTTPException, Path, Request
from fastapi.responses import RedirectResponse
from starlette.requests import HTTPConnection

from app.utils.logger import logger
from app.web.discord_api import DiscordUnavailable, DiscordUser, LoginFailed
from app.web.schemas import MAX_BIGINT

router = APIRouter(prefix="/auth", include_in_schema=False)

GuildId = Annotated[int, Path(ge=0, le=MAX_BIGINT)]


def session_user_id(conn: HTTPConnection) -> Optional[int]:
    user_id = conn.session.get("user_id")
    return int(user_id) if user_id else None


def same_origin(conn: HTTPConnection) -> bool:
    return conn.headers.get("origin") == conn.app.state.base_url


async def require_same_origin(request: Request):
    if request.method not in ("GET", "HEAD") and not same_origin(request):
        raise HTTPException(403, "Cross-site request blocked")


async def current_user_id(request: Request) -> int:
    user_id = session_user_id(request)
    if user_id is None:
        raise HTTPException(401, "Log in to continue")
    return user_id


async def current_member(
    request: Request, guild_id: GuildId, user_id: Annotated[int, Depends(current_user_id)]
) -> DiscordUser:
    try:
        member = await request.app.state.discord.get_member(guild_id, user_id)
    except DiscordUnavailable:
        raise HTTPException(503, "Can't reach Discord to check your access. Try again soon.")
    if not member:
        raise HTTPException(403, "You don't have access to this server")
    return member


Member = Annotated[DiscordUser, Depends(current_member)]


def _redirect_uri(request: Request) -> str:
    return f"{request.app.state.base_url}/auth/callback"


@router.get("/login")
async def login(request: Request, next: str = "/"):
    state = secrets.token_urlsafe(24)
    request.session["oauth_state"] = state
    # Only paths this app owns, so the link can't redirect to another site.
    request.session["next"] = next if re.fullmatch(r"/g/\d{1,20}", next) else "/"
    return RedirectResponse(request.app.state.discord.authorize_url(_redirect_uri(request), state))


@router.get("/callback")
async def callback(request: Request, state: str = "", code: str = ""):
    expected = request.session.pop("oauth_state", None)
    next_path = request.session.pop("next", "/")
    if not code or not expected or not secrets.compare_digest(state.encode(), expected.encode()):
        return RedirectResponse("/?login=failed")
    try:
        user = await request.app.state.discord.login(code, _redirect_uri(request))
    except LoginFailed as e:
        logger.warning(f"Discord login failed: {e}")
        return RedirectResponse("/?login=failed")

    await request.app.state.db.ensure_user_exists(user.id, user.username)
    request.session.clear()
    request.session.update(
        user_id=str(user.id), username=user.username, avatar_url=user.avatar_url
    )
    return RedirectResponse(next_path)


@router.post("/logout", dependencies=[Depends(require_same_origin)], status_code=204)
async def logout(request: Request):
    request.session.clear()
