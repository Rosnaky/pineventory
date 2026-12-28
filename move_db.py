"""Temporary: moves the hosted (Neon) database into the local Docker one. Delete it afterwards.

Stop the bot first, then:
    python3 move_db.py export    on this machine: Neon -> neon.dump (reads DB_URL from .env)
    python3 move_db.py load      on the new machine: neon.dump -> the local database

Needs Docker, and nothing from pip. Neon is only read, never changed.
"""
import os
import re
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent
ENV_FILE = ROOT / ".env"
DUMP = ROOT / "neon.dump"
COUNTS = "SELECT (SELECT count(*) FROM items) items, (SELECT count(*) FROM checkouts) checkouts, (SELECT count(*) FROM audit_log) audit"


def run(command: list[str], **options) -> subprocess.CompletedProcess:
    result = subprocess.run(command, cwd=ROOT, **options)
    if result.returncode:
        sys.exit("That didn't work. Any error is shown above.")
    return result


def output(command: list[str], **options) -> str:
    return run(command, stdout=subprocess.PIPE, text=True, **options).stdout.strip()


def env_value(name: str) -> str:
    if not ENV_FILE.exists():
        sys.exit(f"There's no .env in {ROOT}")
    found = re.findall(rf"^\s*{name}\s*=\s*(.*?)\s*$", ENV_FILE.read_text(), re.MULTILINE)
    return found[-1].strip("'\"") if found else ""


def export():
    # The pooler is for short queries, so go to the database directly
    url = env_value("DB_URL").replace("-pooler.", ".", 1)
    if not url:
        sys.exit("DB_URL isn't set in .env")

    def neon(version: str, script: str) -> list[str]:
        # The URL goes in through the environment, so the password isn't in the process list
        return ["docker", "run", "--rm", "-e", "NEON_URL", f"postgres:{version}", "sh", "-c", script]

    env = {**os.environ, "NEON_URL": url}
    version = output(neon("17", 'psql "$NEON_URL" -Atc "SHOW server_version"'), env=env).split(".")[0]
    print(f"Neon runs Postgres {version}. Saving...")

    partial = DUMP.with_suffix(".partial")
    with open(os.open(partial, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "wb") as file:
        run(neon(version, 'pg_dump --format=custom --no-owner --no-acl "$NEON_URL"'), env=env, stdout=file)
    partial.replace(DUMP)
    run(neon(version, f'psql "$NEON_URL" -c "{COUNTS}"'), env=env)
    print(f"Saved {DUMP} ({DUMP.stat().st_size:,} bytes). Copy it and this script to the new machine.")


def load():
    if not DUMP.exists():
        sys.exit(f"NOT LOADED: copy neon.dump into {ROOT} first")
    with DUMP.open("rb") as file:
        contents = output(["docker", "run", "--rm", "-i", "postgres:18", "pg_restore", "--list"], stdin=file)
    version = int(re.search(r"Dumped from database version: (\d+)", contents)[1])
    if version > 17:
        sys.exit(f"NOT LOADED: Neon runs Postgres {version}, which docker-compose.yml doesn't support yet")

    if not env_value("POSTGRES_PASSWORD"):
        sys.exit("NOT LOADED: set POSTGRES_PASSWORD in .env first")
    # Compose wants these even to start only the database, which doesn't use them
    for name in ("DISCORD_TOKEN", "DISCORD_CLIENT_ID", "DISCORD_CLIENT_SECRET", "SESSION_SECRET", "WEB_BASE_URL"):
        if not env_value(name):
            print(f"Note: {name} isn't set in .env. The app won't start without it.")
            os.environ[name] = "unset"

    if version > int(env_value("POSTGRES_VERSION") or "16"):
        volume = os.getenv("COMPOSE_PROJECT_NAME", "pineventory") + "_postgres"
        if volume in output(["docker", "volume", "ls", "--quiet"]).split():
            sys.exit(
                f"NOT LOADED: the local database was made with an older Postgres than Neon's {version}.\n"
                "If there's nothing in it you want to keep, delete it and run this again:\n"
                f"    docker compose down && docker volume rm {volume}"
            )
        with ENV_FILE.open("a") as file:
            file.write(f"\nPOSTGRES_VERSION={version}\n")
        print(f"Added POSTGRES_VERSION={version} to .env, to match Neon")

    def postgres(*command: str) -> list[str]:
        return ["docker", "compose", "exec", "-T", "postgres", *command]

    run(["docker", "compose", "up", "--detach", "postgres"])
    # A new database restarts once while it's set up, and only accepts network connections after that
    psql = postgres("psql", "-h", "127.0.0.1", "-U", "pineventory")
    for _ in range(60):
        if not subprocess.run([*psql, "-c", "SELECT 1"], cwd=ROOT, capture_output=True).returncode:
            break
        time.sleep(1)
    else:
        sys.exit("The database didn't start. Check: docker compose logs postgres")

    tables = output([*psql, "-Atc", "SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public'"])
    if tables != "0":
        sys.exit("NOT LOADED: the local database already has tables in it, so nothing was changed")

    with DUMP.open("rb") as file:
        # All or nothing, so it's safe to run again if it fails
        run(postgres("pg_restore", "-U", "pineventory", "-d", "pineventory", "--no-owner", "--single-transaction"), stdin=file)
    run([*psql, "-c", COUNTS])
    print("Loaded. Check that these counts match the export, then run: docker compose up -d web bot backup")


if __name__ == "__main__":
    commands = {"export": export, "load": load}
    if len(sys.argv) != 2 or sys.argv[1] not in commands:
        sys.exit(__doc__)
    commands[sys.argv[1]]()
