#!/usr/bin/env bash
# Rehearses host/continuous-backup.sh with invented data, and measures it:
#
#   rehearse.sh POSTGRES_IMAGE
#
# Servers, each a container with systemd and a Docker engine of its own, two storages and the
# instance's own object store. Server one runs the backup and writes until it is killed.
# Server two is rebuilt from the first storage and takes over. Server three is rebuilt up to a gap
# and takes over, so that the storages hold later WAL of an abandoned timeline. Server four is
# rebuilt from the copy after the first storage is gone, and dies while it takes over: server five
# must have what it wrote. In between: a storage that is down for so
# long that WAL is dropped, a rollback to an image without pgBackRest, a wrong key, turning it off
# and on, and a look at every byte the storages hold.
#
# REHEARSAL_ROWS (default 400000, about 200 MB) sizes the database.
# REHEARSAL_WAL_SEGMENTS (default 0) forces that many segments since the base backup.
# Needs Docker with privileged containers, and openssl. Removes what it made; REHEARSAL_KEEP=1
# leaves it.
set -euo pipefail

[[ $# -eq 1 ]] || { echo "usage: rehearse.sh POSTGRES_IMAGE" >&2; exit 2; }
postgres_image="$1"
rows="${REHEARSAL_ROWS:-400000}"
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
kit_dir="$(cd "$here/../.." && pwd)"
s3_image=versity/versitygw:v1.12.0
rclone_image="$(sed -n 's/^rclone_image=.*:-\(.*\)}"$/\1/p' "$kit_dir/host/continuous-backup.sh")"
# Instead of 4 GiB, so that a few segments fill the queue.
queue_max_mib=160
id="rehearsal-$$"
scratch="$(mktemp -d)"
app=/opt/vivd-catalyst/rehearsal
env_file=/etc/vivd-catalyst/rehearsal/app.env
objects=/var/lib/vivd-catalyst/rehearsal/execution-workspaces/objects
writer=""

cleanup() {
  local status=$?
  [[ -z "$writer" ]] || kill "$writer" 2> /dev/null || true
  if [[ "${REHEARSAL_KEEP:-}" == 1 ]]; then
    echo "Kept: containers and volumes named $id-*, files in $scratch"
    return
  fi
  docker ps -aq --filter "label=rehearsal=$id" | xargs docker rm --force --volumes > /dev/null 2>&1 || true
  docker volume ls -q --filter "label=rehearsal=$id" | xargs docker volume rm > /dev/null 2>&1 || true
  docker network rm "$id" > /dev/null 2>&1 || true
  docker rmi "$id-host" "$id-postgres" "$id-old" "$id-rclone" > /dev/null 2>&1 || true
  rm -rf "$scratch"
  exit "$status"
}
trap cleanup EXIT

say() { printf '\n== %s (%s)\n' "$*" "$(date -u +%H:%M:%S)"; }
fail() {
  echo "rehearsal: FAILED: $*" >&2
  exit 1
}
ok() { echo "ok: $*"; }
same() {
  [[ "$2" == "$3" ]] || fail "$1: expected \"$3\", got \"$2\""
  ok "$1"
}

# --- The world: certificates, storages, servers ------------------------------------------------

say "Preparing"
openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj "/CN=rehearsal CA" \
  -keyout "$scratch/ca.key" -out "$scratch/ca.crt" 2> /dev/null
openssl req -newkey rsa:2048 -nodes -subj "/CN=storage" -keyout "$scratch/tls.key" \
  -out "$scratch/tls.csr" 2> /dev/null
printf 'subjectAltName=DNS:*.storage.test' > "$scratch/san"
openssl x509 -req -days 2 -in "$scratch/tls.csr" -CA "$scratch/ca.crt" -CAkey "$scratch/ca.key" \
  -CAcreateserial -extfile "$scratch/san" -out "$scratch/tls.crt" 2> /dev/null
chmod 0644 "$scratch"/*

# The images under test, which also trust the rehearsal's own CA.
docker build -q -t "$id-host" -f "$here/host.Dockerfile" "$here" > /dev/null
docker build -q -t "$id-postgres" -f - "$scratch" > /dev/null <<DOCKER
FROM $postgres_image
COPY ca.crt /usr/local/share/ca-certificates/rehearsal.crt
RUN update-ca-certificates
DOCKER
docker build -q -t "$id-old" - > /dev/null <<DOCKER
FROM $id-postgres
RUN rm /usr/bin/pgbackrest
DOCKER
docker build -q -t "$id-rclone" -f - "$scratch" > /dev/null <<DOCKER
FROM $rclone_image
COPY ca.crt /tmp/ca.crt
RUN cat /tmp/ca.crt >> /etc/ssl/certs/ca-certificates.crt
DOCKER
# The storages have fixed addresses outside the range for other containers, and the servers know
# them from their hosts file. Otherwise one that was down can come back under another address, or
# its name stay unknown to a server's DNS cache, and the backup could not recover.
# 198.18.0.0/15 is reserved for tests.
subnet="198.18.$(($$ % 256))"
docker network create --label "rehearsal=$id" --subnet "$subnet.0/24" --ip-range "$subnet.128/25" "$id" > /dev/null

storage_volume() { echo "$id-$1"; }
address=10 hosts=()
for storage in storage-one storage-two files; do
  address=$((address + 1))
  hosts+=(--add-host "$storage.storage.test:$subnet.$address")
  docker volume create --label "rehearsal=$id" "$(storage_volume "$storage")" > /dev/null
  docker run --detach --label "rehearsal=$id" --name "$id-$storage" --network "$id" \
    --ip "$subnet.$address" --network-alias "$storage.storage.test" -v "$(storage_volume "$storage"):/data" -v "$scratch:/tls:ro" \
    -e "ROOT_ACCESS_KEY=$storage-access" -e "ROOT_SECRET_KEY=$storage-secret-for-tests" \
    "$s3_image" --port :443 --cert /tls/tls.crt --key /tls/tls.key --quiet posix /data > /dev/null
done
# rclone from outside the servers, as the instance's application would write its files.
files_rclone() {
  docker run --rm -i --network "$id" -e RCLONE_LOG_LEVEL=ERROR -e RCLONE_CONFIG_FILES_TYPE=s3 \
    -e RCLONE_CONFIG_FILES_PROVIDER=Other -e RCLONE_CONFIG_FILES_ENDPOINT=https://files.storage.test \
    -e RCLONE_CONFIG_FILES_ACCESS_KEY_ID=files-access \
    -e RCLONE_CONFIG_FILES_SECRET_ACCESS_KEY=files-secret-for-tests \
    ${mount[@]+"${mount[@]}"} "$id-rclone" "$@"
}
mount=()
in_storage() {
  docker run --rm --entrypoint sh -v "$(storage_volume "$1"):/data" "$id-rclone" -euc "$2"
}
for storage in storage-one storage-two; do in_storage "$storage" 'mkdir -p /data/backup'; done
in_storage files 'mkdir -p /data/documents /data/documents-rebuilt /data/documents-gap /data/documents-copy /data/documents-last'

key="$(openssl rand -hex 32)"
on() {
  local server="$1"
  shift
  docker exec -i "$id-$server" "$@"
}
# start_server NAME BUCKET: an empty server with the app directory a deploy would leave, and the
# env file from the password manager.
start_server() {
  local server="$1" file name
  docker run --detach --privileged --cgroupns=private --label "rehearsal=$id" \
    --name "$id-$server" --hostname "$server" --network "$id" "${hosts[@]}" --tmpfs /run --tmpfs /run/lock \
    -v /var/lib/docker -v /var/lib/containerd "$id-host" > /dev/null
  for _ in $(seq 60); do
    on "$server" docker info > /dev/null 2>&1 < /dev/null && break
    sleep 1
  done
  docker save "$id-postgres" "$id-rclone" | on "$server" docker load > /dev/null
  on "$server" docker tag "$id-postgres" rehearsal-postgres < /dev/null
  on "$server" mkdir -p "$app/deploy/systemd" "${env_file%/*}" < /dev/null
  on "$server" sh -c "cat > $app/docker-compose.prod.yml" < "$here/docker-compose.prod.yml"
  for file in continuous-backup.sh systemd/continuous-backup.{service,timer} systemd/base-backup.{service,timer}; do
    name="$app/${file/systemd\//deploy/systemd/vivd-catalyst-rehearsal-}"
    sed -e 's/@INSTANCE@/rehearsal/g' -e 's/@INSTANCE_TITLE@/Rehearsal/g' \
      -e "s#^rclone_image=.*#rclone_image=$id-rclone#" \
      -e "s#^queue_max_mib=.*#queue_max_mib=$queue_max_mib#" "$kit_dir/host/$file" \
      | on "$server" sh -c "cat > $name"
  done
  on "$server" chmod +x "$app/continuous-backup.sh" < /dev/null
  on "$server" sh -c "cat > $env_file" <<ENV
POSTGRES_USER=agent_chat
POSTGRES_PASSWORD=invented-password
POSTGRES_DB=agent_chat
DOCUMENT_OBJECT_STORE_ENDPOINT=https://files.storage.test
DOCUMENT_OBJECT_STORE_REGION=us-east-1
AWS_ACCESS_KEY_ID=files-access
AWS_SECRET_ACCESS_KEY=files-secret-for-tests
CONTINUOUS_BACKUP_KEY=$key
CONTINUOUS_BACKUP_ENDPOINT=https://storage-one.storage.test
CONTINUOUS_BACKUP_BUCKET=backup
CONTINUOUS_BACKUP_REGION=us-east-1
CONTINUOUS_BACKUP_ACCESS_KEY_ID=storage-one-access
CONTINUOUS_BACKUP_SECRET_ACCESS_KEY=storage-one-secret-for-tests
CONTINUOUS_BACKUP_COPY_ENDPOINT=https://storage-two.storage.test
CONTINUOUS_BACKUP_COPY_BUCKET=backup
CONTINUOUS_BACKUP_COPY_REGION=us-east-1
CONTINUOUS_BACKUP_COPY_ACCESS_KEY_ID=storage-two-access
CONTINUOUS_BACKUP_COPY_SECRET_ACCESS_KEY=storage-two-secret-for-tests
CONTINUOUS_BACKUP_FILES="documents=s3:$2 workspaces=$objects"
CONTINUOUS_BACKUP_MAX_AGE_MINUTES=3
ENV
}
backup() {
  local server="$1"
  shift
  on "$server" "$app/continuous-backup.sh" "$@" < /dev/null
}
sql() {
  on "$1" docker exec -i rehearsal-postgres-1 psql -X -q -At -v ON_ERROR_STOP=1 -U agent_chat -d "$2"
}
compose() {
  local server="$1"
  shift
  on "$server" docker compose --env-file "$env_file" -f "$app/docker-compose.prod.yml" "$@" < /dev/null
}
# How many segments Postgres still has to hand over.
waiting_wal() {
  sql "$1" agent_chat <<< "select count(*) from pg_ls_archive_statusdir() where name like '%.ready'"
}
# wal_segments SERVER COUNT: that many segments with a row in each, all at once.
wal_segments() {
  sql "$1" agent_chat <<SQL
do \$\$ begin for n in 1..$2 loop
  insert into segments values (repeat(md5(n::text), 100)); perform pg_switch_wal(); commit;
end loop; end \$\$;
SQL
}
# What must be the same after a rebuild: roles, and every database but the running marks.
fingerprint() {
  local server="$1" database
  on "$server" docker exec rehearsal-postgres-1 pg_dumpall -U agent_chat --globals-only < /dev/null \
    | grep -v '^.\(un\)\{0,1\}restrict ' | openssl sha256
  for database in agent_chat catalyst_ds_one catalyst_ds_two; do
    printf '%s ' "$database"
    on "$server" docker exec rehearsal-postgres-1 pg_dump -U agent_chat --exclude-table-data=marks \
      --exclude-table-data=marks_id_seq "$database" < /dev/null \
      | grep -v '^.\(un\)\{0,1\}restrict ' | openssl sha256
  done
}
file_list() {
  local server="$1" bucket="$2"
  files_rclone md5sum "files:$bucket" --exclude "/live/**" < /dev/null | sort -k2
  on "$server" sh -c "cd $objects && find . -type f -not -path './live/*' -exec md5sum {} + | sort -k2; stat -c '%u %a %n' owned/file" < /dev/null
}
# Writes one row and, every fifth time, one file to each place, and logs what was committed.
start_writer() {
  local server="$1" bucket="$2"
  (
    n=0
    while :; do
      n=$((n + 1))
      sql "$server" agent_chat <<< "insert into marks default values returning id, extract(epoch from at)" \
        >> "$scratch/marks" 2> /dev/null || exit 0
      if ((n % 5 == 0)); then
        on "$server" sh -c "mkdir -p $objects/live && echo $n > $objects/live/$n" < /dev/null 2> /dev/null || exit 0
        echo "$n" | files_rclone rcat "files:$bucket/live/$n" 2> /dev/null || exit 0
        echo "$n $(date +%s)" >> "$scratch/files-written"
      fi
      sleep 0.2
    done
  ) &
  writer=$!
}
power_off() {
  docker kill --signal KILL "$id-$1" > /dev/null
  killed="$(date +%s)"
  kill "$writer" 2> /dev/null || true
  wait "$writer" 2> /dev/null || true
  writer=""
}

# --- Server one: turn it on, lose a storage for a while, die ----------------------------------

say "Server one: an instance with invented data"
start_server one documents
compose one up -d --wait --quiet-pull postgres
sql one agent_chat <<SQL
create table marks (id bigserial primary key, at timestamptz not null default clock_timestamp());
create table segments (body text not null);
create table messages (id bigint primary key, body text not null);
insert into messages select n, 'PLAINTEXT-MARKER message ' || n || ' ' || repeat(md5(n::text), 10) from generate_series(1, $rows) n;
create role catalyst_ds_one_owner login password 'invented-store-password' nosuperuser;
create role catalyst_ds_one_reader nologin;
grant catalyst_ds_one_reader to catalyst_ds_one_owner;
alter role catalyst_ds_one_owner set statement_timeout = '30s';
create database catalyst_ds_one owner catalyst_ds_one_owner;
create database catalyst_ds_two;
SQL
sql one catalyst_ds_one <<SQL
create extension vector;
create table chunks (id int primary key, embedding halfvec(3));
insert into chunks select n, format('[%s,%s,1]', n % 7, n % 11)::halfvec from generate_series(1, 5000) n;
create index on chunks using hnsw (embedding halfvec_cosine_ops);
alter table chunks owner to catalyst_ds_one_owner;
SQL
sql one catalyst_ds_two <<< "create table clients (name text); insert into clients select 'PLAINTEXT-MARKER client ' || n from generate_series(1, 1000) n"
mkdir -p "$scratch/seed/PLAINTEXT-MARKER folder"
for n in $(seq 300); do echo "PLAINTEXT-MARKER file $n" > "$scratch/seed/PLAINTEXT-MARKER folder/Müller & Söhne $n.txt"; done
head -c 30000000 /dev/urandom > "$scratch/seed/large.bin"
mount=(-v "$scratch/seed:/seed:ro")
files_rclone copy /seed files:documents < /dev/null
mount=()
on one sh -c "mkdir -p $objects/a/b $objects/owned && for n in \$(seq 200); do echo \"PLAINTEXT-MARKER workspace \$n\" > $objects/a/b/\$n; done; echo x > $objects/owned/file; chown 1234 $objects/owned/file; chmod 640 $objects/owned/file; echo old > $objects/a/changed; echo gone > $objects/a/deleted" < /dev/null
echo "database server: $(sql one agent_chat <<< "select pg_size_pretty(sum(pg_database_size(oid))) from pg_database")"

say "Server one: enable"
started=$SECONDS
backup one enable
echo "measured: enable took $((SECONDS - started)) s"
on one sh -c "echo new-content > $objects/a/changed; rm $objects/a/deleted" < /dev/null
on one systemctl start vivd-catalyst-rehearsal-base-backup.service < /dev/null || fail "the daily unit failed"
ok "the daily unit takes a base backup and compares the files"
# A key that changed in the env file only: Postgres's backup goes on with the old one, and nobody
# could restore it with the key in the password manager.
on one sh -c "sed 's/^CONTINUOUS_BACKUP_KEY=.*/CONTINUOUS_BACKUP_KEY=$(openssl rand -hex 32)/' $env_file > /tmp/changed.env" < /dev/null
if on one env ENV_FILE=/tmp/changed.env "$app/continuous-backup.sh" status > "$scratch/status" 2>&1 < /dev/null; then
  fail "status is well with a key that the backup does not use"
fi
grep "does not use the settings" "$scratch/status" || { cat "$scratch/status"; fail "another message"; }
backup one status > "$scratch/status" 2>&1 || { cat "$scratch/status"; fail "status after enable"; }
ok "status misses an enable after a changed key"
start_writer one documents

say "One storage is down: the host's own unit must fail, and recover"
docker stop "$id-storage-two" > /dev/null
wal_segments one 15
unit=vivd-catalyst-rehearsal-continuous-backup
down=$SECONDS
until [[ "$(on one systemctl show -p ActiveState --value "$unit.service" < /dev/null)" == failed ]]; do
  ((SECONDS - down < 900)) || fail "no failed unit after 15 minutes without a storage"
  sleep 2
done
echo "measured: the unit failed $((SECONDS - down)) s after the storage went away"
on one journalctl -u "$unit.service" -n 6 -o cat --no-pager < /dev/null
on one docker logs rehearsal-postgres-1 < /dev/null > "$scratch/postgres.log" 2>&1
grep -q "archive queue exceeded" "$scratch/postgres.log" \
  || fail "the queue did not overflow, so what follows proves nothing"
until on one journalctl -u "$unit.service" -o cat --no-pager < /dev/null \
  | grep "^storage 1: WAL is missing .* Taking a base backup" > "$scratch/closed"; do
  ((SECONDS - down < 900)) || fail "WAL was dropped for both storages, and the gap in the healthy one stays"
  sleep 2
done
until ! backup one status 2>&1 | grep "^storage 1: WAL" > "$scratch/status"; do
  ((SECONDS - down < 900)) || fail "the healthy storage still lacks WAL: $(cat "$scratch/status")"
  sleep 5
done
ok "the queue overflowed, and the healthy storage lacks nothing again after $((SECONDS - down)) s: $(tail -n 1 "$scratch/closed")"
[[ -n "$(in_storage storage-one 'find /data/backup/continuous/postgres/archive -name "0000000*-*" -mmin -2')" ]] \
  || fail "with one storage down, the other one gets no WAL either"
ok "the other storage still gets every WAL segment"
docker start "$id-storage-two" > /dev/null
up=$SECONDS up_at="$(date +%s)"
# While it runs, the unit is "activating", and its result is "success" already. The limit is in
# runs, because the time of one depends on the machine: the first can have begun without the
# storage, and the second can find WAL that was dropped until then. The hour is for one that hangs.
until [[ "$(on one systemctl show -p ActiveState --value "$unit.service" < /dev/null)" == inactive ]]; do
  on one journalctl -u "$unit.service" --since "@$up_at" -o short --no-pager < /dev/null > "$scratch/journal"
  if (($(grep -c "Failed with result" "$scratch/journal") >= 4 || SECONDS - up > 3600)); then
    cat "$scratch/journal"
    fail "the unit did not recover"
  fi
  sleep 2
done
echo "measured: the unit was well again $((SECONDS - up)) s after the storage came back"
backup one status > "$scratch/status" || { cat "$scratch/status"; fail "status after the outage"; }
ok "status: $(tail -n 1 "$scratch/status")"

if [[ "${REHEARSAL_WAL_SEGMENTS:-0}" != 0 ]]; then
  say "A day's worth of WAL segments since the base backup"
  # A few at a time, or the queue overflows.
  for ((n = 0; n < REHEARSAL_WAL_SEGMENTS; n += 8)); do
    wal_segments one 8
    until (($(waiting_wal one) < 2)); do sleep 0.5; done
  done
fi
fingerprint one > "$scratch/before"
file_list one documents > "$scratch/files-before"
sleep 150

say "Server one loses power while it writes"
power_off one
last_mark="$(grep -E '^[0-9]+\|' "$scratch/marks" | tail -n 1)"
echo "last committed row: ${last_mark%%|*}"

# --- What the storage provider can see --------------------------------------------------------

say "The storages hold ciphertext only"
for storage in storage-one storage-two; do
  # Every object starts with the header of pgBackRest's or rclone's encryption, so nothing that
  # is merely compressed passes.
  # shellcheck disable=SC2016
  in_storage "$storage" '
    cd /data/backup; total=0
    find . -type f -not -path "*/.sgwtmp/*" > /tmp/list
    while IFS= read -r file; do
      total=$((total + 1))
      case "$(head -c 8 "$file" | tr "\000" 0)" in Salted__ | RCLONE00) ;; *) echo "not encrypted: $file"; exit 1 ;; esac
    done < /tmp/list
    [ "$total" -gt 300 ] || { echo "only $total objects"; exit 1; }
    if grep -rlE "PLAINTEXT-MARKER|catalyst_ds|agent_chat|invented" . || grep -E "PLAINTEXT|Müller|catalyst_ds|agent_chat|workspaces|documents" /tmp/list; then
      echo "readable content or name"; exit 1; fi
    echo "$total objects, $(du -sh . | cut -f1): each one encrypted, no name or content readable"'
