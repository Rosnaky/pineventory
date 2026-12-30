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

Runs on any machine with Docker. [Tailscale Funnel](https://tailscale.com/docs/features/tailscale-funnel) gives the website a free HTTPS address, so you need no domain and no open router ports. It works on the free plan, which is for non-commercial use. People visiting the site don't need Tailscale.

**1. Discord.** In the [Developer Portal](https://discord.com/developers/applications), open the bot's application. Under OAuth2, copy the client ID and secret, and add `https://pineventory.<your-tailnet>.ts.net/auth/callback` as a redirect. Under Bot, turn on the Server Members intent.

**2. Tailscale.** In the [admin console](https://login.tailscale.com/admin):
- Under DNS, turn on MagicDNS and HTTPS certificates. Your tailnet's name is also shown there.
- Under Access controls, check that `nodeAttrs` allows `funnel` for `autogroup:member`.
- Under Machines, check that no machine is called `pineventory` yet. Otherwise the website becomes `pineventory-1`. Set `TS_HOSTNAME` in `.env` to use another name.
- Under Settings > Keys, generate an auth key. Leave Reusable, Ephemeral and Tags off. It goes into `.env` as `TS_AUTHKEY`, and can be removed after the first start.

Once `pineventory` shows up under Machines, turn off its key expiry. Otherwise the website goes offline after 180 days. A new address can take up to 10 minutes to work.

Anyone can open the login page, but only members of your Discord server can see the inventory.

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

To use it only on the laptop, without Tailscale:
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
The updater starts every service, so without a `TS_AUTHKEY` the `tailscale` container keeps restarting. That's harmless, but it fills the logs. To turn automatic updates off, run `sudo systemctl disable --now pineventory-update.timer`.

#### Running it on Undergrid

[Undergrid](https://github.com/Rosnaky/undergrid) runs the app on one of your machines and can move it to another. The database, the backups and the website's address move with it.

Fill in `.env` as above, then run this in the repository instead of `docker compose up`:
```
mkdir -p config
undergrid --node http://<node address>:7070 app deploy .
```

Run it again to update. Don't use the update timer at the same time, since it would start a second bot.

If the app was first deployed before this version, its old backup container keeps an unnamed volume that stops Undergrid from moving the app. Remove it once, then deploy again:
```
docker rm -fv undergrid-7070-pineventory-backup-1
```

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

The database is saved to the `backups` volume every day, and the last 14 copies are kept. They're on the same machine, so copy them somewhere else too:
```
docker compose cp backup:/backups ./backups
```
On Undergrid, use `undergrid --node http://<node address>:7070 app pull pineventory backups ./backups` instead. This stops the app for a moment.

To restore one:
```
docker compose stop bot web
docker compose exec -T backup ls /backups
docker compose exec -T backup pg_restore -d pineventory --clean --if-exists --exit-on-error /backups/<file>.dump
docker compose up -d
```

#### Useful commands
```
docker compose ps                  # what's running
docker compose logs -f web bot     # logs
sudo -u pineventory deploy/update.sh    # update now
```
