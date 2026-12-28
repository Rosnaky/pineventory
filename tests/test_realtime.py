import asyncio
from datetime import datetime, timedelta, timezone

import pytest
from pydantic import ValidationError

from app.db.events import ChangeListener
from app.db.migrations.migrate import MigrationManager
from app.db.models import CheckoutRequest, CreateItemRequest, UpdateItemRequest
from app.error.exceptions import ItemInUseError, ItemNotFoundError
from app.sheets.sync_scheduler import SheetsSyncScheduler
from tests.conftest import TEST_DB_URL

GUILD = 1234
USER = 12


def new_item(**overrides):
    return CreateItemRequest(**{
        "item_name": "Motor", "quantity": 10, "location": "Lab", "subteam": "mechanical",
        "point_of_contact": USER, "purchase_order": "PO 1", **overrides,
    })


@pytest.fixture
async def item(db):
    await db.ensure_user_exists(USER, "testuser")
    return await db.add_item(new_item(), GUILD, USER)


async def wait_until(predicate, timeout=5):
    async with asyncio.timeout(timeout):
        while not predicate():
            await asyncio.sleep(0.01)


# ===== Versions and notifications =====

async def test_update_bumps_version_and_updated_at(db, item):
    updated = await db.update_item(GUILD, item.id, UpdateItemRequest(location="Bay"), USER)
    assert updated.version == item.version + 1
    assert updated.updated_at > item.updated_at


async def test_listener_reports_changes_in_order(db, item):
    events = []
    listener = ChangeListener(TEST_DB_URL, events.append)
    await listener.start()
    try:
        await asyncio.wait_for(listener.connected.wait(), 5)
        await db.update_item(GUILD, item.id, UpdateItemRequest(location="Bay"), USER)
        await db.delete_item(GUILD, item.id, USER)
        await wait_until(lambda: any(e.op == "delete" for e in events))
    finally:
        await listener.stop()

    item_events = [(e.op, e.id, e.guild_id) for e in events if e.table == "items"]
    assert item_events == [("update", item.id, GUILD), ("delete", item.id, GUILD)]
    assert any(e.table == "audit_log" for e in events)


async def test_listener_reconnects(db, item):
    events, connects = [], []
    listener = ChangeListener(TEST_DB_URL, events.append, on_connect=lambda: connects.append(1))
    await listener.start()
    try:
        await wait_until(lambda: len(connects) == 1)
        await db.pool.execute("""
            SELECT pg_terminate_backend(pid) FROM pg_stat_activity
            WHERE query LIKE 'LISTEN%' AND datname = current_database()
        """)
        await wait_until(lambda: len(connects) == 2)
        await db.update_item(GUILD, item.id, UpdateItemRequest(location="Bay"), USER)
        await wait_until(lambda: any(e.table == "items" for e in events))
    finally:
        await listener.stop()


# ===== Batch =====

async def test_batch_creates_and_updates(db, item):
    result = await db.batch_items(
        GUILD, [new_item(item_name="Prop")], [(item.id, UpdateItemRequest(quantity_total=4))], USER
    )
    assert [i.item_name for i in result] == ["Prop", "Motor"]
    assert result[1].quantity_available == 4


async def test_batch_is_all_or_nothing(db, item):
    with pytest.raises(ItemNotFoundError):
        await db.batch_items(
            GUILD,
            [new_item(item_name="Prop")],
            [(item.id, UpdateItemRequest(location="Bay")), (999999, UpdateItemRequest(location="Bay"))],
            USER,
        )
    items = await db.search_items(GUILD)
    assert [(i.item_name, i.location) for i in items] == [("Motor", "Lab")]


async def test_batch_cannot_touch_another_guild(db, item):
    with pytest.raises(ItemNotFoundError):
        await db.batch_items(999, [], [(item.id, UpdateItemRequest(location="Bay"))], USER)


# ===== Integrity =====

async def test_delete_refused_while_checked_out(db, item):
    checkout = await db.checkout_item(CheckoutRequest(item_id=item.id, quantity=1), GUILD, USER)
    with pytest.raises(ItemInUseError):
        await db.delete_item(GUILD, item.id, USER)
    await db.return_item(checkout.id, GUILD, USER)
    assert await db.delete_item(GUILD, item.id, USER)


