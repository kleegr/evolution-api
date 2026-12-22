#!/usr/bin/env bash
# Switch the Kleegr WhatsApp (Evolution) server to Kleegr's own image.
#   check  : show what runs now, change nothing   (curl ... | bash -s check)
#   switch : back up the compose file, swap the image, restart (curl ... | bash -s switch)
#   undo   : put the old compose file back and restart       (curl ... | bash -s undo)
#   inspect: show how the running image was built, change nothing (curl ... | bash -s inspect)
#   go     : compare, switch, test, and put the old image back by itself if anything is off,
#            then keep watching for 30 minutes and still put it back if a number drops
#   result : what the 30 minutes showed, change nothing
# The new image is the second word: ... | bash -s go kleegr-<commit>
set -euo pipefail
MODE="${1:-check}"
TAG="${2:-kleegr-e0e9eb4}"
[[ "$TAG" =~ ^kleegr-[0-9a-f]{7,40}$ ]] || { echo "Give the new version as kleegr-<commit>. Nothing changed."; exit 1; }
NEW_IMAGE="ghcr.io/kleegr/evolution-api:$TAG"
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
# An earlier watch must not undo what is done from here on.
stop_watch() { pkill -f "$DIR/kleegr-watch.sh" 2>/dev/null || true; }

case "$MODE" in
  check)
    grep -n "image:" "$FILE"; echo "Check only. Nothing changed." ;;
  switch)
    if ! grep -q "$IMAGE" "$FILE"; then echo "Image line not found in $FILE. Nothing changed."; exit 1; fi
    docker pull "$NEW_IMAGE"; stop_watch
    [ -f "$FILE.before-kleegr" ] || cp "$FILE" "$FILE.before-kleegr"
    sed -i "s#$IMAGE#$NEW_IMAGE#" "$FILE"
    $DC -f "$FILE" up -d "$SERVICE"
    sleep 20
    docker ps --filter "name=$NAME" --format '{{.Names}} {{.Image}} {{.Status}}'
    echo "Switched. To go back: curl ... | bash -s undo" ;;
  undo)
    [ -f "$FILE.before-kleegr" ] || { echo "No backup found. Nothing changed."; exit 1; }
    stop_watch; cp "$FILE.before-kleegr" "$FILE"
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
  go)
    probe() { # $1 = container id. Prints: <baileys version> <status-ack 0/1> <forward refs>
      docker exec "$1" sh -c 'v=$(grep -o "\"version\": *\"[^\"]*\"" node_modules/baileys/package.json | cut -d\" -f4); a=$(grep -c "CB:status" node_modules/baileys/lib/Socket/messages-recv.js); f=$(grep -o forwardMessage -r dist 2>/dev/null | wc -l); g=$(grep -c __kleegrGroupBackoff dist/main.js 2>/dev/null); echo "$v $a $f ${g:-0}"' 2>/dev/null || echo "? 0 0 0"
    }
    probe_image() { # $1 = image
      docker run --rm --entrypoint sh "$1" -c 'v=$(grep -o "\"version\": *\"[^\"]*\"" node_modules/baileys/package.json | cut -d\" -f4); a=$(grep -c "CB:status" node_modules/baileys/lib/Socket/messages-recv.js); f=$(grep -o forwardMessage -r dist 2>/dev/null | wc -l); g=$(grep -c __kleegrGroupBackoff dist/main.js 2>/dev/null); echo "$v $a $f ${g:-0}"' 2>/dev/null || echo "? 0 0 0"
    }
    calls() { # $1 = container id. Kleegr's calls module: 401 = there and locked, 404 = not in this version
      docker exec "$1" node -e 'fetch("http://localhost:8080/kleegr-calls/x/events").then(r=>console.log(r.status)).catch(()=>console.log("x"))' 2>/dev/null || echo x
    }
    # Prints the names of the numbers that are connected, one a line; "x" if the API does not answer.
    connected() { # $1 = container id
      docker exec "$1" node -e 'fetch("http://localhost:8080/instance/fetchInstances",{headers:{apikey:process.env.AUTHENTICATION_API_KEY},signal:AbortSignal.timeout(8000)}).then(r=>{if(!r.ok)throw 0;return r.json()}).then(j=>{const a=Array.isArray(j)?j:(j.response||j.instances||[]);a.filter(i=>(i.connectionStatus||(i.instance&&i.instance.state)||"")==="open").forEach(i=>console.log(encodeURIComponent(i.name||(i.instance&&i.instance.instanceName)||"?")))}).catch(()=>console.log("x"))' 2>/dev/null || echo x
    }
    howmany() { printf '%s' "$1" | grep -c . || true; }
    # Numbers that were connected before and are not now. A count alone would hide one that dropped while another was linked.
    missing() { comm -23 <(printf '%s\n' "$1" | sort -u | grep .) <(printf '%s\n' "$2" | sort -u | grep .) || true; }
    now_running() { docker ps -q --filter "name=^/${NAME}$"; }
    # Put back exactly what runs now (not the original pre-Kleegr file, kept separately in .before-kleegr).
    BACKUP="$FILE.before-update"
    put_back() {
      cp "$BACKUP" "$FILE"
      # The old image is still on this server, so this needs no download.
      $DC -f "$FILE" up -d "$SERVICE" >/dev/null 2>&1 || true
      local cid on left="?"
      for _ in $(seq 1 24); do
        sleep "$STEP"
        cid=$(now_running); [ -n "$cid" ] || continue
        on=$(connected "$cid"); [ "$on" != x ] || continue
        left=$(missing "$BEFORE" "$on" | grep -c . || true)
        [ "$left" = 0 ] && break
      done
      echo "RESULT: something was off ($1). The old version is back on; numbers from before that are still off: $left."
      exit 1
    }
    # The first half hour. Runs on its own, so closing the console doesn't stop it.
    keep_watch() {
      local cid on off name silent=0 i
      declare -A gone=() drops=()
      for i in $(seq 1 "$CHECKS"); do
        sleep "$EVERY"
        cid=$(now_running)
        on=x; [ -z "$cid" ] || on=$(connected "$cid")
        if [ "$on" = x ]; then
          silent=$((silent + 1)); [ "$silent" -lt 4 ] || put_back "it stopped answering"
          continue
        fi
        silent=0
        [ "$(docker inspect -f '{{.RestartCount}}' "$cid" 2>/dev/null || echo 0)" = 0 ] || put_back "it crashed and restarted"
        off=$(missing "$BEFORE" "$on")
        while read -r name; do
          [ -n "$name" ] || continue
          if printf '%s\n' "$off" | grep -qxF -- "$name"; then
            [ "${gone[$name]:-0}" != 0 ] || drops[$name]=$((${drops[$name]:-0} + 1))
            gone[$name]=$((${gone[$name]:-0} + 1))
            [ "${gone[$name]}" -lt 9 ] || put_back "a number stayed off for 3 minutes"
            [ "${drops[$name]}" -lt 4 ] || put_back "a number kept dropping"
          else
            gone[$name]=0
          fi
        done <<< "$BEFORE"
      done
      local total=0 n; for n in "${drops[@]}"; do total=$((total + n)); done
      echo "RESULT: watched for 30 minutes. All $(howmany "$BEFORE") numbers are on the new version, short drops in that time: $total."
    }
    STEP="${KLEEGR_STEP:-10}"; EVERY="${KLEEGR_EVERY:-20}"; CHECKS=90
    read -r OV OA OF OG <<< "$(probe "$CID")"
    BEFORE=$(connected "$CID")
    echo "Old version : baileys $OV, status fix $OA, group guard $OG, forwarding $OF, connected numbers $(howmany "$BEFORE")"
    # With no list from before there is nothing to compare with afterwards.
    [ "$BEFORE" != x ] || { echo "RESULT: the server does not say which numbers are connected. Nothing changed."; exit 1; }
    docker pull -q "$NEW_IMAGE" >/dev/null || { echo "RESULT: could not download the new version. Nothing changed."; exit 1; }
    read -r NV NA NF NG <<< "$(probe_image "$NEW_IMAGE")"
    echo "New version : baileys $NV, status fix $NA, group guard $NG, forwarding $NF"
    if [ "$NV" != "$OV" ] || [ "$NA" -lt "$OA" ] || { [ "$OG" -gt 0 ] && [ "$NG" -eq 0 ]; } || { [ "$OF" -gt 0 ] && [ "$NF" -eq 0 ]; }; then
      echo "RESULT: the new version is missing something the old one has. Nothing changed."; exit 1
    fi
    if ! grep -q "$IMAGE" "$FILE"; then echo "RESULT: image line not found. Nothing changed."; exit 1; fi
    if [ "$IMAGE" = "$NEW_IMAGE" ]; then echo "RESULT: already on the new version. Nothing changed."; exit 0; fi
    [ -f "$FILE.before-kleegr" ] || cp "$FILE" "$FILE.before-kleegr"
    stop_watch; cp "$FILE" "$BACKUP"
    sed -i "s#$IMAGE#$NEW_IMAGE#" "$FILE"
    $DC -f "$FILE" up -d "$SERVICE" >/dev/null 2>&1 || put_back "it would not start"
    NOW=x; OFF="$BEFORE"
    for i in $(seq 1 24); do
      sleep "$STEP"
      NCID=$(now_running)
      [ -n "$NCID" ] || continue
      NOW=$(connected "$NCID"); [ "$NOW" != x ] || continue
      OFF=$(missing "$BEFORE" "$NOW")
      [ -n "$OFF" ] || break
    done
    NCID=$(now_running)
    [ -n "$NCID" ] || put_back "it stopped running"
    [ "$NOW" != x ] || put_back "it did not answer"
    [ -z "$OFF" ] || put_back "$(howmany "$OFF") of $(howmany "$BEFORE") numbers did not reconnect"
    # A module that is in the new image but open to anyone, or missing, means a wrong image.
    C=$(calls "$NCID"); echo "Calls module: $C (401 is right)"
    [ "$C" = 401 ] || put_back "the calls module answered $C"
    WATCH="$DIR/kleegr-watch.sh"
    { echo '#!/usr/bin/env bash'; echo 'set -uo pipefail'
      declare -p DC FILE BACKUP SERVICE NAME BEFORE STEP EVERY CHECKS
      declare -f connected howmany missing now_running put_back keep_watch
      echo keep_watch; } > "$WATCH"
    nohup setsid bash "$WATCH" > "$DIR/kleegr-watch.log" 2>&1 < /dev/null &
    echo "RESULT: switched. All $(howmany "$BEFORE") numbers reconnected. Watching for 30 more minutes by itself." ;;
  result)
    echo "Image now : $IMAGE"; cat "$DIR/kleegr-watch.log" 2>/dev/null || true
    if pgrep -f "$DIR/kleegr-watch.sh" >/dev/null; then echo "Still watching."; fi ;;
  *) echo "Use: check, inspect, go, result, switch or undo"; exit 1 ;;
esac