done
in_storage files 'grep -rlq "PLAINTEXT-MARKER file 7$" /data/documents' || fail "the search finds nothing at all"
ok "the same search does find the text in the instance's own store"

# --- Server two: refuse what would lose data, then rebuild ------------------------------------

# check_marks SERVER: every committed row up to the last restored one is there. Sets lost, the
# seconds of rows after it.
check_marks() {
  local server="$1" first last at committed
  first="$(grep -m 1 -oE '^[0-9]+' "$scratch/marks")"
  IFS='|' read -r last at < <(sql "$server" agent_chat <<< "select max(id), extract(epoch from max(at)) from marks")
  committed="$(awk -F'|' -v last="$last" '/^[0-9]+\|/ && $1 <= last' "$scratch/marks" | wc -l | tr -d ' ')"
  same "committed rows up to the last restored one" \
    "$(sql "$server" agent_chat <<< "select count(*) from marks where id >= $first")" "$committed"
  lost="$(awk -v a="${last_mark#*|}" -v b="$at" 'BEGIN { printf "%.0f", a - b }')"
  echo "measured: the database lost the last $lost s before the power failure ($((${last_mark%%|*} - last)) rows)"
}

say "Server two: refusals on an empty server"
start_server two documents-rebuilt
expect_refusal() {
  local server="$1" what="$2" text="$3"
  shift 3
  if backup "$server" restore "$@" > "$scratch/refusal" 2>&1; then
    cat "$scratch/refusal"
    fail "$what was accepted"
  fi
  grep -qF -e "$text" "$scratch/refusal" || { cat "$scratch/refusal"; fail "$what: another message"; }
  if on "$server" docker run --rm --entrypoint test -v rehearsal_postgres-data:/data rehearsal-postgres -e /data/PG_VERSION < /dev/null; then
    fail "$what left something in the data volume"
  fi
  ok "$what: refused, nothing written: $(tail -n 1 "$scratch/refusal")"
}
on two sed -i "s/^CONTINUOUS_BACKUP_KEY=.*/CONTINUOUS_BACKUP_KEY=$(openssl rand -hex 32)/" "$env_file" < /dev/null
expect_refusal two "a wrong key" "cannot be restored with these settings and this key"
on two sed -i "s/^CONTINUOUS_BACKUP_KEY=.*/CONTINUOUS_BACKUP_KEY=$key/" "$env_file" < /dev/null

segment="$(in_storage storage-one 'cd /data/backup/continuous/postgres/archive/main && find . -type f -name "0000000*-*" | sort | tail -n 3 | head -n 1')"
in_storage storage-one "cd /data/backup/continuous/postgres/archive/main && cp -a '$segment' /data/aside && rm '$segment'"
expect_refusal two "a missing WAL segment" "WAL is missing from segment"
in_storage storage-one "mv /data/aside '/data/backup/continuous/postgres/archive/main/$segment'"

# check_rebuilt SERVER BUCKET: compares with the server that died and measures what is lost.
check_rebuilt() {
  local server="$1" bucket="$2"
  fingerprint "$server" > "$scratch/after"
  diff "$scratch/before" "$scratch/after" || fail "roles or databases differ"
  ok "roles and all three databases are the same"
  file_list "$server" "$bucket" > "$scratch/files-after"
  diff "$scratch/files-before" "$scratch/files-after" || fail "files differ"
  ok "$(wc -l < "$scratch/files-after" | tr -d ' ') files are the same: names, content, the changed one, not the deleted one, and owner and mode"
  same "vector search works" "$(sql "$server" catalyst_ds_one <<< "set enable_seqscan = off; select count(*) from (select id from chunks order by embedding <=> '[1,1,1]' limit 5) x")" 5
  check_marks "$server"
  ((lost <= 180)) || fail "more than three minutes of rows are lost"
}

say "Server two: rebuild"
started=$SECONDS
backup two restore
echo "measured: rebuild took $((SECONDS - started)) s, $(($(date +%s) - killed)) s after the power failure"
check_rebuilt two documents-rebuilt
last_file="$(on two sh -c "ls $objects/live | sort -n | tail -n 1" < /dev/null)"
last_object="$(files_rclone lsf files:documents-rebuilt/live < /dev/null | sort -n | tail -n 1)"
echo "measured: files lost: the last $((killed - $(awk -v n="$last_file" '$1 == n { print $2 }' "$scratch/files-written"))) s (directory), $((killed - $(awk -v n="$last_object" '$1 == n { print $2 }' "$scratch/files-written"))) s (bucket)"

say "Server two does not write to the backup by itself"
same "archiving after a restore" "$(sql two agent_chat <<< "show archive_mode")" off
if backup two enable > "$scratch/refusal" 2>&1; then fail "a restored server took over without being told"; fi
ok "enable refused: $(tail -n 1 "$scratch/refusal")"
if backup two restore > "$scratch/refusal" 2>&1; then fail "a restore replaced a live database"; fi
grep -qE "stop these services first|already has a database" "$scratch/refusal" || fail "another message: $(cat "$scratch/refusal")"
ok "a second restore refused: $(tail -n 1 "$scratch/refusal")"

say "Server two takes over, and dies as well"
backup two enable --take-over
backup two disable
same "timers after disable" "$(on two systemctl list-timers --no-legend 'vivd-catalyst-*' < /dev/null)" ""
sql two agent_chat <<< "select pg_switch_wal()" > /dev/null
sleep 3
same "WAL waiting after disable" "$(waiting_wal two)" 0
backup two enable

say "Server two: a rollback to an image without pgBackRest, and back"
docker save "$id-old" | on two docker load > /dev/null
on two docker tag "$id-old" rehearsal-postgres < /dev/null
compose two up -d --wait postgres
started=$SECONDS
wal_segments two 80
until (($(waiting_wal two) <= queue_max_mib / 16 + 33)); do
  ((SECONDS - started < 180)) || fail "nothing caps the WAL: $(waiting_wal two) segments wait"
  sleep 2
done
ok "80 segments later, $(waiting_wal two) wait and the rest is dropped"
if backup two status > "$scratch/status" 2>&1; then fail "status is well without pgBackRest"; fi
ok "status fails: $(tail -n 1 "$scratch/status")"
on two docker tag "$id-postgres" rehearsal-postgres < /dev/null
compose two up -d --wait postgres
started=$SECONDS
until backup two status > "$scratch/status" 2>&1; do
  ((SECONDS - started < 600)) || { cat "$scratch/status"; fail "the backup did not recover from the rollback"; }
  sleep 5
done
ok "the backup is in order again $((SECONDS - started)) s after the way back"
fingerprint two > "$scratch/before"
file_list two documents-rebuilt > "$scratch/files-before"
: > "$scratch/marks"
start_writer two documents-rebuilt
sleep 130
backup two status | tail -n 1
for _ in $(seq 20); do
  wal_segments two 1
  until (($(waiting_wal two) < 2)); do sleep 0.5; done
done
power_off two
last_mark="$(grep -E '^[0-9]+\|' "$scratch/marks" | tail -n 1)"

say "Server three: rebuild up to a gap, and take over"
archive=/data/backup/continuous/postgres/archive/main
segment_of() { in_storage storage-one "cd $archive && find . -type f -name '$1*-*' | sort | tail -n $2 | head -n 1"; }
in_storage storage-one "rm '$archive/$(segment_of 00000002 18)'"
start_server three documents-gap
expect_refusal three "a gap" "WAL is missing from segment 00000002"
backup three restore --accept-gap
check_marks three
((lost > 5)) || fail "the restore up to a gap does not lack the rows after it"
ok "--accept-gap restores up to the missing segment"
backup three enable --take-over
on three systemctl stop "$unit.timer" < /dev/null
wal_segments three 3
until (($(waiting_wal three) == 0)); do sleep 0.5; done
abandoned="$(segment_of 00000002 1)" current="$(segment_of 00000003 2)"
echo "abandoned timeline up to ${abandoned##*/}, current one near ${current##*/}"
[[ "$(basename "$abandoned" | cut -c9-24)" > "$(basename "$current" | cut -c9-24)" ]] \
  || fail "the abandoned timeline does not reach further, so what follows proves nothing"
backup three status | tail -n 1
in_storage storage-one "mv '$archive/$current' /data/aside"
if backup three status > "$scratch/status" 2>&1; then fail "a segment of the current timeline is missing, and status is well"; fi
grep "WAL is missing from segment 00000003" "$scratch/status" || { cat "$scratch/status"; fail "another message"; }
ok "status misses a segment whose number an abandoned timeline has too"
in_storage storage-one "mv /data/aside '$archive/$current'"
on three systemctl start "$unit.timer" < /dev/null
fingerprint three > "$scratch/before"
file_list three documents-gap > "$scratch/files-before"
: > "$scratch/marks"
start_writer three documents-gap
sleep 130
power_off three
last_mark="$(grep -E '^[0-9]+\|' "$scratch/marks" | tail -n 1)"

say "Server four: rebuild from the copy, with the first storage gone too"
docker rm --force "$id-storage-one" > /dev/null
start_server four documents-copy
if backup four restore > "$scratch/refusal" 2>&1; then fail "a restore from a storage that is gone succeeded"; fi
ok "the first storage is gone: $(tail -n 1 "$scratch/refusal")"
started=$SECONDS
backup four restore --from-copy
echo "measured: rebuild from the copy took $((SECONDS - started)) s"
check_rebuilt four documents-copy

say "Server four dies while it takes over: server five must have what it wrote"
# As the runbook says for a first storage that is gone.
copy_becomes_first() {
  on "$1" sed -i -E -e '/^CONTINUOUS_BACKUP_(ENDPOINT|BUCKET|REGION|ACCESS_KEY_ID|SECRET_ACCESS_KEY)=/d' \
    -e 's/^CONTINUOUS_BACKUP_COPY_/CONTINUOUS_BACKUP_/' "$env_file" < /dev/null
}
copy_becomes_first four
on four sh -c "sed 's/^  take_base_backup full .*/  exit 7/' $app/continuous-backup.sh > $app/cut-off.sh; chmod +x $app/cut-off.sh" < /dev/null
status=0
on four "$app/cut-off.sh" enable --take-over < /dev/null || status=$?
same "cut off before the first base backup" "$status" 7
sql four agent_chat <<< "create table after_take_over as select 1 as n"
wal_segments four 2
until (($(waiting_wal four) == 0)); do sleep 0.5; done
power_off four
start_server five documents-last
copy_becomes_first five
backup five restore
same "what server four wrote while it took over" \
  "$(sql five agent_chat <<< "select count(*) from pg_tables where tablename = 'after_take_over'")" 1
backup five enable --take-over
backup five status | tail -n 1

say "Rehearsal passed"
