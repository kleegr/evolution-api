#!/usr/bin/env bash
# Switch the Kleegr WhatsApp (Evolution) server to Kleegr's own image.
#   check  : show what runs now, change nothing   (curl ... | bash -s check)
#   switch : back up the compose file, swap the image, restart (curl ... | bash -s switch)
#   undo   : put the old compose file back and restart       (curl ... | bash -s undo)
#   inspect: show how the running image was built, change nothing (curl ... | bash -s inspect)
set -euo pipefail
NEW_IMAGE="ghcr.io/kleegr/evolution-api:kleegr-91f9aeb"
MODE="${1:-check}"
if docker compose version >/dev/null 2>&1; then DC="docker compose"; else DC="docker-compose"; fi

CID=$(docker ps --format '{{.ID}} {{.Image}}' | awk '/evolution/ {print $1; exit}')
if [ -z "${CID:-}" ]; then echo "No running Evolution container found."; docker ps; exit 1; fi
IMAGE=$(docker inspect -f '{{.Config.Image}}' "$CID")
NAME=$(docker inspect -f '{{.Name}}' "$CID" | sed 's#^/##')
DIR=$(docker inspect -f '{{ index .Config.Labels "com.docker.compose.project.working_dir" }}' "$CID" 2>/dev/null || true)
FILES=$(docker inspect -f '{{ index .Config.Labels "com.docker.compose.project.config_files" }}' "$CID" 2>/dev/null || true)
SERVICE=$(docker inspect -f '{{ index .Config.Labels "com.docker.compose.service" }}' "$CID" 2>/dev/null || true)
echo "Container : $NAME"
echo "Image now : $IMAGE"
echo "Compose   : ${FILES:-none} (service ${SERVICE:-none})"
echo "New image : $NEW_IMAGE"

if [ -z "${FILES:-}" ] || [ "$FILES" = "<no value>" ]; then
  echo "This server is not run with docker compose. Nothing changed. Send this output to Claude."; exit 1
fi
FILE=$(echo "$FILES" | cut -d, -f1)
cd "$DIR"

case "$MODE" in
  check)
    grep -n "image:" "$FILE"; echo "Check only. Nothing changed." ;;
  switch)
    if ! grep -q "$IMAGE" "$FILE"; then echo "Image line not found in $FILE. Nothing changed."; exit 1; fi
    docker pull "$NEW_IMAGE"
    cp -n "$FILE" "$FILE.before-kleegr"
    sed -i "s#$IMAGE#$NEW_IMAGE#" "$FILE"
    $DC -f "$FILE" up -d "$SERVICE"
    sleep 20
    docker ps --filter "name=$NAME" --format '{{.Names}} {{.Image}} {{.Status}}'
    echo "Switched. To go back: curl ... | bash -s undo" ;;
  undo)
    [ -f "$FILE.before-kleegr" ] || { echo "No backup found. Nothing changed."; exit 1; }
    cp "$FILE.before-kleegr" "$FILE"
    $DC -f "$FILE" up -d "$SERVICE"
    sleep 20
    docker ps --format '{{.Names}} {{.Image}} {{.Status}}' | grep -i evolution
    echo "Back on the old image." ;;
  inspect)
    echo "--- newest image layers"
    docker history --no-trunc --format '{{.CreatedBy}}' "$IMAGE" | head -8 | sed 's#/bin/sh -c ##; s#\#(nop) ##' | cut -c1-70 || true
    echo "--- files in $DIR"; ls -p "$DIR" | tr '\n' ' '; echo
    echo "--- build files on server"
    find / -xdev -maxdepth 5 \( -name 'Dockerfile*' -o -name 'patch-baileys*' \) -not -path '/var/lib/docker/*' -not -path '/proc/*' 2>/dev/null | head -8 || true
    echo "--- inside running container"
    docker exec "$CID" sh -c 'grep -o "\"version\": *\"[^\"]*\"" node_modules/baileys/package.json; printf "status-ack patch: "; grep -c "CB:status" node_modules/baileys/lib/Socket/messages-recv.js; printf "forwardMessage refs: "; grep -o forwardMessage -r dist 2>/dev/null | wc -l' 2>&1 | head -6 || true
    echo "Inspect only. Nothing changed." ;;
  *) echo "Use: check, inspect, switch or undo"; exit 1 ;;
esac
