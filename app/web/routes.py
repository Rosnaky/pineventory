import asyncio
from typing import Annotated, Iterable

from fastapi import APIRouter, Depends, HTTPException, Query, Request, WebSocket

from app.db.db_manager import DatabaseManager
from app.db.models import GuildSettings
from app.web.auth import (
    GuildId, Member, current_member, current_user_id, require_same_origin, same_origin, session_user_id,
)
from app.web.discord_api import DiscordUnavailable, DiscordUser
from app.web.realtime import CLOSE_FORBIDDEN, CLOSE_LOGGED_OUT
from app.web.schemas import (
    AuditOut, AuditPageOut, BatchIn, CheckoutIn, CheckoutOut, GuildOut, ItemCreateIn, ItemOut,
    ItemPatchIn, MeOut, SnapshotOut, UserOut,
)

router = APIRouter(prefix="/api", dependencies=[Depends(require_same_origin)])
ws_router = APIRouter()


def get_db(request: Request) -> DatabaseManager:
    return request.app.state.db


Db = Annotated[DatabaseManager, Depends(get_db)]


async def _record_users(request: Request, db: DatabaseManager, guild_id: int, user_ids: Iterable[int]):
    """Points of contact must be members. Saves them so items can reference them."""
    for user_id in set(user_ids):
        try:
            member = await request.app.state.discord.get_member(guild_id, user_id)
        except DiscordUnavailable:
            if await db.get_user(user_id):
                continue
            raise HTTPException(503, "Can't reach Discord to look up that person. Try again soon.")
        if not member:
            raise HTTPException(422, "The point of contact isn't a member of this server")
        await db.ensure_user_exists(member.id, member.username)


@router.get("/me")
async def me(request: Request, db: Db, user_id: Annotated[int, Depends(current_user_id)]) -> MeOut:
    discord = request.app.state.discord

    async def visible(guild: GuildSettings) -> bool:
        try:
            return bool(await discord.get_member(guild.guild_id, user_id))
        except DiscordUnavailable:
            return False

    guilds = await db.get_all_guild_settings()
    access = await asyncio.gather(*[visible(guild) for guild in guilds])
    return MeOut(
        user=UserOut(
            id=user_id,
            username=request.session["username"],
            avatar_url=request.session.get("avatar_url"),
        ),
        guilds=[
            GuildOut(id=g.guild_id, name=g.guild_name, sheet_url=g.google_sheet_url)
            for g, allowed in zip(guilds, access) if allowed
        ],
    )


guild_router = APIRouter(prefix="/guilds/{guild_id}", dependencies=[Depends(current_member)])


@guild_router.get("/snapshot")
async def snapshot(db: Db, guild_id: GuildId, member: Member) -> SnapshotOut:
    await db.ensure_user_exists(member.id, member.username)
    items = await db.search_items(guild_id)
    checkouts = await db.get_active_checkouts(guild_id)
    return SnapshotOut(
        items=[ItemOut.model_validate(item) for item in items],
        checkouts=[CheckoutOut.model_validate(checkout) for checkout in checkouts],
        users=await db.get_usernames(
            [i.point_of_contact for i in items] + [c.user_id for c in checkouts]
        ),
    )


@guild_router.get("/audit")
async def audit(
    db: Db, guild_id: GuildId, limit: Annotated[int, Query(ge=1, le=500)] = 200
) -> AuditPageOut:
    entries = await db.get_audit_log(guild_id, limit)
    return AuditPageOut(
        entries=[AuditOut.model_validate(entry) for entry in entries],
        users=await db.get_usernames([entry.user_id for entry in entries]),
    )


@guild_router.get("/members")
async def members(
    request: Request, guild_id: GuildId, query: Annotated[str, Query(max_length=100)] = ""
) -> list[UserOut]:
    try:
        found: list[DiscordUser] = await request.app.state.discord.search_members(guild_id, query.strip())
    except DiscordUnavailable:
        raise HTTPException(503, "Can't reach Discord to search members. Try again soon.")
    return [UserOut.model_validate(user) for user in found]


@guild_router.post("/items", status_code=201)
async def create_item(request: Request, db: Db, guild_id: GuildId, member: Member, body: ItemCreateIn) -> ItemOut:
    await _record_users(request, db, guild_id, [body.point_of_contact])
    return ItemOut.model_validate(await db.add_item(body, guild_id, member.id))


@guild_router.post("/items/batch")
async def batch_items(
    request: Request, db: Db, guild_id: GuildId, member: Member, body: BatchIn
) -> list[ItemOut]:
    contacts = [c.point_of_contact for c in body.create] + [
        u.changes.point_of_contact for u in body.update if u.changes.point_of_contact is not None
    ]
    await _record_users(request, db, guild_id, contacts)
    items = await db.batch_items(
        guild_id, body.create, [(update.id, update.changes) for update in body.update], member.id
    )
    return [ItemOut.model_validate(item) for item in items]


@guild_router.patch("/items/{item_id}")
async def update_item(
    request: Request, db: Db, guild_id: GuildId, item_id: int, member: Member, body: ItemPatchIn
) -> ItemOut:
    if body.point_of_contact is not None:
        await _record_users(request, db, guild_id, [body.point_of_contact])
    item = await db.update_item(guild_id, item_id, body, member.id)
    if not item:
        raise HTTPException(404, "This item no longer exists")
    return ItemOut.model_validate(item)


@guild_router.delete("/items/{item_id}", status_code=204)
async def delete_item(db: Db, guild_id: GuildId, item_id: int, member: Member):
    if not await db.delete_item(guild_id, item_id, member.id):
        raise HTTPException(404, "This item no longer exists")


@guild_router.post("/checkouts", status_code=201)
async def checkout_item(db: Db, guild_id: GuildId, member: Member, body: CheckoutIn) -> CheckoutOut:
    checkout = await db.checkout_item(body, guild_id, member.id)
    if not checkout:
        if not await db.get_item(guild_id, body.item_id):
            raise HTTPException(404, "This item no longer exists")
        raise HTTPException(409, "Not enough available to check out")
    return CheckoutOut.model_validate(checkout)


@guild_router.post("/checkouts/{checkout_id}/return", status_code=204)
async def return_checkout(db: Db, guild_id: GuildId, checkout_id: int, member: Member):
    if not await db.return_item(checkout_id, guild_id, member.id):
        raise HTTPException(409, "This was already returned")


router.include_router(guild_router)


@ws_router.websocket("/ws/{guild_id}")
async def websocket(ws: WebSocket, guild_id: GuildId):
    if not same_origin(ws):
        await ws.close(1008)
        return
    # Accept first: browsers can't read the close code of a refused handshake.
    await ws.accept()
    user_id = session_user_id(ws)
    if user_id is None:
        await ws.close(CLOSE_LOGGED_OUT)
        return
    try:
        member = await ws.app.state.discord.get_member(guild_id, user_id)
    except DiscordUnavailable:
        await ws.close(1013)
        return
    if not member:
        await ws.close(CLOSE_FORBIDDEN)
        return
    await ws.app.state.hub.serve(ws, guild_id, member)
