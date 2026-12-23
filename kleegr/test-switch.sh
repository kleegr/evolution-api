#!/usr/bin/env bash
# Rehearses switch-image.sh against a made-up docker: nothing here touches a real server.
set -uo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
OLD=ghcr.io/kleegr/evolution-api:kleegr-0000001; NEW=kleegr-0000002
OUT=$(mktemp -d)
rehearse() { # name, what the new version does, what must be said at once, what the watch must say, image at the end, and go or look
  local box; box=$(mktemp -d); mkdir -p "$box/bin" "$box/srv"
  printf 'services:\n  evo:\n    image: %s\n' "$OLD" > "$box/srv/docker-compose.yml"
  echo "$OLD" > "$box/image"; echo 0 > "$box/asked"
  cat > "$box/bin/docker" <<'FAKE'
#!/usr/bin/env bash
B="$(cd "$(dirname "$0")/.." && pwd)"; IMG=$(cat "$B/image"); PLAN=$(cat "$B/plan")
new() { case "$IMG" in *0000002) return 0 ;; esac; return 1; }
names() { # the numbers that are on, by how often we were asked since the switch
  local n; n=$(($(cat "$B/asked") + 1)); echo "$n" > "$B/asked"
  if new; then case "$PLAN" in
    silent) [ "$n" -gt 5 ] && { echo x; return; } ;;
    one_never_back) on one two four; return ;;
    drops_later) [ "$n" -gt 5 ] && { on one three four; return; } ;;
    blinks_once) [ "$n" = 8 ] && { on one two; return; } ;;
    keeps_dropping) [ $((n % 3)) = 0 ] && [ "$n" -gt 3 ] && { on one two; return; } ;;
  esac; fi
  on one two three
}
# The written-down state always says connected here: only the live one may count.
on() { local n live; for n in one two three four gone; do live=none; case " $* " in *" $n "*) live=open ;; esac
  # After its state and count: whether WhatsApp handed over all that waited, and what came in. The old version can't say.
  local got="? ?"; if new; then got="yes 2"; [ "$PLAN$n" != held_backtwo ] || got="no 0"; fi
  if [ "$PLAN" = skipped ] && [ "$n" = two ]; then echo "$n $live close 7 $got"; else echo "$n $live open 7 $got"; fi; done; }
case "$*" in
  "compose version") ;;
  *compose.project*service=pg) [ "$PLAN" = no_copy ] || echo pg ;;
  *compose.project*service=redis) echo redis ;;
  "compose -f "*) sed -n 's/.*image: //p' "$3" > "$B/image"; echo 0 > "$B/asked"; echo "up $(cat "$B/image")" >> "$B/log" ;;
  "ps --format {{.ID}} {{.Image}}") echo "c1 $IMG" ;;
  "ps --format {{.Names}} {{.Image}} {{.Status}}") echo "evolution $IMG Up" ;;
  "ps -q --filter name="*) echo c1 ;;
  "ps -q --filter label=com.docker.compose.project=srv") printf 'c1\npg\nredis\n' ;;
  "inspect -f {{.Name}}: comes up"*) echo "/${*: -1}: comes up by itself: always" ;;
  "inspect -f key store keeps"*) echo "key store keeps on the disk: /data" ;;
  "exec redis redis-cli config get appendonly") printf 'appendonly\nyes\n' ;;
  "exec redis redis-cli "*) printf 'x\n1\n' ;;
  "inspect -f {{.Config.Image}} c1") echo "$IMG" ;;
  "inspect -f {{.Name}} c1") echo /evo ;;
  "inspect -f {{.RestartCount}} c1") if new && [ "$PLAN" = crashes ] && [ "$(cat "$B/asked")" -gt 4 ]; then echo 2; else echo 0; fi ;;
  *working_dir*) echo "$B/srv" ;;
  *config_files*) echo "$B/srv/docker-compose.yml" ;;
  *compose.service*) echo evo ;;
  "pull "*) ;;
  "run "*|"exec c1 sh "*) echo "7.0.0 1 5 1" ;;
  *kleegr-calls*) if [ "$PLAN" = wrong_image ]; then echo 404; else echo 401; fi ;;
  *fetchInstances*) names ;;
  "exec c1 printenv DATABASE_CONNECTION_URI") echo "postgresql://evo:secret@pg:5432/evo?schema=evolution_api" ;;
  "exec c1 printenv CACHE_REDIS_ENABLED") echo true ;;
  "exec c1 printenv CACHE_REDIS_URI") echo "redis://redis:6379/6" ;;
  *compose.project*) echo srv ;;
  "exec pg pg_dump "*) echo dump ;;
  "exec -i pg pg_restore "*) cat >/dev/null; printf 'noiseKey\nnoiseKey\nnoiseKey\n' ;;
  "exec pg psql "*table_schema*) echo evolution_api ;;
  "exec pg psql "*) echo 3 ;;
  "exec redis sh -c "*) printf 'REDIS0011' ;;
  "exec c1 tar "*) echo tar ;;
  "image inspect "*) exit 1 ;;
  *) echo "unexpected: $*" >> "$B/log"; exit 1 ;;
esac
FAKE
  cat > "$box/bin/df" <<'FAKE'