async def test_concurrent_writes_do_not_exhaust_the_pool(db, item):
    async with asyncio.timeout(10):
        await asyncio.gather(*[
            db.update_item(GUILD, item.id, UpdateItemRequest(location=f"Bay {i}"), USER)
            for i in range(50)
        ])
    assert (await db.get_item(GUILD, item.id)).version == item.version + 50


async def test_concurrent_checkouts_and_total_changes_stay_consistent(db, item):
    async def shrink():
        try:
            await db.update_item(GUILD, item.id, UpdateItemRequest(quantity_total=5), USER)
        except ValueError:
            pass

    await asyncio.gather(shrink(), *[
        db.checkout_item(CheckoutRequest(item_id=item.id, quantity=1), GUILD, USER)
        for _ in range(12)
    ])
    current = await db.get_item(GUILD, item.id)
    active = await db.get_active_checkouts(GUILD)
    assert current.quantity_checked_out == len(active)


async def test_long_audit_details_are_truncated(db, item):
    await db.update_item(GUILD, item.id, UpdateItemRequest(description="x" * 1000), USER)
    assert len((await db.get_audit_log(GUILD))[0].details) == 500


async def test_description_can_be_cleared(db, item):
    await db.update_item(GUILD, item.id, UpdateItemRequest(description="spare"), USER)
    cleared = await db.update_item(GUILD, item.id, UpdateItemRequest(description=""), USER)
    assert cleared.description == ""


@pytest.mark.parametrize("field", ["item_name", "location", "purchase_order"])
def test_whitespace_only_values_are_rejected(field):
    with pytest.raises(ValidationError):
        new_item(**{field: "   "})
    with pytest.raises(ValidationError):
        UpdateItemRequest(**{field: "   "})


def test_return_date_accepts_timezones():
    future = datetime.now(timezone.utc) + timedelta(days=1)
    assert CheckoutRequest(item_id=1, quantity=1, expected_return_date=future)
    with pytest.raises(ValidationError):
        CheckoutRequest(item_id=1, quantity=1, expected_return_date=future - timedelta(days=2))


# ===== Migrations =====

async def test_failed_migration_leaves_nothing_behind(db, tmp_path):
    (tmp_path / "900_broken.sql").write_text(
        "CREATE TABLE should_not_exist (id INT); SELECT * FROM missing_table;"
    )
    migrator = MigrationManager(TEST_DB_URL)
    migrator.migrations_dir = tmp_path
    with pytest.raises(Exception):
        await migrator.run_migrations()
    assert await db.pool.fetchval("SELECT to_regclass('should_not_exist')") is None


async def test_concurrent_migrations_run_once(db, tmp_path):
    (tmp_path / "901_once.sql").write_text("CREATE TABLE migrated_once (id INT);")
    migrators = [MigrationManager(TEST_DB_URL) for _ in range(3)]
    for migrator in migrators:
        migrator.migrations_dir = tmp_path
    try:
        await asyncio.gather(*[m.run_migrations() for m in migrators])
    finally:
        await db.pool.execute("DROP TABLE IF EXISTS migrated_once")
        await db.pool.execute("DELETE FROM schema_migrations WHERE migration_name = '901_once.sql'")


# ===== Sheets scheduling =====

async def test_sheet_syncs_are_coalesced():
    synced = []

    async def sync(guild_id):
        synced.append(guild_id)

    scheduler = SheetsSyncScheduler(sync, interval_s=0.05)
    for _ in range(20):
        scheduler.request(1)
    scheduler.request(2)
    await asyncio.sleep(0.2)
    assert sorted(synced) == [1, 2]


async def test_change_during_sync_triggers_another():
    synced = []

    async def sync(guild_id):
        synced.append(guild_id)
        if len(synced) == 1:
            scheduler.request(guild_id)
            raise RuntimeError("Google is down")

    scheduler = SheetsSyncScheduler(sync, interval_s=0.01)
    scheduler.request(1)
    await asyncio.sleep(0.2)
    assert synced == [1, 1]
