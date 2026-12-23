#!/usr/bin/env bash
# Switch the Kleegr WhatsApp (Evolution) server to Kleegr's own image.
#   check  : show what runs now, change nothing   (curl ... | bash -s check)
#   switch : back up the compose file, swap the image, restart (curl ... | bash -s switch)
#   undo   : put back what ran before this update and restart (curl ... | bash -s undo kleegr-<the version to leave>)
#   inspect: show how the running image was built, change nothing (curl ... | bash -s inspect)
#   links  : copy what holds the numbers' links to a folder only root can open, change nothing else
#   go     : make that copy, compare, switch, test, and put the old image back by itself if anything is off,
#            then keep watching for 30 minutes and still put it back if a number drops
#   result : what the 30 minutes showed, change nothing
#   arrived: what each number has got from WhatsApp since it connected, change nothing
#   machine: what a restart of the whole machine would meet, change nothing
#   look   : what go would start from (every number, its state, free disk space), change nothing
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
# --no-deps everywhere: the database and the key store are never made anew by an update.
# An earlier watch must not undo what is done from here on.
stop_watch() { pkill -f "$DIR/kleegr-watch.sh" 2>/dev/null || true; }

# What holds the links: the numbers' rows in Postgres, their keys in Redis, and the instances folder.
# Message texts stay out of it. The program itself holds nothing, so replacing it leaves the links alone.
copy_links() { # $1 = container id
  local cid="$1" to pg rd uri user db project host redis_uri redis_host pass have
  setting() { docker exec "$cid" printenv "$1" 2>/dev/null || true; }
  service() { docker ps -q --filter "label=com.docker.compose.project=$project" --filter "label=com.docker.compose.service=$1" | head -1; }
  project=$(docker inspect -f '{{ index .Config.Labels "com.docker.compose.project" }}' "$cid")
  uri=$(setting DATABASE_CONNECTION_URI)
  [[ "$uri" =~ ^postgres(ql)?://([^:]+):[^@]*@([^:/]+)(:[0-9]+)?/([^?]+) ]] || { echo "The database's address was not understood."; return 1; }
  user="${BASH_REMATCH[2]}"; host="${BASH_REMATCH[3]}"; db="${BASH_REMATCH[5]}"
  pg=$(service "$host"); [ -n "$pg" ] || { echo "The database is not on this server ($host)."; return 1; }
  umask 077
  to="${KLEEGR_LINKS:-/root}/kleegr-links-$(date -u +%Y%m%d-%H%M%S)"; mkdir -p "$to" && chmod 700 "$to" || return 1
  docker exec "$pg" pg_dump -U "$user" -d "$db" -Fc --exclude-table-data='*."Message"' --exclude-table-data='*."MessageUpdate"' --exclude-table-data='*."Media"' > "$to/database.dump" || return 1
  have=$(docker exec -i "$pg" pg_restore -a -t Session -f - < "$to/database.dump" | grep -c '"noiseKey\|noiseKey' || true)
  local now; now=$(docker exec "$pg" psql -U "$user" -d "$db" -Atc "select count(*) from \"$(docker exec "$pg" psql -U "$user" -d "$db" -Atc "select table_schema from information_schema.tables where table_name='Session' limit 1")\".\"Session\"")
  [ "$have" -gt 0 ] && [ "$have" = "$now" ] || { echo "The copy holds $have links, the server $now."; return 1; }
  if [ "$(setting CACHE_REDIS_ENABLED)" = true ]; then
    redis_uri=$(setting CACHE_REDIS_URI)
    [[ "$redis_uri" =~ ^redis://(([^:@]*):([^@]*)@)?([^:/]+) ]] || { echo "The key store's address was not understood."; return 1; }
    pass="${BASH_REMATCH[3]}"; redis_host="${BASH_REMATCH[4]}"
    rd=$(service "$redis_host"); [ -n "$rd" ] || { echo "The key store is not on this server ($redis_host)."; return 1; }
    docker exec ${pass:+-e REDISCLI_AUTH="$pass"} "$rd" sh -c 'redis-cli --rdb /tmp/kleegr.rdb >/dev/null 2>&1 && cat /tmp/kleegr.rdb; rm -f /tmp/kleegr.rdb' > "$to/keys.rdb" || return 1
    [ "$(head -c 5 "$to/keys.rdb")" = REDIS ] || { echo "The keys could not be copied."; return 1; }
    # Keys that live only in memory would be gone if the key store itself restarted. This update doesn't restart it.
  elif [ -z "$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/evolution/instances"}}kept{{end}}{{end}}' "$cid")" ]; then
    echo "The keys are inside the program's own container, so replacing it would lose them."; return 1
  fi
  docker exec "$cid" tar -C /evolution -cf - instances > "$to/instances.tar" 2>/dev/null || return 1
  chmod 600 "$to"/*
  echo "Links copied: $have numbers' links, $(du -sh "$to" | cut -f1), in $to (root only)."
}

case "$MODE" in
  links)
    copy_links "$CID" ;;
  check)
    grep -n "image:" "$FILE"; echo "Check only. Nothing changed." ;;
  switch)
    if ! grep -q "$IMAGE" "$FILE"; then echo "Image line not found in $FILE. Nothing changed."; exit 1; fi
    docker pull "$NEW_IMAGE"; stop_watch
    [ -f "$FILE.before-kleegr" ] || cp "$FILE" "$FILE.before-kleegr"
    sed -i "s#$IMAGE#$NEW_IMAGE#" "$FILE"
    $DC -f "$FILE" up -d --no-deps "$SERVICE"
    sleep "${KLEEGR_WAIT:-20}"
    docker ps --filter "name=$NAME" --format '{{.Names}} {{.Image}} {{.Status}}'
    echo "Switched. To go back: curl ... | bash -s undo" ;;
  undo)
    # Only from the version named: if a go stopped before its swap, the last copy is the one of the update
    # before that, and going back to it would take away more than was meant (calls, for one).
    [ "$IMAGE" = "$NEW_IMAGE" ] || { echo "It runs $IMAGE, not $NEW_IMAGE. Nothing changed. Say: undo kleegr-<the version to leave>."; exit 1; }
    # Of the last go; .before-kleegr is the first server of all, without calls and statuses.
    LAST="$FILE.before-update"; [ -f "$LAST" ] || LAST="$FILE.before-kleegr"
    [ -f "$LAST" ] || { echo "No backup found. Nothing changed."; exit 1; }
    if cmp -s "$LAST" "$FILE"; then echo "It already runs what was there before the last update. Nothing changed."; exit 0; fi
    stop_watch; cp "$LAST" "$FILE"
    $DC -f "$FILE" up -d --no-deps "$SERVICE"
    sleep "${KLEEGR_WAIT:-20}"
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
  go|look|arrived)
    probe() { # $1 = container id. Prints: <baileys version> <status-ack 0/1> <forward refs>
      docker exec "$1" sh -c 'v=$(grep -o "\"version\": *\"[^\"]*\"" node_modules/baileys/package.json | cut -d\" -f4); a=$(grep -c "CB:status" node_modules/baileys/lib/Socket/messages-recv.js); f=$(grep -o forwardMessage -r dist 2>/dev/null | wc -l); g=$(grep -c __kleegrGroupBackoff dist/main.js 2>/dev/null); echo "$v $a $f ${g:-0}"' 2>/dev/null || echo "? 0 0 0"
    }
    probe_image() { # $1 = image
      docker run --rm --entrypoint sh "$1" -c 'v=$(grep -o "\"version\": *\"[^\"]*\"" node_modules/baileys/package.json | cut -d\" -f4); a=$(grep -c "CB:status" node_modules/baileys/lib/Socket/messages-recv.js); f=$(grep -o forwardMessage -r dist 2>/dev/null | wc -l); g=$(grep -c __kleegrGroupBackoff dist/main.js 2>/dev/null); echo "$v $a $f ${g:-0}"' 2>/dev/null || echo "? 0 0 0"
    }
    calls() { # $1 = container id. Kleegr's calls module: 401 = there and locked, 404 = not in this version
      docker exec "$1" node -e 'fetch("http://localhost:"+(process.env.SERVER_PORT||8080)+"/kleegr-calls/x/events").then(r=>console.log(r.status)).catch(()=>console.log("x"))' 2>/dev/null || echo x
    }
    # Every number: its name, whether it is connected right now, and what the server has written down about it.
    # The written-down state survives a restart, so only the live one says whether a number is back.
    # Then: how many messages it has written down, whether WhatsApp has handed over all that waited since it
    # connected (yes, no, or ? when this version can't say), and how many messages came in since then.
    numbers() { # $1 = container id
      docker exec "$1" node -e 'const u="http://localhost:"+(process.env.SERVER_PORT||8080)+"/instance/",o=()=>({headers:{apikey:process.env.AUTHENTICATION_API_KEY},signal:AbortSignal.timeout(8000)});(async()=>{const r=await fetch(u+"fetchInstances",o());if(!r.ok)throw 0;const a=await r.json();for(const i of a){const n=encodeURIComponent(i.name);const s=await fetch(u+"connectionState/"+n,o()).then(r=>r.ok?r.json():null).catch(()=>null);const c=(s&&s.instance)||{},v=c.arrivals;console.log(n,c.state||"none",i.connectionStatus||"none",(i._count&&i._count.Message)||0,v?(v.caughtUp?"yes":"no"):"?",v?v.messages:"?")}})().catch(()=>console.log("x"))' 2>/dev/null || echo x
    }
    # The names of the numbers that are connected right now, one a line; "x" if the server does not answer.
    connected() { local all; all=$(numbers "$1"); if [ "$all" = x ]; then echo x; else printf '%s\n' "$all" | awk '$2=="open"{print $1}'; fi; }
    messages() { numbers "$1" | awk '{n+=$4}END{print n+0}'; }
    # Connected, but WhatsApp hasn't said that everything that waited is in: it may be holding messages back.
    held_back() { numbers "$1" | awk '$2=="open" && $5=="no"{print $1}'; }
    # One line a number: what came in from WhatsApp since it connected, and what was written down since the update.
    arrivals() { # $1 = container id
      numbers "$1" | awk -v before="$LIST" 'BEGIN{n=split(before,l,"\n");for(i=1;i<=n;i++){split(l[i],f," ");had[f[1]]=f[4]}} $2=="open"{printf "  %-40s all that waited: %-4s came in: %-6s written down: %s\n",$1,$5,$6,$4-had[$1]}'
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
      $DC -f "$FILE" up -d --no-deps "$SERVICE" >/dev/null 2>&1 || true
      local cid on left="?"
      for _ in $(seq 1 30); do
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
      arrivals "$cid"
      local held; held=$(held_back "$cid")
      [ -z "$held" ] || echo "LOOK: connected, but WhatsApp still holds messages back for: $(echo $held)"
      echo "RESULT: watched for 30 minutes. All $(howmany "$BEFORE") numbers are on the new version, short drops in that time: $total. New messages: $(($(messages "$cid") - MESSAGES))."
    }
    STEP="${KLEEGR_STEP:-10}"; EVERY="${KLEEGR_EVERY:-20}"; CHECKS=90
    if [ "$MODE" = arrived ]; then
      LIST=""; echo "Every connected number, and what it got (written down: in all):"; arrivals "$CID"; exit 0
    fi
    read -r OV OA OF OG <<< "$(probe "$CID")"
    LIST=$(numbers "$CID")
    BEFORE=$(connected "$CID")
    echo "Old version : baileys $OV, status fix $OA, group guard $OG, forwarding $OF, connected numbers $(howmany "$BEFORE")"
    # With no list from before there is nothing to compare with afterwards.
    [ "$BEFORE" != x ] || { echo "RESULT: the server does not say which numbers are connected. Nothing changed."; exit 1; }
    echo "Every number, whether it is connected now, and its written-down state:"
    printf '%s\n' "$LIST" | awk '{printf "  %-40s %-11s %s\n",$1,$2,$3}'
    # A full disk would stop the database for every number. The new version needs about 1.5 GB, with the copy.
    FREE=$({ df -Pm /var/lib/docker 2>/dev/null || df -Pm /; } | awk 'NR==2{print $4}')
    echo "Free disk space: $FREE MB"
    # At a start the server only connects numbers that are written down as connected.
    SKIPPED=$(printf '%s\n' "$LIST" | awk '$2=="open" && $3!="open" && $3!="connecting"{print $1}')
    [ -z "$SKIPPED" ] || { echo "RESULT: $(howmany "$SKIPPED") connected numbers would not come back by themselves. Nothing changed."; exit 1; }
    [ "$FREE" -ge 4000 ] || { echo "RESULT: too little free disk space. Nothing changed."; exit 1; }
    [ "$MODE" = go ] || { echo "RESULT: looked only. Nothing changed."; exit 0; }
    docker image inspect "$NEW_IMAGE" >/dev/null 2>&1 || docker pull -q "$NEW_IMAGE" >/dev/null || { echo "RESULT: could not download the new version. Nothing changed."; exit 1; }
    read -r NV NA NF NG <<< "$(probe_image "$NEW_IMAGE")"
    echo "New version : baileys $NV, status fix $NA, group guard $NG, forwarding $NF"
    if [ "$NV" != "$OV" ] || [ "$NA" -lt "$OA" ] || { [ "$OG" -gt 0 ] && [ "$NG" -eq 0 ]; } || { [ "$OF" -gt 0 ] && [ "$NF" -eq 0 ]; }; then
      echo "RESULT: the new version is missing something the old one has. Nothing changed."; exit 1
    fi
    if ! grep -q "$IMAGE" "$FILE"; then echo "RESULT: image line not found. Nothing changed."; exit 1; fi
    if [ "$IMAGE" = "$NEW_IMAGE" ]; then echo "RESULT: already on the new version. Nothing changed."; exit 0; fi
    [ -f "$FILE.before-kleegr" ] || cp "$FILE" "$FILE.before-kleegr"
    copy_links "$CID" || { echo "RESULT: the links could not be copied, so nothing was changed."; exit 1; }
    MESSAGES=$(messages "$CID")
    stop_watch; cp "$FILE" "$BACKUP"
    sed -i "s#$IMAGE#$NEW_IMAGE#" "$FILE"
    $DC -f "$FILE" up -d --no-deps "$SERVICE" >/dev/null 2>&1 || put_back "it would not start"
    NOW=x; OFF="$BEFORE"
    for i in $(seq 1 30); do # 5 minutes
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
      declare -p DC FILE BACKUP SERVICE NAME BEFORE LIST STEP EVERY CHECKS MESSAGES
      declare -f numbers connected messages held_back arrivals howmany missing now_running put_back keep_watch
      echo keep_watch; } > "$WATCH"
    nohup setsid bash "$WATCH" > "$DIR/kleegr-watch.log" 2>&1 < /dev/null &
    # "Connected" isn't "gets messages". This doesn't go back by itself: it says which numbers to look at.
    for i in $(seq 1 12); do HELD=$(held_back "$NCID"); [ -n "$HELD" ] || break; sleep "$STEP"; done
    echo "What each number has got from WhatsApp so far:"; arrivals "$NCID"
    [ -z "$HELD" ] || echo "LOOK: connected, but WhatsApp still holds messages back for: $(echo $HELD)"
    echo "RESULT: switched. All $(howmany "$BEFORE") numbers reconnected. Watching for 30 more minutes by itself." ;;
  machine)
    # The database and the key store go down with the machine: they must come up by themselves, and
    # the key store must write its keys to the disk, or every number would need a new scan.
    PROJECT=$(docker inspect -f '{{ index .Config.Labels "com.docker.compose.project" }}' "$CID")
    for c in $(docker ps -q --filter "label=com.docker.compose.project=$PROJECT"); do
      docker inspect -f '{{.Name}}: comes up by itself: {{.HostConfig.RestartPolicy.Name}}' "$c" | sed 's#^/##'
    done
    echo "docker itself comes up with the machine: $(systemctl is-enabled docker 2>/dev/null || echo unknown)"
    REDIS_URI=$(docker exec "$CID" printenv CACHE_REDIS_URI 2>/dev/null || true)
    if [[ "$REDIS_URI" =~ ^redis://(([^:@]*):([^@]*)@)?([^:/]+) ]]; then
      PASS="${BASH_REMATCH[3]}"
      RD=$(docker ps -q --filter "label=com.docker.compose.project=$PROJECT" --filter "label=com.docker.compose.service=${BASH_REMATCH[4]}" | head -1)
      [ -z "$RD" ] || for what in "config get appendonly" "config get save" "config get dir" lastsave; do
        echo "key store, $what: $(docker exec ${PASS:+-e REDISCLI_AUTH="$PASS"} "$RD" redis-cli $what 2>/dev/null | tail -1)"
      done
      [ -z "$RD" ] || docker inspect -f 'key store keeps on the disk: {{range .Mounts}}{{.Destination}} {{end}}' "$RD"
    fi
    echo "the system asks for a restart: $([ -f /var/run/reboot-required ] && echo yes || echo no)"
    WAITING=$(apt list --upgradable 2>/dev/null | grep upgradable || true)
    echo "updates waiting: $(printf '%s' "$WAITING" | grep -c . || true), of these docker's own (they restart every program): $(printf '%s\n' "$WAITING" | grep -Ec '^(docker|containerd)' || true)"
    echo "Machine: looked only. Nothing changed." ;;
  result)
    echo "Image now : $IMAGE"; cat "$DIR/kleegr-watch.log" 2>/dev/null || true
    if pgrep -f "$DIR/kleegr-watch.sh" >/dev/null; then echo "Still watching."; fi ;;
  *) echo "Use: check, inspect, look, machine, arrived, links, go, result, switch or undo"; exit 1 ;;
esac
