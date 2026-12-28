import os
from dotenv import load_dotenv

load_dotenv()

# Secrets
DB_URL = os.getenv("DB_URL")
DISCORD_TOKEN = os.getenv("DISCORD_TOKEN")
GUILD_ID = os.getenv("GUILD_ID")

# User interface
STATUS_MESSAGE = "There will be a day when I will be used for the last time. Scary."
COMMAND_PREFIX = "!"

# Google Services
GOOGLE_SERVICE_ACCOUNT_FILE = os.getenv("GOOGLE_SERVICE_ACCOUNT_FILE")
GOOGLE_SHEETS_FOLDER_ID = os.getenv("GOOGLE_SHEETS_FOLDER_ID")
GOOGLE_API_SCOPES = [
    'https://www.googleapis.com/auth/spreadsheets',
    'https://www.googleapis.com/auth/drive'
]
GOOGLE_TOKEN_PATH = os.getenv("GOOGLE_TOKEN_PATH")
GOOGLE_CREDS_PATH = os.getenv("GOOGLE_CREDS_PATH")

# Web server
WEB_SERVER_PORT=8080

# Retry
MAX_RETRY_DELAY_S = 600
MAX_RETRY = 5
INIT_RETRY_DELAY_S = 15
RETRY_DELAY_S_MULTIPLIER = 2

# Web app
WEB_BASE_URL = os.getenv("WEB_BASE_URL", "http://localhost:8080").rstrip("/")
WEB_PORT = int(os.getenv("WEB_PORT", "8080"))

def web_link(guild_id: int | None) -> str | None:
    """A server's page on the website, or None if there is no website."""
    if not guild_id or not os.getenv("WEB_BASE_URL"):
        return None
    return f"{WEB_BASE_URL}/g/{guild_id}"

DISCORD_CLIENT_ID = os.getenv("DISCORD_CLIENT_ID")
DISCORD_CLIENT_SECRET = os.getenv("DISCORD_CLIENT_SECRET")
SESSION_SECRET = os.getenv("SESSION_SECRET")
