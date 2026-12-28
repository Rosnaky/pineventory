from enum import Enum
from typing import List, Optional, Sequence

import asyncpg
from app.db.models import AuditLog, Checkout, CheckoutRequest, CreateItemRequest, GuildPermission, GuildSettings, InventoryStats, Item, UpdateItemRequest, User
from app.error.exceptions import DatabaseNotInitializedError, ItemInUseError, ItemNotFoundError, QuantityConflictError
from app.utils.logger import logger

AUDIT_DETAILS_MAX = 500

class DatabaseManager:
    def __init__(self, db_url: str):
        self.db_url = db_url
        self.pool = None

    async def connect(self):
        self.pool = await asyncpg.create_pool(
            self.db_url,
            min_size=2,
            max_size=10,
            command_timeout=60
        )
        
        logger.info("Connected to database")

    async def close(self):
        if self.pool:
            await self.pool.close()
            logger.info("Disconnected from database")

    # ===== USER =====

    async def ensure_user_exists(self, user_id: int, username: str):
        if not self.pool:
            raise DatabaseNotInitializedError()
        
        async with self.pool.acquire() as conn:
            await conn.execute("""
                INSERT INTO users (user_id, username)
                VALUES ($1, $2)
                ON CONFLICT (user_id)
                DO UPDATE SET username = $2
            """, user_id, username)

    async def ensure_guild_member(self, guild_id: int, user_id: int, username: str):
        if not self.pool:
            raise DatabaseNotInitializedError()
        
        await self.ensure_user_exists(user_id, username)

        async with self.pool.acquire() as conn:
            await conn.execute("""
                INSERT INTO guild_permissions (user_id, guild_id, is_admin)
                VALUES ($1, $2, FALSE)
                ON CONFLICT (guild_id, user_id) DO NOTHING
            """, user_id, guild_id)

    async def get_user(self, user_id: int) -> Optional[User]:
        if not self.pool:
            raise DatabaseNotInitializedError()
        
        async with self.pool.acquire() as conn:
            row = await conn.fetchrow(
                "SELECT * from users where user_id = $1",
                user_id
            )
            return User.from_record(row) if row else None
        
    async def get_users_batch(self, user_ids: list[int]) -> Optional[dict[int, User]]:
        if not self.pool:
            raise DatabaseNotInitializedError()
        
        async with self.pool.acquire() as conn:
            rows = await conn.fetch(
                "SELECT * FROM users where user_id = ANY($1)",
                list(set(user_ids))
            )
            return {row["user_id"]: User.from_record(row) for row in rows}

    async def get_usernames(self, user_ids: Sequence[int]) -> dict[str, str]:
        users = await self.get_users_batch(list(user_ids)) if user_ids else None
        return {str(user_id): user.username for user_id, user in (users or {}).items()}

    async def get_user_permissions(self, guild_id: int, user_id: int) -> Optional[GuildPermission]:
        if not self.pool:
            raise DatabaseNotInitializedError()
        
        async with self.pool.acquire() as conn:
            row = await conn.fetchrow(
                "SELECT * from guild_permissions where user_id = $1 AND guild_id = $2",
                user_id, guild_id
            )
            return GuildPermission.from_record(row) if row else None

    async def is_admin(self, guild_id: int, user_id: int) -> bool:
        perms = await self.get_user_permissions(guild_id, user_id)
        return perms.is_admin if perms else False

    async def set_admin(self, guild_id: int, user_id: int, is_admin: bool):
        if not self.pool:
            raise DatabaseNotInitializedError()
        
        async with self.pool.acquire() as conn:
            await conn.execute(
                """
                    INSERT INTO guild_permissions (guild_id, user_id, is_admin)
                    VALUES ($1, $2, $3)
                    ON CONFLICT (guild_id, user_id)
                    DO UPDATE SET is_admin = $3, updated_at = NOW()
                """, 
                guild_id, user_id, is_admin
            )

    async def get_guild_admins(self, guild_id: int) -> List[GuildPermission]:
        if not self.pool:
            raise DatabaseNotInitializedError()
        
        async with self.pool.acquire() as conn:
            rows = await conn.fetch('''
                SELECT gp.*, u.username
                FROM guild_permissions gp
                JOIN users u ON gp.user_id = u.user_id
                WHERE gp.guild_id = $1 AND gp.is_admin = TRUE
                ORDER BY u.username
            ''', guild_id)
            return [GuildPermission.from_record(row) for row in rows]

    # ===== Guild Settings =====
    async def get_guild_settings(self, guild_id: int) -> Optional[GuildSettings]:
        if not self.pool:
            raise DatabaseNotInitializedError()
        
        async with self.pool.acquire() as conn:
            row = await conn.fetchrow(
                "SELECT * FROM guild_settings WHERE guild_id = $1",
                guild_id
            )
            return GuildSettings.from_record(row) if row else None
    
    async def get_all_guild_settings(self) -> List[GuildSettings]:
        if not self.pool:
            raise DatabaseNotInitializedError()

        rows = await self.pool.fetch("SELECT * FROM guild_settings ORDER BY guild_name")
        return [GuildSettings.from_record(row) for row in rows]

    async def upsert_guild_settings(
        self,
        guild_id: int,
        guild_name: str,
        google_sheet_id: Optional[str] = None,
        google_sheet_url: Optional[str] = None
    ) -> GuildSettings:
        if not self.pool:
            raise DatabaseNotInitializedError()
        
        async with self.pool.acquire() as conn:
            row = await conn.fetchrow("""
                INSERT INTO guild_settings (guild_id, guild_name, google_sheet_id, google_sheet_url)
                VALUES ($1, $2, $3, $4)
                ON CONFLICT (guild_id)
                DO UPDATE SET 
                    guild_name = $2,
                    google_sheet_id = COALESCE($3, guild_settings.google_sheet_id),
                    google_sheet_url = COALESCE($4, guild_settings.google_sheet_url),
                    updated_at = NOW()
                RETURNING *
            """, guild_id, guild_name, google_sheet_id, google_sheet_url)
            
            return GuildSettings.from_record(row)
    
    async def get_guild_ids_with_sheets(self) -> List[int]:
        if not self.pool:
            raise DatabaseNotInitializedError()

        rows = await self.pool.fetch(
            "SELECT guild_id FROM guild_settings WHERE google_sheet_id IS NOT NULL"
        )
        return [row["guild_id"] for row in rows]

    async def set_guild_sheet(self, guild_id: int, sheet_id: str, sheet_url: str):
        if not self.pool:
            raise DatabaseNotInitializedError()
        
        async with self.pool.acquire() as conn:
            await conn.execute("""
                INSERT INTO guild_settings (guild_id, guild_name, google_sheet_id, google_sheet_url)
                VALUES ($1, 'Unknown', $2, $3)
                ON CONFLICT (guild_id)
                DO UPDATE SET google_sheet_id = $2, google_sheet_url = $3, updated_at = NOW()
            """, guild_id, sheet_id, sheet_url)

    # ===== Item =====

    async def add_item(self, request: CreateItemRequest, guild_id: int, added_by: int) -> Item:
        if not self.pool:
            raise DatabaseNotInitializedError()
        
        async with self.pool.acquire() as conn:
            async with conn.transaction():
                return await self._add_item(conn, request, guild_id, added_by)

    async def _add_item(self, conn, request: CreateItemRequest, guild_id: int, added_by: int) -> Item:
        row = await conn.fetchrow("""
            INSERT INTO items (
                guild_id, item_name, quantity_total, quantity_available,
                location, subteam, point_of_contact, purchase_order, description
            )
            VALUES ($1, $2, $3, $3, $4, $5, $6, $7, $8)
            RETURNING *
        """,
            guild_id,
            request.item_name,
            request.quantity,
            request.location,
            request.subteam.value,
            request.point_of_contact,
            request.purchase_order,
            request.description
        )
        item = Item.from_record(row)

        await self.log_action(
            guild_id, added_by, "add_item", item.id,
            f"Added {request.quantity}x {request.item_name}",
            conn=conn
        )
        return item

    async def get_item(self, guild_id: int, item_id: int) -> Optional[Item]:
        if not self.pool:
            raise DatabaseNotInitializedError()
        
        async with self.pool.acquire() as conn:
            row = await conn.fetchrow(
                "SELECT * from items WHERE id = $1 AND guild_id = $2",
                item_id, guild_id
            )    
            return Item.from_record(row) if row else None

    async def get_items_by_id(self, guild_id: int, item_ids: Sequence[int]) -> dict[int, Item]:
        if not self.pool:
            raise DatabaseNotInitializedError()

        rows = await self.pool.fetch(
            "SELECT * FROM items WHERE guild_id = $1 AND id = ANY($2)", guild_id, item_ids
        )
        return {row["id"]: Item.from_record(row) for row in rows}

    async def search_items(
        self,
        guild_id: int,
        search: Optional[str] = None,
        subteam: Optional[str] = None,
        location: Optional[str] = None
    ) -> List[Item]:
        if not self.pool:
            raise DatabaseNotInitializedError()
        
        async with self.pool.acquire() as conn:
            query = 'SELECT * FROM items WHERE guild_id = $1'
            params = [guild_id]
            param_count = 1
            
            if search:
                param_count += 1
                query += f' AND item_name ILIKE ${param_count}'
                params.append(f'%{search}%') # type: ignore
            
            if subteam:
                param_count += 1
                query += f' AND subteam = ${param_count}'
                params.append(subteam) # type: ignore
            
            if location:
                param_count += 1
                query += f' AND location = ${param_count}'
                params.append(location) # type: ignore
            
            query += ' ORDER BY item_name'
            
            rows = await conn.fetch(query, *params)
            return [Item.from_record(row) for row in rows]    

    async def update_item(
        self,
        guild_id: int,
        item_id: int,
        request: UpdateItemRequest,
        updated_by: int
    ) -> Optional[Item]:
        if not self.pool:
            raise DatabaseNotInitializedError()
        
        async with self.pool.acquire() as conn:
            async with conn.transaction():
                return await self._update_item(conn, guild_id, item_id, request, updated_by)

    async def _update_item(
        self,
        conn,
        guild_id: int,
        item_id: int,
        request: UpdateItemRequest,
        updated_by: int
    ) -> Optional[Item]:
        # Locked so quantity checks can't race with a checkout.
        current = await conn.fetchrow(
            "SELECT * FROM items WHERE id = $1 AND guild_id = $2 FOR UPDATE",
            item_id, guild_id
        )
        if not current:
            return None

        updates = {
            field: value.value if isinstance(value, Enum) else value
            for field, value in request.model_dump(exclude_unset=True, exclude_none=True).items()
        }
        if not updates:
            return Item.from_record(current)

        values = dict(updates)
        if "quantity_total" in updates:
            checked_out = current["quantity_total"] - current["quantity_available"]
            new_total = updates["quantity_total"]

            if new_total < checked_out:
                raise QuantityConflictError(new_total, checked_out)
            values["quantity_available"] = new_total - checked_out

        # Column names come from the request model, never from user input.
        set_clauses = ", ".join(f"{column} = ${i}" for i, column in enumerate(values, start=3))
        row = await conn.fetchrow(
            f"UPDATE items SET {set_clauses} WHERE id = $1 AND guild_id = $2 RETURNING *",
            item_id, guild_id, *values.values()
        )

        changes = ', '.join(f"{k}={v}" for k, v in updates.items())
        await self.log_action(
            guild_id, updated_by, "edit_item", item_id,
            f"Updated: {changes}",
            conn=conn
        )
        return Item.from_record(row)

    async def batch_items(
        self,
        guild_id: int,
        creates: Sequence[CreateItemRequest],
        updates: Sequence[tuple[int, UpdateItemRequest]],
        changed_by: int
    ) -> List[Item]:
        """Apply every change or none of them. Returns created items, then updated ones."""
        if not self.pool:
            raise DatabaseNotInitializedError()

        async with self.pool.acquire() as conn:
            async with conn.transaction():
                created = [
                    await self._add_item(conn, request, guild_id, changed_by)
                    for request in creates
                ]

                updated = {}
                # A fixed lock order stops overlapping batches from deadlocking.
                for item_id, request in sorted(updates, key=lambda update: update[0]):
                    item = await self._update_item(conn, guild_id, item_id, request, changed_by)
                    if not item:
                        raise ItemNotFoundError(item_id)
                    updated[item_id] = item

                return created + list(updated.values())
    
    async def delete_item(self, guild_id: int, item_id: int, deleted_by: int) -> bool:
        """Raises ItemInUseError while any of the item is checked out."""
        if not self.pool:
            raise DatabaseNotInitializedError()
        
        async with self.pool.acquire() as conn:
            async with conn.transaction():
                item = await conn.fetchrow(
                    "SELECT item_name FROM items WHERE id = $1 AND guild_id = $2 FOR UPDATE",
                    item_id, guild_id
                )
                if not item:
                    return False

                active = await conn.fetchval(
                    "SELECT COUNT(*) FROM checkouts WHERE item_id = $1 AND returned_at IS NULL",
                    item_id
                )
                if active:
                    raise ItemInUseError(item["item_name"], active)

                # Need to log before deleting to avoid violating fkey constraint
                await self.log_action(
                    guild_id, deleted_by, "delete_item", item_id,
                    f"Deleted {item['item_name']}",
                    conn=conn
                )
                await conn.execute("DELETE FROM items WHERE id = $1", item_id)

                return True

    # ===== Checkout =====

    async def checkout_item(
        self,
        request: CheckoutRequest,
        guild_id: int,
        user_id: int
    ):
        if not self.pool:
            raise DatabaseNotInitializedError()
        
        async with self.pool.acquire() as conn:
            async with conn.transaction():
                item_row = await conn.fetchrow(
                    "SELECT quantity_available, item_name FROM items WHERE id = $1 AND guild_id = $2 FOR UPDATE",
                    request.item_id, guild_id
                )

                if not item_row or item_row["quantity_available"] < request.quantity:
                    return None
                
                checkout_row = await conn.fetchrow("""
                        INSERT INTO checkouts (
                            item_id, guild_id, user_id, quantity, expected_return_date, notes
                        )
                        VALUES ($1, $2, $3, $4, $5, $6)
                        RETURNING *
                    """,
                    request.item_id,
                    guild_id,
                    user_id,
                    request.quantity,
                    request.expected_return_date,
                    request.notes
                )

                await conn.execute("""
                    UPDATE items
                    SET quantity_available = quantity_available - $2
                    WHERE id = $1
                """, request.item_id, request.quantity)

                await self.log_action(
                    guild_id, user_id, "checkout", request.item_id,
                    f"Checked out {request.quantity}x {item_row['item_name']}",
                    conn=conn
                )

                return Checkout.from_record(checkout_row)
            
    async def return_item(self, checkout_id: int, guild_id: int, returned_by: int) -> bool:
        if not self.pool:
            raise DatabaseNotInitializedError()
        
        async with self.pool.acquire() as conn:
            async with conn.transaction():
                checkout_row = await conn.fetchrow("""
                    SELECT c.*, i.item_name
                    FROM checkouts c
                    JOIN items i ON c.item_id = i.id
                    WHERE c.id = $1 AND c.guild_id = $2 AND c.returned_at IS NULL
                    FOR UPDATE
                """, checkout_id, guild_id)

                if not checkout_row:
                    return False
                
                await conn.execute("""
                    UPDATE checkouts
                    SET returned_at = NOW()
                    WHERE id = $1 AND guild_id = $2
                """, checkout_id, guild_id)

                await conn.execute("""
                    UPDATE items
                    SET quantity_available = quantity_available + $3
                    WHERE id = $1 AND guild_id = $2
                """, checkout_row["item_id"], guild_id, checkout_row["quantity"])

                await self.log_action(
                    guild_id, returned_by, "return", checkout_row["item_id"],
                    f"Returned {checkout_row['quantity']}x {checkout_row['item_name']}",
                    conn=conn
                )

                return True

    async def get_checkouts_by_id(self, guild_id: int, checkout_ids: Sequence[int]) -> dict[int, Checkout]:
        if not self.pool:
            raise DatabaseNotInitializedError()

        rows = await self.pool.fetch(
            "SELECT * FROM checkouts WHERE guild_id = $1 AND id = ANY($2)", guild_id, checkout_ids
        )
        return {row["id"]: Checkout.from_record(row) for row in rows}

    async def get_active_checkouts(self, guild_id: int, user_id: Optional[int] = None) -> List[Checkout]:
        if not self.pool:
            raise DatabaseNotInitializedError()
        
        async with self.pool.acquire() as conn:
            if user_id:
                rows = await conn.fetch("""
                    SELECT * FROM checkouts
                    WHERE guild_id = $1 AND user_id = $2 AND returned_at IS NULL
                    ORDER BY checked_out_at DESC
                """, guild_id, user_id)
            else:
                rows = await conn.fetch("""
                    SELECT * FROM checkouts
                    WHERE guild_id = $1 AND returned_at IS NULL
                    ORDER BY checked_out_at DESC
                """, guild_id)

            return [Checkout.from_record(row) for row in rows]
        
    async def get_item_checkouts(self, guild_id: int, item_id: int, active_only: bool = False) -> List[Checkout]:
        if not self.pool:
            raise DatabaseNotInitializedError()

        async with self.pool.acquire() as conn:
            if active_only:
                query = """
                    SELECT * FROM checkouts
                    WHERE item_id = $1 AND guild_id = $2 AND returned_at IS NULL
                    ORDER BY checked_out_at DESC
                """
            else:
                query = """
                    SELECT * FROM checkouts
                    WHERE item_id = $1 AND guild_id = $2
                    ORDER BY checked_out_at DESC
                """

            rows = await conn.fetch(query, item_id, guild_id)
            return [Checkout.from_record(row) for row in rows]
        
    # ===== Stats =====

    async def get_stats(self) -> InventoryStats:
        if not self.pool:
            raise DatabaseNotInitializedError()
        
        async with self.pool.acquire() as conn:
            row = await conn.fetchrow("""
                SELECT
                    COUNT(DISTINCT id) as total_items,
                    COALESCE(SUM(quantity_total), 0) as total_quantity,
                    COALESCE(SUM(quantity_total - quantity_available), 0) as checked_out_quantity,
                    (SELECT COUNT(*) FROM checkouts WHERE returned_at IS NULL) as active_checkouts,
                    COUNT(DISTINCT subteam) as unique_subteams
                FROM items
            """)

            return InventoryStats(**dict(row))
        
    # ===== Audit Log =====

    async def log_action(
        self,
        guild_id: int,
        user_id: int,
        action: str,
        item_id: Optional[int],
        details: str,
        conn=None
    ):
        """Pass `conn` to record the action in the caller's transaction."""
        if not self.pool:
            raise DatabaseNotInitializedError()

        if len(details) > AUDIT_DETAILS_MAX:
            details = details[:AUDIT_DETAILS_MAX - 1] + "…"

        query = """
            INSERT INTO audit_log (guild_id, user_id, action, item_id, details)
            VALUES ($1, $2, $3, $4, $5)
        """
        await (conn or self.pool).execute(query, guild_id, user_id, action, item_id, details)

    async def get_audit_log(self, guild_id: int, limit: int = 50) -> List[AuditLog]:
        if not self.pool:
            raise DatabaseNotInitializedError()
        
        async with self.pool.acquire() as conn:
            rows = await conn.fetch("""
                SELECT id, guild_id, user_id, action, item_id,
                       LEFT(details, 500) AS details, created_at
                FROM audit_log
                WHERE guild_id = $1
                ORDER BY created_at DESC
                LIMIT $2
            """, guild_id, limit)
            return [AuditLog.from_record(row) for row in rows]

    async def get_audit_entries_by_id(self, guild_id: int, entry_ids: Sequence[int]) -> dict[int, AuditLog]:
        if not self.pool:
            raise DatabaseNotInitializedError()

        rows = await self.pool.fetch("""
            SELECT id, user_id, action, item_id, LEFT(details, 500) AS details, created_at
            FROM audit_log
            WHERE guild_id = $1 AND id = ANY($2)
        """, guild_id, entry_ids)
        return {row["id"]: AuditLog.from_record(row) for row in rows}
