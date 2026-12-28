from datetime import datetime
from typing import Annotated, Any, Literal, Optional, Union

from pydantic import BaseModel, ConfigDict, Field, PlainSerializer, WithJsonSchema, model_validator

from app.db.models import CheckoutRequest, CreateItemRequest, Subteam, UpdateItemRequest

MAX_BIGINT = 2**63 - 1

# Discord IDs exceed what JavaScript numbers can represent, so they travel as strings.
Snowflake = Annotated[
    int,
    Field(ge=0, le=MAX_BIGINT),
    PlainSerializer(str, return_type=str, when_used="json"),
    WithJsonSchema({"type": "string"}),
]


class Out(BaseModel):
    model_config = ConfigDict(from_attributes=True)


class UserOut(Out):
    id: Snowflake
    username: str
    avatar_url: Optional[str]


class GuildOut(Out):
    id: Snowflake
    name: str
    sheet_url: Optional[str]


class MeOut(Out):
    user: UserOut
    guilds: list[GuildOut]


class ItemOut(Out):
    id: int
    item_name: str
    quantity_total: int
    quantity_available: int
    location: str
    subteam: Subteam
    point_of_contact: Snowflake
    purchase_order: str
    description: Optional[str]
    created_at: datetime
    updated_at: datetime
    version: int


class CheckoutOut(Out):
    id: int
    item_id: int
    user_id: Snowflake
    quantity: int
    checked_out_at: datetime
    expected_return_date: Optional[datetime]
    returned_at: Optional[datetime]
    notes: Optional[str]
    version: int


class AuditOut(Out):
    id: int
    user_id: Snowflake
    action: str
    item_id: Optional[int]
    details: str
    created_at: datetime


class SnapshotOut(BaseModel):
    items: list[ItemOut]
    checkouts: list[CheckoutOut]
    # Discord user id -> username, for everyone referenced above
    users: dict[str, str]


class AuditPageOut(BaseModel):
    entries: list[AuditOut]
    users: dict[str, str]


class ItemCreateIn(CreateItemRequest):
    model_config = ConfigDict(extra="forbid")
    point_of_contact: Snowflake


class ItemPatchIn(UpdateItemRequest):
    """Only the fields present are changed. Send an empty description to clear it."""
    model_config = ConfigDict(extra="forbid")
    point_of_contact: Optional[Snowflake] = None

    @model_validator(mode="before")
    @classmethod
    def reject_nulls(cls, data: Any):
        if isinstance(data, dict) and any(value is None for value in data.values()):
            raise ValueError("Fields cannot be null; leave them out instead")
        return data


class ItemUpdateIn(BaseModel):
    id: int
    changes: ItemPatchIn


class BatchIn(BaseModel):
    create: list[ItemCreateIn] = Field(default=[], max_length=1000)
    update: list[ItemUpdateIn] = Field(default=[], max_length=1000)


class CheckoutIn(CheckoutRequest):
    model_config = ConfigDict(extra="forbid")


# ===== WebSocket messages =====

class Presence(BaseModel):
    id: str
    user: UserOut
    item_id: Optional[int] = None
    column: Optional[str] = None


class WelcomeMsg(BaseModel):
    type: Literal["welcome"] = "welcome"
    connection_id: str
    presence: list[Presence]


class ResyncMsg(BaseModel):
    """Changes may have been missed: fetch a new snapshot."""
    type: Literal["resync"] = "resync"


class ItemMsg(BaseModel):
    type: Literal["item"] = "item"
    item: ItemOut
    users: dict[str, str]


class CheckoutMsg(BaseModel):
    type: Literal["checkout"] = "checkout"
    checkout: CheckoutOut
    users: dict[str, str]


class DeletedMsg(BaseModel):
    type: Literal["item_deleted", "checkout_deleted"]
    id: int


class AuditMsg(BaseModel):
    type: Literal["audit"] = "audit"
    entry: AuditOut
    users: dict[str, str]


class PresenceMsg(BaseModel):
    type: Literal["presence"] = "presence"
    presence: Presence


class LeftMsg(BaseModel):
    type: Literal["left"] = "left"
    id: str


class PongMsg(BaseModel):
    type: Literal["pong"] = "pong"


ServerMsg = Annotated[
    Union[WelcomeMsg, ResyncMsg, ItemMsg, CheckoutMsg, DeletedMsg, AuditMsg, PresenceMsg, LeftMsg, PongMsg],
    Field(discriminator="type"),
]


class CursorIn(BaseModel):
    type: Literal["cursor"]
    item_id: Optional[int] = None
    column: Optional[str] = Field(None, max_length=40)


class PingIn(BaseModel):
    type: Literal["ping"]


ClientMsg = Annotated[Union[CursorIn, PingIn], Field(discriminator="type")]