#!/usr/bin/env bash
free=30000; [ "$(cat "$(dirname "$0")/../plan")" != full_disk ] || free=900
printf 'Filesystem 1M-blocks Used Available Capacity Mounted\n/dev/x 80000 1 %s 1%% /\n' "$free"
FAKE
  chmod +x "$box"/bin/*; echo "$2" > "$box/plan"
  local said later="" image
  # undo starts from a finished update: its copy of the old file lies there, and the very first one too.
  if [ "${6:-go}" = undo ] && [ "$2" = stopped ]; then # the go before it stopped before its swap: the copy is an update older
    sed 's/0000001/0000000/' "$box/srv/docker-compose.yml" > "$box/srv/docker-compose.yml.before-update"
  elif [ "${6:-go}" = undo ]; then
    cp "$box/srv/docker-compose.yml" "$box/srv/docker-compose.yml.before-update"; sed 's/0000001/0000000/' "$box/srv/docker-compose.yml" > "$box/srv/docker-compose.yml.before-kleegr"
    sed -i 's/0000001/0000002/' "$box/srv/docker-compose.yml"; echo "${OLD/0000001/0000002}" > "$box/image"
  fi
  said=$(PATH="$box/bin:$PATH" KLEEGR_LINKS="$box/links" KLEEGR_STEP=0.02 KLEEGR_EVERY=0.02 KLEEGR_WAIT=0 bash "$HERE/switch-image.sh" "${6:-go}" "$NEW" 2>&1)
  if [ -n "$4" ]; then
    for _ in $(seq 1 300); do later=$(cat "$box/srv/kleegr-watch.log" 2>/dev/null); [[ "$later" == *RESULT* ]] && break; sleep 0.1; done
  fi
  image=$(cat "$box/image")
  if [[ "$said" == *"$3"* ]] && [[ "$later" == *"$4"* ]] && [[ "$image" == *"$5" ]] && ! grep -qs unexpected "$box/log" && { [[ "${6:-go}" =~ ^(go|undo)$ ]] || { [ ! -e "$box/links" ] && [ ! -e "$box/log" ]; }; }; then
    echo "PASS  $1"
  else
    echo "FAIL  $1"; echo "$said"; echo "watch: $later"; echo "image: $image"; cat "$box/log"
  fi
  rm -r "$box"
}
rehearse "a good version stays" good "All 3 numbers reconnected" "All 3 numbers are on the new version, short drops in that time: 0" 0000002 > "$OUT/a-good-version-stays" 2>&1 &
rehearse "a number that blinks once is no reason to go back" blinks_once "All 3 numbers reconnected" "short drops in that time: 1" 0000002 > "$OUT/a-number-that-blinks-once-is-no-reason-to-go-back" 2>&1 &
rehearse "no copy of the links, no update" no_copy "the links could not be copied, so nothing was changed" "" 0000001 > "$OUT/no-copy-of-the-links-no-update" 2>&1 &
rehearse "a connected number that a start would skip" skipped "1 connected numbers would not come back by themselves. Nothing changed" "" 0000001 > "$OUT/a-connected-number-that-a-start-would-skip" 2>&1 &
rehearse "a number that never comes back" one_never_back "1 of 3 numbers did not reconnect). The old version is back on; numbers from before that are still off: 0" "" 0000001 > "$OUT/a-number-that-never-comes-back" 2>&1 &
rehearse "the calls module is missing" wrong_image "the calls module answered 404" "" 0000001 > "$OUT/the-calls-module-is-missing" 2>&1 &
rehearse "a number drops later and stays off, while another was linked" drops_later "All 3 numbers reconnected" "a number stayed off for 3 minutes). The old version is back on; numbers from before that are still off: 0" 0000001 > "$OUT/a-number-drops-later-and-stays-off-while-another-was-linked" 2>&1 &
rehearse "a number keeps dropping" keeps_dropping "All 3 numbers reconnected" "a number kept dropping). The old version is back on" 0000001 > "$OUT/a-number-keeps-dropping" 2>&1 &
rehearse "it stops answering" silent "All 3 numbers reconnected" "it stopped answering). The old version is back on" 0000001 > "$OUT/it-stops-answering" 2>&1 &
rehearse "it crashes and restarts" crashes "All 3 numbers reconnected" "it crashed and restarted). The old version is back on" 0000001 > "$OUT/it-crashes-and-restarts" 2>&1 &
rehearse "too little disk space" full_disk "too little free disk space. Nothing changed" "" 0000001 > "$OUT/too-little-disk-space" 2>&1 &
rehearse "looking changes nothing and copies nothing" good "looked only. Nothing changed" "" 0000001 look > "$OUT/looking-changes-nothing" 2>&1 &
rehearse "looking at the machine changes nothing" good "key store, config get appendonly: yes" "" 0000001 machine > "$OUT/looking-at-the-machine" 2>&1 &
rehearse "undo brings back the version of before the last update, not the first one" good "Back on the old image" "" 0000001 undo > "$OUT/undo" 2>&1 &
rehearse "a number that is connected and gets nothing is named, at once and after the half hour" held_back "LOOK: connected, but WhatsApp still holds messages back for: two" "LOOK: connected, but WhatsApp still holds messages back for: two" 0000002 > "$OUT/held-back" 2>&1 &
rehearse "undo after a go that never swapped changes nothing" stopped "not ghcr.io/kleegr/evolution-api:kleegr-0000002. Nothing changed" "" 0000001 undo > "$OUT/undo-early" 2>&1 &
wait
cat "$OUT"/*
! grep -q "^FAIL" "$OUT"/* && [ "$(grep -h "^PASS" "$OUT"/* | wc -l)" = "$(grep -c '^rehearse "' "$0")" ]
