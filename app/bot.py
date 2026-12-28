# bot.py
import discord
from discord.ext import commands
import asyncio
from typing import Optional
from app.config import *
from app.db.db_manager import DatabaseManager
from app.db.events import ChangeEvent, ChangeListener
from app.db.migrations.migrate import MigrationManager
from app.sheets.sheets_manager import SheetsManager
from app.sheets.sync_scheduler import SheetsSyncScheduler
from app.utils.logger import logger

class Bot(commands.Bot):
    def __init__(self):
        intents = discord.Intents.default()
        intents.message_content = True
        intents.members = True
        intents.guilds = True
        
        super().__init__(command_prefix=COMMAND_PREFIX, intents=intents)
        self.sheets = SheetsManager()
        self.db = DatabaseManager(DB_URL) # type: ignore
        self.sheets_sync: Optional[SheetsSyncScheduler] = None
        self.changes: Optional[ChangeListener] = None
    
    async def setup_hook(self):
        await self.db.connect()
        
        logger.info("Running database migrations...")
        migrator = MigrationManager(DB_URL) # type: ignore
        await migrator.run_migrations()
        
        if GOOGLE_TOKEN_PATH and await asyncio.to_thread(self.sheets.connect):
            self.sheets_sync = SheetsSyncScheduler(
                lambda guild_id: self.sheets.full_sync(self.db, guild_id)
            )
            self.changes = ChangeListener(
                DB_URL, # type: ignore
                on_events=self.request_sheet_syncs,
                on_connect=self.sync_all_sheets
            )
            await self.changes.start()

        await self.load_extension('app.cogs.inventory')
        await self.load_extension('app.cogs.checkout')
        await self.load_extension('app.cogs.admin')
        await self.load_extension('app.cogs.general')
        
        # Sync slash commands
        if GUILD_ID:
            guild = discord.Object(id=int(GUILD_ID))
            self.tree.copy_global_to(guild=guild)
            await self.tree.sync(guild=guild)
            logger.info(f"Synced commands to guild {GUILD_ID}")
        else:
            await self.tree.sync()
            logger.info("Synced commands globally")
    
    async def on_ready(self):
        logger.info(f'🤖 {self.user} is online!')
        if not GUILD_ID:
            logger.info("Scrubbing old guild commands to fix duplicates...")
            for guild in self.guilds:
                self.tree.clear_commands(guild=guild)
                try:
                    await self.tree.sync(guild=guild)
                except Exception as e:
                    logger.info(f"Couldn't clear {guild.name}: {e}")
            logger.info("Scrub complete! You should only see Global commands now.")

        for guild in self.guilds:
            await self.db.upsert_guild_settings(guild.id, guild.name)

        await self.setup_sheets_for_existing_guilds()

        await self.change_presence(activity=discord.Game(name=STATUS_MESSAGE))

    async def setup_sheets_for_existing_guilds(self):
        if not self.sheets.client:
            return
        
        logger.info("Checking for guilds without spreadsheets.")
        for guild in self.guilds:
            settings = await self.db.get_guild_settings(guild.id)
            
            if not settings or not settings.google_sheet_id:
                await self.create_sheet_for_guild(guild)

    def request_sheet_syncs(self, events: list[ChangeEvent]):
        for guild_id in {event.guild_id for event in events}:
            self.sheets_sync.request(guild_id) # type: ignore

    async def sync_all_sheets(self):
        # Changes made while disconnected were missed, so refresh every sheet.
        for guild_id in await self.db.get_guild_ids_with_sheets():
            self.sheets_sync.request(guild_id) # type: ignore

    async def on_guild_update(self, before: discord.Guild, after: discord.Guild):
        if before.name != after.name:
            await self.db.upsert_guild_settings(after.id, after.name)

    async def on_guild_join(self, guild: discord.Guild):
        logger.info(f"Joined new guild: {guild.name} (ID: {guild.id})")

        await self.db.upsert_guild_settings(guild.id, guild.name)

        if self.sheets.client:
            await self.create_sheet_for_guild(guild)

    async def create_sheet_for_guild(self, guild: discord.Guild):
        try:
            sheet_id, sheet_url = await self.sheets.create_sheet_for_guild(
                guild.id,
                guild.name
            )
            
            await self.db.set_guild_sheet(guild.id, sheet_id, sheet_url)
            
            spreadsheet = await self.sheets.get_sheet_for_guild(guild.id, sheet_id)
            if spreadsheet:
                await self.sheets.make_sheet_public(spreadsheet)
                logger.info(f"Sheet for {guild.name} is now publicly viewable")
            
            for channel in guild.text_channels:
                if channel.permissions_for(guild.me).send_messages:
                    embed = discord.Embed(
                        title="Inventory Tracking Sheet Created!",
                        description="A Google Sheet has been created to track this server's inventory.",
                        color=discord.Color.green()
                    )
                    embed.add_field(
                        name="View Your Inventory",
                        value=f"[Click here to view the sheet]({sheet_url})",
                        inline=False
                    )
                    embed.add_field(
                        name="Auto-Sync",
                        value="The sheet automatically updates when you add items, check out equipment, etc.",
                        inline=False
                    )
                    embed.add_field(
                        name="Commands",
                        value="• `/sheetinfo` - View sheet link\n• `/syncsheets` - Manually sync data",
                        inline=False
                    )
                    
                    await channel.send(embed=embed)
                    break
            
        except Exception as e:
            logger.error(f"Failed to create sheet for {guild.name}: {e}")

    async def on_guild_remove(self, guild: discord.Guild):
        logger.info(f"Left guild: {guild.name} (ID: {guild.id})")

    async def close(self):
        if self.changes:
            await self.changes.stop()
        if self.sheets_sync:
            await self.sheets_sync.stop()
        await self.db.close()
        await super().close()
