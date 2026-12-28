# Pineventory

The Discord inventory management tool  

The goal of this application is to keep track of inventory in a team using Discord.

### Features

1) View and modify current inventory
2) Sign inventory out
3) Assign details about each product (location, size, point of contact)
4) Edit it all in the browser, like a spreadsheet, and see everyone's changes live

### How it works

```
Browser --edits--> web (FastAPI) --> Postgres <-- bot (discord.py)
   ^                   ^                 |            |
   +---- WebSocket ----+--- NOTIFY ------+-- NOTIFY --+--> Google Sheet copy
```

The bot and the website are separate processes that share one database. Postgres announces every change, so an edit made in Discord shows up in open browsers, and the other way around.

| Path | What's there |
|---|---|
| `app/cogs` | Discord commands |
| `app/db` | Database access, models and migrations, shared by the bot and website |
| `app/web` | Website API, login and live updates |
| `frontend/src/grid/columns.ts` | The grid's columns |
| `frontend/src/sync` | Live sync, edits and undo |

### Development

```
make dev-api    # API on :8080 with sample data and a fake Discord login (needs Docker)
make dev-web    # Website on http://localhost:5173, reloads as you edit
make test       # Backend tests
cd frontend && npm test && npm run build && npm run e2e
```

After changing the API, run `npm run types` in `frontend/` to update its TypeScript types.

### Deployment

Runs on any machine with Docker. A Cloudflare Tunnel provides HTTPS, so no router ports need to be opened.

**1. Discord.** In the [Developer Portal](https://discord.com/developers/applications), open the bot's application. Under OAuth2, copy the client ID and secret, and add `https://<your-domain>/auth/callback` as a redirect. Under Bot, turn on the Server Members intent.

**2. Cloudflare.** Under Zero Trust > Networks > Tunnels, create a tunnel and copy its token. Add a public hostname for your domain that points to `http://web:8080`. This needs a domain you own. For a free address, use [Tailscale](#free-address-with-tailscale) instead.

**3. Server.**
```
sudo git clone https://github.com/Rosnaky/pineventory.git /opt/pineventory
sudo useradd --system --groups docker pineventory
sudo chown -R pineventory /opt/pineventory
cd /opt/pineventory
sudo -u pineventory cp .env.example .env    # then fill it in
sudo chmod 600 .env
sudo -u pineventory docker compose up -d
```

For the Google Sheets copy, put `google_token.json` in `config/` and set `GOOGLE_TOKEN_PATH=/app/config/google_token.json`.

**4. Automatic updates.** Every push to `main` that passes the tests is published to Docker Hub. This checks for a new version every 5 minutes:
```
sudo cp deploy/pineventory-update.* /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now pineventory-update.timer
```

Everything restarts by itself after a crash or reboot. The site is still only up while the server has power and internet.

#### Running it on a laptop

Good for trying it out, but the site and bot go offline whenever the laptop sleeps or shuts down. You need Docker, and on Windows, WSL with systemd turned on.

Use a separate copy from the one you develop in, because the updater runs `git pull` there. Stop any other bot that uses the same token first.
```
git clone https://github.com/Rosnaky/pineventory.git ~/pineventory
cd ~/pineventory
cp .env.example .env    # then fill it in
chmod 600 .env
docker compose up -d
```

To use it only on the laptop, without a domain or tunnel:
- Set `WEB_BASE_URL=http://localhost:8080` in `.env`, and add `http://localhost:8080/auth/callback` as a redirect in Discord.
- Start it with `docker compose up -d web bot backup`.
- `make dev-api` also uses port 8080. To run both, set `WEB_LOCAL_PORT=8081` and use 8081 in both addresses above.

To update by hand, run `git pull && docker compose pull`, then the same `docker compose up` command again.

For automatic updates, install the timer with your own username and path:
```
sudo cp deploy/pineventory-update.* /etc/systemd/system/
sudo sed -i "s|^User=.*|User=$USER|; s|^ExecStart=.*|ExecStart=$HOME/pineventory/deploy/update.sh|" /etc/systemd/system/pineventory-update.service
sudo systemctl daemon-reload
sudo systemctl start pineventory-update.service      # test it once
journalctl -u pineventory-update.service -n 20       # should show no errors
sudo systemctl enable --now pineventory-update.timer
```
The updater starts every service, so without a `TUNNEL_TOKEN` the `cloudflared` container keeps restarting. That's harmless, but it fills the logs. To turn automatic updates off, run `sudo systemctl disable --now pineventory-update.timer`.

#### Free address with Tailscale

[Tailscale Funnel](https://tailscale.com/docs/features/tailscale-funnel) replaces the Cloudflare Tunnel and gives you an address like `https://pineventory.<your-tailnet>.ts.net`. It works on the free plan, which is for non-commercial use. People visiting the site don't need Tailscale.

**1.** Install it on the machine that runs Pineventory (inside WSL on Windows) and sign in. The hostname becomes the first part of the address.
```
curl -fsSL https://tailscale.com/install.sh | sh
sudo systemctl enable --now tailscaled
sudo tailscale up --hostname=pineventory
```

**2.** Put the site online. The first time, this may give you a link to turn on HTTPS and Funnel. It then prints your address, and keeps working after a restart. If you set `WEB_LOCAL_PORT`, use that port instead of 8080.
```
sudo tailscale funnel --bg 8080
```

**3.** Set `WEB_BASE_URL` in `.env` to that address, without a trailing slash. In the Discord Developer Portal, add `<that address>/auth/callback` as a redirect.

**4.** Start the app without the Cloudflare Tunnel:
```
docker compose up -d web bot backup
```

A new address can take up to 10 minutes to work. Anyone can open the login page, but only members of your Discord server can see the inventory. Never put `make dev-api` online this way, because its fake login lets anyone in.

To take the site offline, run `sudo tailscale funnel reset`.

#### Moving an existing database

Stop the old bot first, and never run two bots with the same token. If the old server is newer than Postgres 16, set `POSTGRES_VERSION` in `.env` to match before the first start.
```
docker compose up -d postgres
docker compose exec -T postgres pg_dump --format=custom --no-owner --no-acl "<old database URL>" > old.dump
docker compose exec -T postgres pg_restore -U pineventory -d pineventory --no-owner --exit-on-error < old.dump
docker compose exec postgres psql -U pineventory -c "SELECT (SELECT count(*) FROM items) items, (SELECT count(*) FROM checkouts) checkouts, (SELECT count(*) FROM audit_log) audit"
docker compose up -d
```
Compare the counts with the old database, and keep it until you're happy with the new one.

#### Backups

The database is saved to `backups/` every day, and the last 14 copies are kept. They're on the same machine, so copy that folder somewhere else too. To restore one:
```
docker compose stop bot web
docker compose exec -T postgres pg_restore -U pineventory -d pineventory --clean --if-exists --exit-on-error < backups/<file>.dump
docker compose up -d
```

#### Useful commands
```
docker compose ps                  # what's running
docker compose logs -f web bot     # logs
sudo -u pineventory deploy/update.sh    # update now
```
