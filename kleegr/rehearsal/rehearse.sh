#!/usr/bin/env bash
# The whole update, with the real old and new programs, a real database and key store, and a made-up WhatsApp:
# usage: rehearse.sh <old image> <new image> <part>    needs docker, node and MODULES (a node_modules with baileys and ws)
# parts, each from a fresh old version: switch (old -> new, the watch, new -> old), away (a number drops afterwards),
# unreachable (WhatsApp can't be reached during the switch), copy (a lost link comes back from the copy),
# messages (what comes in, old against new), nothing (a number is connected and gets nothing: it must be named),
# again (somebody's WhatsApp Web asks for messages again, old against new), restart (the whole machine: database and key store too).
set -euo pipefail
OLD="$1"; NEW="$2"; PART="$3"; cd "$(dirname "$0")"; SWITCH="$PWD/../switch-image.sh"
export TLS=${TLS:-$(mktemp -d)} MODULES KLEEGR_LINKS=${KLEEGR_LINKS:-$(mktemp -d)} KLEEGR_EVERY=2 KLEEGR_STEP=5
export KEPT="$TLS/numbers.json" SEEN=http://localhost:8081
openssl req -x509 -newkey rsa:2048 -nodes -days 2 -keyout "$TLS/key.pem" -out "$TLS/cert.pem" -subj /CN=web.whatsapp.com -addext "subjectAltName=DNS:web.whatsapp.com" 2>/dev/null
chmod 644 "$TLS"/*
sed -i "s#image: ghcr.io/kleegr/evolution-api:.*#image: $OLD#" docker-compose.yaml
say() { echo; echo "=== $*"; }
fail() { echo "FAIL  $*"; docker compose logs --tail 25 whatsapp; docker compose logs --tail 80 evolution-api; exit 1; }
part() { [ "$PART" = "$1" ]; }
ok() { echo "PASS  $*"; }
seen() { curl -s localhost:8081/seen; }
links() { seen | jq -r '.[]|[.number,.link,.device]|@tsv'; }
running() { docker inspect -f '{{.Config.Image}}' evolution-api; }
sql() { docker compose exec -T postgres psql -U evolution -d evolution -Atc "SET search_path TO evolution_api; $1" | grep -v ^SET; }
stored() { sql 'select i.name, i."connectionStatus", md5(s.creds::jsonb #>> '"'{}'"') from "Instance" i left join "Session" s on s."sessionId"=i.id order by 1'; }
schema() { docker compose exec -T postgres pg_dump -U evolution -d evolution -s | grep -v '^\\\(un\)\?restrict' | md5sum; sql 'select migration_name from _prisma_migrations order by 1' | md5sum; }
# Sorted, because the key store gives them in any order it likes.
chats() { local id; for id in $(sql 'select id from "Instance" order by name'); do docker compose exec -T redis redis-cli -n 6 --raw HGETALL "evolution:instance:$id" | paste - - | grep '^session-912' | sort | sed "s/^/$id /"; done; }
# Messages can take 20 seconds after a sign-in: the program first waits for old history, as on the live server.
stored_ids() { sql "select key->>'id' from \"Message\" where key->>'id' like '$1' order by 1" || true; }
came() { for _ in $(seq 1 45); do [ "$(stored_ids "$1" | wc -l)" -ge "$2" ] && return 0; sleep 1; done; return 1; }
wait_for() { for _ in $(seq 1 90); do [ "$(links | wc -l)" = "$1" ] && return 0; sleep 1; done; return 1; }
up() { for _ in $(seq 1 90); do curl -sf -H 'apikey: rehearsal' localhost:8080/instance/fetchInstances >/dev/null && return 0; sleep 1; done; return 1; }

say "The old version, with five numbers: four connected, one down since long ago"
docker compose up -d --quiet-pull; up || fail "the old version doesn't start"
node seed.mjs; docker compose restart evolution-api >/dev/null 2>&1
wait_for 4 || fail "the old version doesn't connect the stored links: $(seen)"
LINKS=$(links); SCHEMA=$(schema); CHATS=$(chats); STORED=$(stored | cut -d'|' -f1,2); LOGINS=$(seen | jq 'map(.logins)|add')
echo "$LINKS" | cut -c1-40; [ "$(echo "$CHATS" | wc -l)" = 15 ] || fail "the chats' keys can't be read: $CHATS"
ok "four numbers are on, each with its own link"

DIR=$PWD
if part switch; then
say "Old to new"
bash "$SWITCH" go "${NEW##*:}" | tee /tmp/go.txt
grep -q "All 4 numbers reconnected" /tmp/go.txt || fail "the switch didn't say all is back"
[ "$(running)" = "$NEW" ] || fail "the new version isn't running"
[ "$(links)" = "$LINKS" ] || fail "other links than before"
[ "$(seen | jq 'map(.logins)|add')" -gt "$LOGINS" ] || fail "nobody signed in again, so nothing was proven"
[ "$(schema)" = "$SCHEMA" ] || fail "the database's shape changed"
[ "$(chats)" = "$CHATS" ] || { diff <(echo "$CHATS") <(chats); fail "the chats' keys changed"; }
[ "$(stored | cut -d'|' -f1,2)" = "$STORED" ] || fail "the written-down states changed: $(stored)"
[ "$(curl -s -o /dev/null -w '%{http_code}' localhost:8080/kleegr-calls/one/events)" = 401 ] || fail "calls aren't locked"
ok "the same four links are back, the database has the same shape, chats' keys are untouched, calls are off"

say "A real message to every number: connected isn't enough"
node talk.mjs "$MODULES/.." EACH; came 'EACH_' 4 || fail "not every number got its message: $(stored_ids 'EACH_')"
[ "$(sql "select count(distinct \"instanceId\") from \"Message\" where key->>'id' like 'EACH_'")" = 4 ] || fail "not one a number"
bash "$SWITCH" arrived | tee /tmp/arrived.txt; [ "$(grep -c "all that waited: yes *came in: 1 *written down: 1" /tmp/arrived.txt)" = 4 ] || fail "the look at what arrived doesn't say so"
ok "each of the four numbers got a message, and the script shows it"

say "The 30-minute watch, sped up"
for _ in $(seq 1 240); do grep -q RESULT "$DIR/kleegr-watch.log" 2>/dev/null && break; sleep 1; done
cat "$DIR/kleegr-watch.log"; grep -q "watched for 30 minutes" "$DIR/kleegr-watch.log" || fail "the watch"
ok "the watch ends well"

say "New back to old, by hand"
cp docker-compose.yaml.before-update docker-compose.yaml; docker compose up -d evolution-api >/dev/null 2>&1
[ "$(running)" = "$OLD" ] || fail "the old version isn't running"; up; wait_for 4 || fail "the old version can't read what the new one left: $(seen)"
[ "$(links)" = "$LINKS" ] || fail "other links than before"
[ "$(schema)" = "$SCHEMA" ] && [ "$(chats)" = "$CHATS" ] || fail "the stored data changed"
ok "the old version reads everything the new one left behind"
fi

if part away; then
say "To new, and one number stays away: the old version must come back by itself"
bash "$SWITCH" go "${NEW##*:}" | tail -1
curl -s "localhost:8081/remove?number=15550000003" >/dev/null
for _ in $(seq 1 240); do grep -q RESULT "$DIR/kleegr-watch.log" 2>/dev/null && break; sleep 1; done
cat "$DIR/kleegr-watch.log"; grep -q "a number stayed off" "$DIR/kleegr-watch.log" || fail "the watch saw nothing"
[ "$(running)" = "$OLD" ] || fail "the old version isn't back"
ok "the old version came back by itself"
fi

if part unreachable; then
say "WhatsApp can't be reached during the switch: it must go back, and the numbers must return"
( while [ "$(running 2>/dev/null)" != "$NEW" ]; do sleep 0.2; done; curl -s "localhost:8081/down?is=1" >/dev/null
  while [ "$(running 2>/dev/null)" != "$OLD" ]; do sleep 0.5; done; curl -s "localhost:8081/down?is=0" >/dev/null ) &
KLEEGR_STEP=1 bash "$SWITCH" go "${NEW##*:}" | tee /tmp/go.txt || true
grep -q "The old version is back on" /tmp/go.txt || fail "it didn't go back"
[ "$(running)" = "$OLD" ] || fail "the old version isn't running"; wait_for 4 || fail "the numbers didn't return: $(seen)"
[ "$(links)" = "$LINKS" ] || fail "other links than before"
ok "it went back within the time limit and the numbers returned"
fi

if part copy; then
say "A link that got lost comes back from the copy"
bash "$SWITCH" links
COPY=$(ls -d "$KLEEGR_LINKS"/kleegr-links-* | head -1); ls -l "$COPY"
[ "$(stat -c %a "$COPY")" = 700 ] && [ -z "$(find "$COPY" -type f ! -perm 600)" ] || fail "others can read the copy"
docker compose stop evolution-api >/dev/null 2>&1
sql "delete from \"Session\" where \"sessionId\"=(select id from \"Instance\" where name='one')" || true
docker compose exec -T postgres pg_restore -a -t Session -f - < "$COPY/database.dump" | grep "^COPY\|noiseKey\|^\\\\\\." > /tmp/rows.sql
{ echo 'SET search_path TO evolution_api; CREATE TEMP TABLE back (LIKE "Session"); '; sed 's/^COPY [^(]*/COPY back /' /tmp/rows.sql; echo 'INSERT INTO "Session" SELECT * FROM back ON CONFLICT DO NOTHING;'; } | docker compose exec -T postgres psql -U evolution -d evolution -v ON_ERROR_STOP=1 -q
docker compose start evolution-api >/dev/null 2>&1; up; wait_for 4 || fail "the copy doesn't bring the link back: $(seen)"
[ "$(links)" = "$LINKS" ] || fail "another link than before"
ok "the copy brings a lost link back, with no new scan"
fi

