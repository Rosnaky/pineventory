import sys
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Optional

import asyncpg
import uvicorn
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from starlette.middleware.sessions import SessionMiddleware

from app import config
from app.db.db_manager import DatabaseManager
from app.error.exceptions import ItemInUseError, ItemNotFoundError, QuantityConflictError
from app.utils.logger import logger
from app.web import auth, routes
from app.web.discord_api import DiscordApi
from app.web.realtime import Hub

FRONTEND_DIR = Path(__file__).resolve().parents[2] / "frontend" / "dist"
SESSION_DAYS = 30

SECURITY_HEADERS = {
    "Content-Security-Policy": (
        "default-src 'self'; img-src 'self' data: https://cdn.discordapp.com; "
        "style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'"
    ),
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "same-origin",
}


def create_app(
    db_url: str,
    discord: DiscordApi,
    session_secret: str,
    base_url: str,
    frontend_dir: Optional[Path] = FRONTEND_DIR,
) -> FastAPI:
    @asynccontextmanager
    async def lifespan(app: FastAPI):
        db = DatabaseManager(db_url)
        await db.connect()
        await discord.start()
        hub = Hub(db, discord, db_url)
        await hub.start()
        app.state.db, app.state.hub = db, hub
        yield
        await hub.stop()
        await discord.close()
        await db.close()

    app = FastAPI(
        title="Pineventory", lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None
    )
    app.state.discord = discord
    app.state.base_url = base_url
    app.add_middleware(
        SessionMiddleware,
        secret_key=session_secret,
        session_cookie="pineventory_session",
        max_age=SESSION_DAYS * 24 * 3600,
        same_site="lax",
        https_only=base_url.startswith("https://"),
    )

    @app.middleware("http")
    async def security_headers(request: Request, call_next):
        response = await call_next(request)
        response.headers.update(SECURITY_HEADERS)
        if request.url.path.startswith("/api/"):
            response.headers["Cache-Control"] = "no-store"
        return response

    @app.exception_handler(ItemNotFoundError)
    async def not_found(_request, exc):
        return JSONResponse({"detail": str(exc)}, 404)

    @app.exception_handler(ItemInUseError)
    @app.exception_handler(QuantityConflictError)
    async def conflict(_request, exc):
        return JSONResponse({"detail": str(exc)}, 409)

    @app.exception_handler(asyncpg.DataError)
    async def bad_value(_request, _exc):
        return JSONResponse({"detail": "That value can't be stored"}, 422)

    @app.get("/health", include_in_schema=False)
    async def health(request: Request):
        try:
            await request.app.state.db.pool.fetchval("SELECT 1", timeout=5)
        except Exception as e:
            logger.error(f"Health check failed: {type(e).__name__}")
            return JSONResponse({"status": "database unavailable"}, 503)
        return {"status": "ok"}

    app.include_router(auth.router)
    app.include_router(routes.router)
    app.include_router(routes.ws_router)

    if frontend_dir and (frontend_dir / "index.html").exists():
        app.mount("/assets", StaticFiles(directory=frontend_dir / "assets"))

        @app.get("/{path:path}", include_in_schema=False)
        async def frontend(path: str):
            if path.startswith(("api/", "auth/", "ws/")):
                raise HTTPException(404)
            file = (frontend_dir / path).resolve()
            if path and file.is_relative_to(frontend_dir.resolve()) and file.is_file():
                return FileResponse(file)
            # index.html names the current assets, so it must never be cached.
            return FileResponse(frontend_dir / "index.html", headers={"Cache-Control": "no-cache"})

    return app


def main():
    required = {
        name: getattr(config, name)
        for name in ("DB_URL", "DISCORD_TOKEN", "DISCORD_CLIENT_ID", "DISCORD_CLIENT_SECRET", "SESSION_SECRET")
    }
    missing = [name for name, value in required.items() if not value]
    if missing:
        sys.exit(f"Missing environment variables: {', '.join(missing)}")
    if len(required["SESSION_SECRET"]) < 32:
        sys.exit("SESSION_SECRET must be at least 32 characters")

    app = create_app(
        db_url=required["DB_URL"],
        discord=DiscordApi(
            required["DISCORD_TOKEN"], required["DISCORD_CLIENT_ID"], required["DISCORD_CLIENT_SECRET"]
        ),
        session_secret=required["SESSION_SECRET"],
        base_url=config.WEB_BASE_URL,
    )
    uvicorn.run(app, host="0.0.0.0", port=config.WEB_PORT, ws_max_size=4096, timeout_graceful_shutdown=5)


if __name__ == "__main__":
    main()
