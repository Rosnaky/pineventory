#!/bin/bash
# Pulls the latest release and restarts whatever changed. Run by pineventory-update.timer.
set -euo pipefail
cd "$(dirname "$0")/.."

git pull --ff-only --quiet
docker compose pull --quiet
docker compose up --detach --remove-orphans --quiet-pull
# Only this app's old images; other projects on the machine are left alone.
docker image prune --force --filter label=app=pineventory