if part messages; then
# What the server wrote down: the message's id, and whether its secret came along.
rows() { sql "select key->>'id', (message->'messageContextInfo'->'messageSecret') is not null, message->'extendedTextMessage'->>'backgroundArgb' from \"Message\" where key->>'id' like '%$1' order by 1" || true; }
say "The old version: a hello, a status, and what the own phone sends"
node talk.mjs "$MODULES/.." OLD; came "%OLD" 3 || true; sleep 2; rows OLD
[ "$(rows OLD)" = "$(printf 'AGAINOLD|f|\nHELLOOLD|f|\nPHONEOLD|f|')" ] || fail "the old version isn't what we think it is"
ok "before: the status is thrown away, the own phone's message has no secret"
bash "$SWITCH" go "${NEW##*:}" | tail -1; wait_for 4 || fail "the numbers aren't back"
say "The new version: the same"
node talk.mjs "$MODULES/.." NEW; came "%NEW" 4 || true; sleep 2; rows NEW
[ "$(rows NEW)" = "$(printf 'AGAINNEW|f|\nHELLONEW|f|\nPHONENEW|t|\nSTATUSNEW|f|4278881656')" ] || fail "the new version doesn't do what it should"
[ "$(links)" = "$LINKS" ] || fail "other links than before"
ok "after: the status comes in with its colour, only where the number takes them; the secret is there; the rest as before"
fi

