#!/usr/bin/env bash
# Starts an instance's Postgres image and checks what an instance relies on:
#
#   check-image.sh IMAGE
#
# - Debian, glibc and Postgres are those of the pinned base: trixie, glibc 2.41, Postgres 17.11,
#   and no database reports a collation version other than the library's;
# - pgvector is available at the pinned version, and whether it is a trusted extension is what
#   reference/infrastructure.md records (no), since provisioning relies on that answer;
# - pgBackRest and the certificates it needs are there, and Postgres does not archive until an
#   instance turns the continuous backup on;
# - pgBackRest takes an encrypted base backup and the WAL after it, and a new container of the
#   image restores both into an empty data directory;
# - the extension is created in one database and is in no other, a `halfvec` column ranks by
#   cosine distance exactly and through an HNSW index;
# - a dump of that database, vectors included, restores into a scratch database and ranks the
#   same there.
#
# What the deployment kit makes of pgBackRest is not the image's: that is rehearsed by the
# workflow "Continuous backup". The containers publish no port and are removed when the check ends.
set -euo pipefail

[[ $# -eq 1 ]] || { echo "usage: check-image.sh IMAGE" >&2; exit 2; }
image=$1
name="catalyst-postgres-check-$$-$RANDOM"
pgvector_version=0.8.7
pgbackrest_version=2.60.2

fail() {
  echo "check-image: $1" >&2
  [[ -z ${GITHUB_ACTIONS:-} ]] || echo "::error title=Postgres image::$1"
  exit 1
}
trap 'docker rm --force --volumes "$name" >/dev/null 2>&1 || true
  docker volume rm "$name-backup" "$name-restored" >/dev/null 2>&1 || true' EXIT

# start OPTION...: the image under the name of this check.
start() {
  docker run --detach --name "$name" --volume "$name-backup:/backup" \
    --env POSTGRES_USER=catalyst --env POSTGRES_PASSWORD=image-check --env POSTGRES_DB=catalyst \
    "$@" "$image" >/dev/null
}
# Over TCP: the server that runs the first-start scripts listens on the socket only. A server that
# still replays WAL is not ready either.
wait_until_ready() {
  for _ in $(seq 60); do
    if [[ $(docker exec --env PGPASSWORD=image-check "$name" psql --no-psqlrc --tuples-only --no-align \
      --host 127.0.0.1 --username catalyst --dbname catalyst \
      --command 'select pg_is_in_recovery()' 2>/dev/null) == f ]]; then return; fi
    sleep 1
  done
  docker logs "$name" >&2
  fail "$image did not accept connections within a minute"
}
start
wait_until_ready

# One statement, one value, as the superuser the platform connects as.
sql() {
  local database=$1
  shift
  docker exec -i "$name" psql --no-psqlrc --quiet --tuples-only --no-align \
    --set ON_ERROR_STOP=1 --username catalyst --dbname "$database" "$@"
}
expect() {
  local what=$1 got=$2 want=$3
  [[ $got == "$want" ]] || fail "$what: expected '$want', got '$got'"
  echo "check-image: $what: $got"
}

expect "Debian release" "$(docker exec "$name" sh -c '. /etc/os-release && echo "$VERSION_CODENAME"')" trixie
expect "glibc" "$(docker exec "$name" sh -c 'ldd --version | head -n 1 | awk "{ print \$NF }"')" 2.41
expect "Postgres" "$(sql catalyst --command 'show server_version' | awk '{ print $1 }')" 17.11
expect "databases whose collation version differs from the library's" "$(sql catalyst --command \
  "select count(*) from pg_database
   where datcollversion is distinct from pg_database_collation_actual_version(oid)
     and datcollversion is not null")" 0
expect "pgvector available" "$(sql catalyst --command \
  "select default_version from pg_available_extensions where name = 'vector'")" "$pgvector_version"
# pgvector's control file sets no `trusted`: a database owner who is no superuser cannot create
# it. Provisioning still takes CREATE on the database from a store's roles where it is trusted;
# a change here is recorded in reference/infrastructure.md before the image is pinned.
expect "pgvector trusted" "$(sql catalyst --command \
  "select trusted from pg_available_extension_versions
   where name = 'vector' and version = '$pgvector_version'")" f

expect "pgBackRest" "$(docker exec --user postgres "$name" pgbackrest version | awk '{ print $2 }')" "$pgbackrest_version"
docker exec "$name" test -s /etc/ssl/certs/ca-certificates.crt || fail "the image has no CA bundle"
expect "archiving by default" "$(sql catalyst --command 'show archive_mode')" off

sql catalyst --command "create database kb_store" >/dev/null
sql kb_store <<'SQL' >/dev/null
create extension vector;
create table chunks (id integer primary key, embedding halfvec(3) not null);
insert into chunks values (1, '[1,0,0]'), (2, '[0,1,0]'), (3, '[0.9,0.1,0]'), (4, '[0,0,1]');
SQL
nearest="select string_agg(id::text, ',' order by embedding <=> '[1,0.05,0]', id) from chunks"
expect "exact ranking" "$(sql kb_store --command "$nearest")" "1,3,2,4"
sql kb_store --command "create index on chunks using hnsw (embedding halfvec_cosine_ops)" >/dev/null
expect "ranking through HNSW" "$(sql kb_store --command \
  "set enable_seqscan = off; select string_agg(id::text, ',') from (
     select id from chunks order by embedding <=> '[1,0.05,0]' limit 2) nearest")" "1,3"
for database in catalyst postgres template1; do
  expect "extension in $database" "$(sql "$database" --command \
    "select count(*) from pg_extension where extname = 'vector'")" 0
done

sql catalyst --command "create database kb_restore" >/dev/null
docker exec "$name" sh -c \
  'pg_dump --username catalyst --format custom kb_store | pg_restore --username catalyst --exit-on-error --dbname kb_restore'
expect "rows after restore" "$(sql kb_restore --command "select count(*) from chunks")" 4
expect "ranking after restore" "$(sql kb_restore --command "$nearest")" "1,3,2,4"
expect "extension after restore" "$(sql kb_restore --command \
  "select extversion from pg_extension where extname = 'vector'")" "$pgvector_version"

# Asynchronous archiving, zstd and bundles as the deployment kit sets them, into a directory
# instead of an object store.
docker exec -i "$name" sh -euc 'cat > /backup/pgbackrest.conf; chown -R postgres:postgres /backup' <<'CONF'
[global]
repo1-path=/backup/repository
repo1-cipher-type=aes-256-cbc
repo1-cipher-pass=image-check
repo1-bundle=y
repo1-retention-full=1
compress-type=zst
start-fast=y
archive-async=y
log-level-console=warn
log-level-file=off
[main]
pg1-path=/var/lib/postgresql/data
pg1-user=catalyst
pg1-database=catalyst
CONF
pgbackrest="pgbackrest --config=/backup/pgbackrest.conf --stanza=main"
sql catalyst --command "alter system set archive_mode = 'on'" \
  --command "alter system set archive_command = '$pgbackrest archive-push %p'" >/dev/null
docker restart "$name" >/dev/null
wait_until_ready
in_postgres() { docker exec --user postgres "$name" sh -euc "$1"; }
in_postgres "$pgbackrest stanza-create && $pgbackrest --type=full backup"
sql kb_store --command "insert into chunks values (5, '[1,0.04,0]')" >/dev/null
# Fails unless the WAL written so far reaches the repository.
in_postgres "$pgbackrest check"
# shellcheck disable=SC2016
expect "files in the backup that are not encrypted" "$(in_postgres \
  'find /backup/repository -type f | while read -r file; do head -c 8 "$file" | grep -q Salted__ || echo "$file"; done | wc -l')" 0
docker rm --force --volumes "$name" >/dev/null

docker run --rm --user postgres --volume "$name-backup:/backup" \
  --volume "$name-restored:/var/lib/postgresql/data" --entrypoint sh "$image" \
  -euc "$pgbackrest --archive-mode=off restore"
start --volume "$name-restored:/var/lib/postgresql/data"
wait_until_ready
expect "ranking after a rebuild from the backup and its WAL" "$(sql kb_store --command "$nearest")" "5,1,3,2,4"

echo "check-image: $image holds what an instance relies on"