if part nothing; then
say "One number connects and gets nothing, because WhatsApp holds everything back"
curl -s "localhost:8081/hold?number=15550000003&is=1" >/dev/null
bash "$SWITCH" go "${NEW##*:}" | tee /tmp/go.txt
grep -q "All 4 numbers reconnected" /tmp/go.txt || fail "it isn't even connected"
grep -q "^LOOK: connected, but WhatsApp still holds messages back for: three$" /tmp/go.txt || fail "nobody would have noticed"
curl -s "localhost:8081/hold?number=15550000003&is=0" >/dev/null
ok "the number that gets nothing is named, the others aren't"
fi

if part again; then
say "The old version: somebody's WhatsApp Web asks for each message again"
node again.mjs "$MODULES/.." 15550000009 | grep -v Closing | tee /tmp/old.txt
grep -qF 'edit | first: edit of the words: Moshe at 4 mark 1 | again: ""' /tmp/old.txt && grep -qF 'gone | first: delete of the wrong one mark 7 | again: ""' /tmp/old.txt || fail "the old version isn't what we think it is"
ok "before: an edit and a delete are answered with an empty message"
bash "$SWITCH" go "${NEW##*:}" | tail -1; wait_for 4 || fail "the numbers aren't back"
say "The new version: the same"
node again.mjs "$MODULES/.." 15550000008 | grep -v Closing | tee /tmp/new.txt
diff /tmp/new.txt - <<'END' || fail "the new version doesn't do what it should"
words | first: "Come at 3" | again: "@15550000008 at 4"
photo | first: photo "us" key of 32 bytes | again: photo "us" key of 32 bytes, the same photo
reply | first: "All of us" quoting "Come at 3" | again: "All of us" quoting "Come at 3"
edit | first: edit of the words: @15550000008 at 4 with a tag mark 1 | again: edit of the words: @15550000008 at 4 with a tag mark 1
gone | first: delete of the wrong one mark 7 | again: delete of the wrong one mark 7
wrong | first: "Wrong chat" | again: nothing came
edit, asked from the hidden id | edit of the words: @15550000008 at 4 with a tag mark 1
words, asked by somebody else | nothing came
edit, asked by somebody else | nothing came
gone, asked by somebody else | nothing came
edit of a deleted one | nothing came
their own message | nothing came
END
sql "select message->>'conversation', message->'extendedTextMessage' is null from \"Message\" where message->>'conversation' like '%at 4' order by 1"
ok "after: each comes again as it was, an edit keeps its tag, what was deleted stays away, and nobody gets what wasn't sent to them"
fi

if part restart; then
bash "$SWITCH" go "${NEW##*:}" | tail -1; wait_for 4 || fail "the numbers aren't back"; CHATS=$(chats)
say "The whole machine restarts: the program, the database and the key store go down and come up"
docker compose stop evolution-api redis postgres >/dev/null 2>&1; docker compose start postgres redis >/dev/null 2>&1; sleep 3; docker compose start evolution-api >/dev/null 2>&1
wait_for 4 || fail "the numbers didn't return: $(seen)"
[ "$(links)" = "$LINKS" ] || fail "other links than before"
[ "$(chats)" = "$CHATS" ] || { diff <(echo "$CHATS") <(chats); fail "the chats' keys changed"; }
ok "the same links are back after a restart of everything"
fi
echo; echo "PASSED: $PART"
