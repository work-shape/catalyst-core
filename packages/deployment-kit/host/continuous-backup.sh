#!/usr/bin/env bash
set -euo pipefail

usage() {
  cat <<'USAGE'
Usage:
  continuous-backup.sh enable [--take-over]
  continuous-backup.sh status
  continuous-backup.sh restore [--from-copy] [--accept-gap]
  continuous-backup.sh disable
  continuous-backup.sh run | base        (the systemd timers)

Continuous, encrypted backup of the instance's Postgres server (every database and role)
and its files, beside the nightly dump of backup-postgres.sh, which it does not touch.
pgBackRest ships each WAL segment, rclone copies the files. Both encrypt on this host with
CONTINUOUS_BACKUP_KEY, so the storage provider holds ciphertext only.

  enable   Turns it on for this instance: checks storage and key, sets Postgres to archive,
           which restarts Postgres once, takes a full backup and installs the timers. Run it
           again after a change of the CONTINUOUS_BACKUP_* settings.
           --take-over: needed on a server that was itself restored. From then on this server
           writes the backup; the old one must be off for good.
  status   What the storage holds, and whether the backup is complete and current.
  restore  Rebuilds Postgres and the files on an empty server, up to the last WAL segment in
           the storage. Refuses a server that has a database. The restored server does not
           write to the backup until "enable --take-over".
           --from-copy: from the second storage.
           --accept-gap: restore although WAL is missing, up to the gap.
  disable  Turns it off without a restart. What is in the storage stays there.
  run      Copies changed files and checks the backup, and takes a base backup when WAL is
           missing. Fails once the last good run is older than
           CONTINUOUS_BACKUP_MAX_AGE_MINUTES, so the host's monitoring sees a failed unit.
  base     Takes the daily base backup and compares every file.
USAGE
}

app_dir="${APP_DIR:-/opt/vivd-catalyst/@INSTANCE@}"
env_file="${ENV_FILE:-/etc/vivd-catalyst/@INSTANCE@/app.env}"
rclone_image="${RCLONE_IMAGE:-rclone/rclone:1.76.1@sha256:62dae32d3bf7a5d665b6bdb184ae8a154f94a4ef3481de0172d9f25768166134}"
state_dir="/var/lib/vivd-catalyst/@INSTANCE@/continuous-backup"
unit="vivd-catalyst-@INSTANCE@-continuous-backup"
base_unit="vivd-catalyst-@INSTANCE@-base-backup"

# Everything of the backup inside Postgres's data volume is in one directory, which the base
# backups leave out: the pgBackRest config with the key, and the mark of a restored server. It is
# in the volume so that no later "docker compose up" can start Postgres without it.
data_dir=/var/lib/postgresql/data
own_dir="$data_dir/continuous-backup"
config="$own_dir/pgbackrest.conf"
stanza=main
# initdb's default. "enable" refuses another one: the search for gaps counts in this size.
wal_segment_bytes=16777216
# How much WAL Postgres keeps while a storage does not take it. Beyond that it is dropped,
# because a full disk would stop the instance.
queue_max_mib=4096
base_max_age_hours=30

mode="${1:-}"
[[ $# -gt 0 ]] && shift
take_over="" from_copy="" accept_gap=""
while [[ $# -gt 0 ]]; do
  case "$mode $1" in
    "enable --take-over") take_over=1 ;;
    "restore --from-copy") from_copy=1 ;;
    "restore --accept-gap") accept_gap=1 ;;
    *)
      echo "Unknown argument: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
  shift
done
case "$mode" in
  enable | status | restore | disable | run | base) ;;
  -h | --help) usage && exit 0 ;;
  *) usage >&2 && exit 2 ;;
esac

fail() {
  echo "continuous-backup: $*" >&2
  exit 1
}

if [[ "$mode" =~ ^(enable|disable|run|base)$ && "$(id -u)" != 0 ]]; then
  fail "run \"$mode\" as root (sudo)"
fi
[[ -f "$env_file" ]] || fail "missing env file: $env_file"

read_env_file_value() {
  local key="$1"
  awk -v key="$key" '
    /^[[:space:]]*($|#)/ { next }
    {
      line = $0
      sub(/^[[:space:]]+/, "", line)
      if (index(line, key "=") == 1) {
        value = substr(line, length(key) + 2)
        sub(/^[[:space:]]+/, "", value)
        sub(/[[:space:]]+$/, "", value)
        first = substr(value, 1, 1)
        last = substr(value, length(value), 1)
        if ((first == "\"" && last == "\"") || (first == "\047" && last == "\047")) {
          value = substr(value, 2, length(value) - 2)
        }
        found = value
      }
    }
    END {
      if (found != "") {
        print found
      }
    }
  ' "$env_file"
}

# Only in a plain assignment: anywhere else, such as in a loop's list or an argument, bash goes on
# after its failure.
required() {
  local value
  value="$(read_env_file_value "$1")"
  [[ -n "$value" ]] || fail "$1 is not set in $env_file"
  printf '%s\n' "$value"
}

POSTGRES_USER="$(required POSTGRES_USER)"
POSTGRES_DB="$(required POSTGRES_DB)"

# --- Settings -------------------------------------------------------------------------------

# A misspelt name would leave its setting out without a word. The storage settings exist twice.
storage_settings=(ENDPOINT BUCKET REGION ACCESS_KEY_ID SECRET_ACCESS_KEY)
known=" KEY FILES RETENTION_DAYS MAX_AGE_MINUTES ${storage_settings[*]} ${storage_settings[*]/#/COPY_} "
second_storage=""
while IFS= read -r name; do
  [[ "$known" == *" $name "* ]] || fail "$env_file: there is no setting CONTINUOUS_BACKUP_$name"
  [[ "$name" != COPY_* || -z "$(read_env_file_value "CONTINUOUS_BACKUP_$name")" ]] || second_storage=1
done < <(sed -nE 's/^[[:space:]]*CONTINUOUS_BACKUP_([A-Za-z0-9_]*).*/\1/p' "$env_file")

key="$(required CONTINUOUS_BACKUP_KEY)"
[[ "$key" =~ ^[A-Za-z0-9+/=_-]{43,}$ ]] ||
  fail "CONTINUOUS_BACKUP_KEY must be at least 43 random characters: openssl rand -hex 32"
retention_days="$(read_env_file_value CONTINUOUS_BACKUP_RETENTION_DAYS)"
retention_days="${retention_days:-14}"
max_age_minutes="$(read_env_file_value CONTINUOUS_BACKUP_MAX_AGE_MINUTES)"
max_age_minutes="${max_age_minutes:-10}"
[[ "$retention_days" =~ ^[1-9][0-9]*$ && "$max_age_minutes" =~ ^[1-9][0-9]*$ ]] ||
  fail "CONTINUOUS_BACKUP_RETENTION_DAYS and CONTINUOUS_BACKUP_MAX_AGE_MINUTES must be whole numbers"

# The storages, by pgBackRest's repository number: 1 is the first, 2 the copy in another place.
repos=(1)
[[ -z "$second_storage" ]] || repos+=(2)
endpoints=("") buckets=("") regions=("") access_keys=("") secret_keys=("")
for repo in "${repos[@]}"; do
  prefix=CONTINUOUS_BACKUP
  [[ "$repo" == 1 ]] || prefix=CONTINUOUS_BACKUP_COPY
  endpoints[repo]="$(required "${prefix}_ENDPOINT")"
  buckets[repo]="$(required "${prefix}_BUCKET")"
  regions[repo]="$(required "${prefix}_REGION")"
  access_keys[repo]="$(required "${prefix}_ACCESS_KEY_ID")"
  secret_keys[repo]="$(required "${prefix}_SECRET_ACCESS_KEY")"
  [[ "${endpoints[repo]}" =~ ^https://[^/:]+(:[0-9]+)?$ ]] ||
    fail "${prefix}_ENDPOINT must be https://<host>[:<port>]"
done

# Where the instance keeps files: "<label>=s3:<bucket>" in the instance's own object store, or
# "<label>=<absolute directory>". A label is the place in the backup, so it stays when the
# bucket or the directory changes.
labels=() sources=()
files_setting="$(required CONTINUOUS_BACKUP_FILES)"
for entry in $files_setting; do
  [[ "$entry" =~ ^[a-z0-9-]+=(s3:[A-Za-z0-9.-]+|/[A-Za-z0-9._/-]+)$ ]] ||
    fail "CONTINUOUS_BACKUP_FILES: \"$entry\" is not <label>=s3:<bucket> or <label>=/<directory>"
  [[ " ${labels[*]-} " != *" ${entry%%=*} "* ]] ||
    fail "CONTINUOUS_BACKUP_FILES: the label \"${entry%%=*}\" is there twice"
  labels+=("${entry%%=*}")
  sources+=("${entry#*=}")
done
[[ "${#labels[@]}" != 0 ]] || fail "CONTINUOUS_BACKUP_FILES names no place"
if [[ " ${sources[*]}" == *" s3:"* ]]; then
  source_endpoint="$(required DOCUMENT_OBJECT_STORE_ENDPOINT)"
  source_region="$(required DOCUMENT_OBJECT_STORE_REGION)"
  source_access_key="$(required AWS_ACCESS_KEY_ID)"
  source_secret_key="$(required AWS_SECRET_ACCESS_KEY)"
fi

compose() {
  docker compose --env-file "$env_file" -f "$app_dir/docker-compose.prod.yml" "$@"
}

# --- Postgres -------------------------------------------------------------------------------

pgbackrest_config() {
  local repo hostport
  echo "[global]"
  for repo in "${repos[@]}"; do
    hostport="${endpoints[repo]#https://}"
    cat <<CONF
repo$repo-type=s3
repo$repo-path=/continuous/postgres
repo$repo-s3-endpoint=${hostport%%:*}
repo$repo-storage-port=$([[ "$hostport" == *:* ]] && echo "${hostport##*:}" || echo 443)
repo$repo-s3-uri-style=path
repo$repo-s3-bucket=${buckets[repo]}
repo$repo-s3-region=${regions[repo]}
repo$repo-s3-key=${access_keys[repo]}
repo$repo-s3-key-secret=${secret_keys[repo]}
repo$repo-cipher-type=aes-256-cbc
repo$repo-cipher-pass=$key
repo$repo-bundle=y
repo$repo-retention-full-type=time
repo$repo-retention-full=$retention_days
repo$repo-retention-history=0
CONF
  done
  # Asynchronous archiving, because with one storage gone the other one still gets each segment.
  # Both share one queue, though: when it is full, pgBackRest drops segments that neither has
  # yet. "run" then takes a base backup in each storage that answers.
  # With one storage gone, a segment can take minutes to the other one, and a base backup waits
  # for its last segment: hence its longer timeout.
  cat <<CONF
compress-type=zst
process-max=2
start-fast=y
io-timeout=20
archive-async=y
archive-push-queue-max=${queue_max_mib}MiB
exclude=continuous-backup/
log-level-console=warn
log-level-file=off

[global:archive-get]
process-max=4

[global:backup]
archive-timeout=300

[$stanza]
pg1-path=$data_dir
pg1-user=$POSTGRES_USER
pg1-database=$POSTGRES_DB
CONF
}

psql_value() {
  compose exec -T postgres psql -X -q -At -v ON_ERROR_STOP=1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" \
    -c "$1" < /dev/null
}

pgbackrest() {
  if [[ "$mode" == restore ]]; then
    # No server runs yet: a container of the same image, with the config on stdin.
    # shellcheck disable=SC2016
    pgbackrest_config | compose run --rm -T --no-deps --user postgres --entrypoint bash postgres \
      -c 'umask 077; cat > /tmp/pgbackrest.conf; exec pgbackrest --config=/tmp/pgbackrest.conf "$@"' \
      bash --stanza="$stanza" "$@"
  else
    compose exec -T --user postgres postgres \
      pgbackrest --config="$config" --stanza="$stanza" "$@" < /dev/null
  fi
}

# What Postgres runs for each segment. pgBackRest keeps the queue below its limit itself, but only
# where it runs at all: after a rollback to an image without it, or with a config it cannot read,
# the test behind it lets segments go once the queue is half a GiB over that limit.
archive_command() {
  echo "pgbackrest --config=$config --stanza=$stanza archive-push %p" \
    "|| test \"\$(ls pg_wal/archive_status | grep -c \"[.]ready\$\")\" -gt $((queue_max_mib / 16 + 32))"
}

# Looks at one storage's WAL from its newest base backup on, on that backup's timeline: segments
# of an older timeline, from before a restore, can have the same or higher numbers. Sets
# base_stop (when that backup ended), wal_timeline, wal_last (the number of the last segment) and
# wal_gap (the first missing number, or empty). ARCHIVED, where a server runs, is the last
# segment it has handed over. Postgres ends a recovery at a missing segment as if nothing came
# after it, and pgBackRest's verify does not call a gap an error, so nothing else would tell.
inspect_wal() {
  local repo="$1" archived="${2:-}" info start name numbers handed_over=0
  info="$(pgbackrest --repo="$repo" info)" || return 1
  start="$(awk '/wal start\/stop:/ { start = $3 } END { print start }' <<< "$info")"
  base_stop="$(awk '/timestamp start\/stop:/ { stop = $6 " " $7 } END { print stop }' <<< "$info")"
  if [[ ! "$start" =~ ^[0-9A-F]{24}$ ]]; then
    printf '%s\n' "$info" >&2
    echo "continuous-backup: storage $repo holds no base backup that this key opens" >&2
    return 1
  fi
  wal_timeline="${start:0:8}"
  numbers="$(pgbackrest --repo="$repo" repo-ls --recurse "archive/$stanza" |
    { grep -oE "${wal_timeline}[0-9A-F]{16}-[0-9a-f]{40}" || true; } |
    while IFS= read -r name; do
      segment_number "$name"
    done | sort -nu)" || return 1
  [[ -z "$archived" ]] || handed_over="$(segment_number "$archived")"
  read -r wal_last wal_gap < <(awk -v next_one="$(segment_number "$start")" -v handed_over="$handed_over" '
    $1 < next_one { next }
    $1 > next_one && gap == "" { gap = next_one }
    { last = $1; next_one = $1 + 1 }
    END {
      if (last == "" || (gap == "" && handed_over > last)) gap = next_one
      print last + 0, gap
    }' <<< "$numbers")
  # The server is on a later timeline than the newest base backup.
  if [[ -n "$archived" && "${archived:0:8}" != "$wal_timeline" && -z "$wal_gap" ]]; then
    wal_gap=$((wal_last + 1))
  fi
}

segment_number() {
  echo $((16#${1:8:8} * 256 + 16#${1:16:8}))
}
segment_name() {
  printf '%s%08X%08X' "$wal_timeline" $(($1 / 256)) $(($1 % 256))
}

# Makes missing WAL irrelevant: after a new base backup no restore needs it. Not while the
# segment still waits in the queue.
close_gap() {
  local waiting
  waiting="$(psql_value "select count(*) from pg_catalog.pg_ls_archive_statusdir()
    where name = '$(segment_name "$wal_gap").ready'")"
  [[ "$waiting" == 0 ]] || return 1
  echo "storage $1: WAL is missing from segment $(segment_name "$wal_gap") on. Taking a base backup."
  pgbackrest --repo="$1" --type=incr backup
}

# --- Files ----------------------------------------------------------------------------------

# rclone's remotes, handed to its container as environment: "source" is the instance's own
# object store, "crypt<n>" the encrypted part of storage n.
# A run every few minutes is retry enough: against a storage that is gone it has to end soon, so
# that its unit fails.
rclone_env=(-e RCLONE_LOG_LEVEL=ERROR -e RCLONE_CONTIMEOUT=10s -e RCLONE_TIMEOUT=1m)
[[ "$mode" == restore ]] || rclone_env+=(-e RCLONE_RETRIES=1 -e RCLONE_LOW_LEVEL_RETRIES=2)
remote_setting() {
  export "RCLONE_CONFIG_$1=$2"
  rclone_env+=(-e "RCLONE_CONFIG_$1")
}
s3_remote() {
  remote_setting "$1_TYPE" s3
  remote_setting "$1_PROVIDER" Other
  remote_setting "$1_FORCE_PATH_STYLE" true
  remote_setting "$1_NO_CHECK_BUCKET" true
  remote_setting "$1_ENDPOINT" "$2"
  remote_setting "$1_REGION" "$3"
  remote_setting "$1_ACCESS_KEY_ID" "$4"
  remote_setting "$1_SECRET_ACCESS_KEY" "$5"
}
configure_rclone() {
  local repo obscured
  # Not encryption: the form in which rclone takes a password.
  obscured="$(printf '%s' "$key" | docker run --rm -i "${rclone_env[@]}" "$rclone_image" obscure -)"
  if [[ " ${sources[*]}" == *" s3:"* ]]; then
    s3_remote SOURCE "$source_endpoint" "$source_region" "$source_access_key" "$source_secret_key"
  fi
  for repo in "${repos[@]}"; do
    s3_remote "STORAGE$repo" "${endpoints[repo]}" "${regions[repo]}" "${access_keys[repo]}" \
      "${secret_keys[repo]}"
    remote_setting "CRYPT${repo}_TYPE" crypt
    remote_setting "CRYPT${repo}_REMOTE" "storage$repo:${buckets[repo]}/continuous/files"
    remote_setting "CRYPT${repo}_PASSWORD" "$obscured"
    remote_setting "CRYPT${repo}_FILENAME_ENCODING" base64
    # A name another key encrypted is an error, not a file to skip.
    remote_setting "CRYPT${repo}_STRICT_NAMES" true
  done
}

# rclone_files INDEX ro|rw SCRIPT [ARG...]: runs the shell script in rclone's container, with $files
# naming the instance's files of that index.
rclone_files() {
  local source="${sources[$1]}" access="$2" files mounts=()
  shift 2
  if [[ "$source" == s3:* ]]; then
    # The time of a file in a bucket is always the time of its upload. Otherwise the quick copy
    # would store another time than the exact one, which would then copy every file again.
    files="source,override.use_server_modtime=true:${source#s3:}"
  else
    files=/files
    mounts=(-v "$source:/files:$access")
  fi
  docker run --rm --entrypoint sh "${rclone_env[@]}" -e "files=$files" \
    ${mounts[@]+"${mounts[@]}"} "$rclone_image" -euc "$@" < /dev/null
}

# Copies the files to every storage. A file that the instance deleted or replaced moves to
# removed/<time>/ and stays for the retention. last-copied/<label>/<hour> says when a copy last
# succeeded. One object per hour, and the earlier ones deleted: a single one would get a version
# with every run, and some providers of versioned buckets stop at 1000 for an object.
#   quick: compares upload times from one listing, so it can run every few minutes.
#   exact: compares with the time stored with each copy, one request per file. It catches a file
#          that was replaced in the moment it was being copied.
copy_files() {
  local how="$1" flags repo index now failed=""
  flags="--use-server-modtime --update"
  [[ "$how" == quick ]] || flags=""
  now="$(date -u +%Y%m%dT%H%M%SZ)"
  for index in "${!sources[@]}"; do
    if [[ "${sources[index]}" == /* && ! -d "${sources[index]}" ]]; then
      echo "continuous-backup: no directory ${sources[index]}" >&2
      failed=1
      continue
    fi
    for repo in "${repos[@]}"; do
      # workflow-runs/ holds short-lived parts that a restored instance reports as expired.
      # shellcheck disable=SC2016
      rclone_files "$index" ro '
        metadata=""
        [ "$files" != /files ] || metadata=--metadata
        rclone sync "$files" "$1:current/$2" --backup-dir "$1:removed/$3/$2" $4 $metadata \
          --exclude "/workflow-runs/**" --fast-list --transfers 8 --checkers 16
        echo "$3" | rclone rcat "$1:last-copied/$2/${3%?????}"
        rclone delete "$1:last-copied/$2" --exclude "/${3%?????}" ||
          echo "continuous-backup: the time of an earlier copy was not deleted" >&2' \
        sh "crypt$repo" "${labels[index]}" "$now" "$flags" || {
        echo "continuous-backup: files \"${labels[index]}\" did not reach storage $repo" >&2
        failed=1
      }
    done
  done
  [[ -z "$failed" ]]
}

forget_removed_files() {
  local repo status
  for repo in "${repos[@]}"; do
    status=0
    docker run --rm "${rclone_env[@]}" "$rclone_image" delete "crypt$repo:removed" \
      --use-server-modtime --min-age "${retention_days}d" --fast-list || status=$?
    # 3: nothing was ever removed.
    [[ "$status" == 0 || "$status" == 3 ]] || return 1
  done
}

# --- Check ----------------------------------------------------------------------------------

# Whether Postgres's backup uses the storages and the key of the env file. Only "enable" writes
# them into the data volume, while the files are copied with what the env file says.
config_is_current() {
  # shellcheck disable=SC2016
  pgbackrest_config | grep '^repo' | compose exec -T --user postgres postgres \
    bash -c 'cmp -s - <(grep "^repo" "$1")' bash "$config"
}

# Prints what is wrong with the backup, one line per problem, and nothing when all is well.
find_problems() {
  local setting waiting archived repo index copied age
  setting="$(psql_value "select current_setting('archive_mode') || ' ' || current_setting('archive_command')")" || {
    echo "Postgres does not answer"
    return
  }
  if [[ "$setting" != "on pgbackrest "* ]]; then
    echo "Postgres does not archive its WAL: $setting"
  elif ! config_is_current; then
    echo "Postgres's backup does not use the settings in $env_file. Run \"enable\" after a change, or undo it"
  fi
  waiting="$(psql_value "select count(*) from pg_catalog.pg_ls_archive_statusdir()
    where name like '%.ready' and modification < now() - interval '$max_age_minutes minutes'")"
  [[ "$waiting" == 0 ]] || echo "$waiting WAL segments have waited over $max_age_minutes minutes for a storage"
  # Read before the storages are, so every one of them must have it.
  archived="$(psql_value "select substring(last_archived_wal from '^[0-9A-F]{24}') from pg_catalog.pg_stat_archiver")"
  for repo in "${repos[@]}"; do
    if ! inspect_wal "$repo" "$archived"; then
      echo "storage $repo cannot be read"
      continue
    fi
    if [[ -n "$wal_gap" && "$mode" == run ]] && close_gap "$repo" >&2; then
      inspect_wal "$repo" "$archived" || true
    fi
    if [[ -n "$wal_gap" ]]; then
      echo "storage $repo: WAL is missing from segment $(segment_name "$wal_gap") on; a restore ends there until the next base backup"
    fi
    age=$((($(date +%s) - $(date -d "$base_stop" +%s)) / 3600))
    ((age < base_max_age_hours)) || echo "storage $repo: the last base backup is $age hours old"
    for index in "${!labels[@]}"; do
      copied="$(copied_at "$repo" "$index")"
      if [[ -z "$copied" ]]; then
        echo "storage $repo: files \"${labels[index]}\" were never copied"
        continue
      fi
      age=$((($(date +%s) - $(date -d "$copied" +%s)) / 60))
      ((age <= max_age_minutes)) || echo "storage $repo: files \"${labels[index]}\" were last copied $age minutes ago"
    done
  done
}

# When the files of a label last reached a storage, or nothing.
copied_at() {
  local stamp
  # More than one only when a run could not delete the hour before.
  stamp="$(docker run --rm "${rclone_env[@]}" "$rclone_image" cat "crypt$1:last-copied/${labels[$2]}" 2> /dev/null |
    sort | tail -n 1)" || true
  [[ "$stamp" =~ ^([0-9]{4})([0-9]{2})([0-9]{2})T([0-9]{2})([0-9]{2})([0-9]{2})Z$ ]] || return 0
  printf '%s-%s-%s %s:%s:%s UTC\n' "${BASH_REMATCH[@]:1}"
}

# --- Commands -------------------------------------------------------------------------------

run() {
  local problems
  # One copy at a time. The nightly comparison may hold the lock for a while.
  exec 9> "$state_dir/files.lock"
  flock -w 1800 9 || fail "another copy of the files has run for 30 minutes"
  copy_files quick || true
  flock -u 9
  problems="$(find_problems)"
  if [[ -z "$problems" ]]; then
    touch "$state_dir/last-good-run"
    return
  fi
  printf '%s\n' "$problems" >&2
  # A storage that does not answer once is no alarm. One that stays away is.
  if [[ -n "$(find "$state_dir" -name last-good-run -mmin "-$max_age_minutes")" ]]; then
    echo "The last good run is less than $max_age_minutes minutes ago; trying again." >&2
    return
  fi
  fail "the backup is not current"
}

take_base_backup() {
  local repo failed=""
  for repo in "${repos[@]}"; do
    pgbackrest --repo="$repo" --type="$1" backup || {
      echo "continuous-backup: no base backup in storage $repo" >&2
      failed=1
    }
  done
  [[ -z "$failed" ]]
}

base() {
  local type=incr failed=""
  # The first backup of a storage is a full one whatever is asked for.
  [[ "$(date -u +%u)" != 7 ]] || type=full
  take_base_backup "$type" || failed=1
  exec 9> "$state_dir/files.lock"
  flock -w 1800 9 || fail "another copy of the files has run for 30 minutes"
  copy_files exact || failed=1
  forget_removed_files || failed=1
  [[ -z "$failed" ]] || fail "the base backup did not finish"
}

wait_for_postgres() {
  local try
  for try in $(seq 60); do
    if psql_value "select 1" > /dev/null 2>&1; then return; fi
    sleep 1
  done
  fail "Postgres did not come back within $try seconds"
}

enable() {
  local index free_mib history
  compose exec -T postgres sh -c 'command -v pgbackrest' < /dev/null > /dev/null ||
    fail "the Postgres image of this instance has no pgBackRest: use the platform's catalyst-postgres image"
  if compose exec -T postgres test -e "$own_dir/restored" < /dev/null && [[ -z "$take_over" ]]; then
    fail "this server was restored from the backup. Two servers writing to it would spoil it: turn the old one off for good, then run \"enable --take-over\""
  fi
  [[ "$(psql_value "select setting::bigint * case unit when 'B' then 1 else 0 end from pg_settings where name = 'wal_segment_size'")" == "$wal_segment_bytes" ]] ||
    fail "WAL segments of this server are not 16 MB"
  free_mib="$(compose exec -T postgres df -Pm "$data_dir" < /dev/null | awk 'NR == 2 { print $4 }')"
  ((free_mib > queue_max_mib + 1024)) ||
    echo "Warning: $free_mib MiB are free. While a storage is gone, Postgres keeps up to $((queue_max_mib + 512)) MiB of WAL here." >&2
  for index in "${!sources[@]}"; do
    [[ "${sources[index]}" != /* || -d "${sources[index]}" ]] || fail "no directory ${sources[index]}"
  done
  configure_rclone

  # shellcheck disable=SC2016
  pgbackrest_config | compose exec -T --user postgres postgres \
    sh -c 'umask 077; mkdir -p "${1%/*}"; cat > "$1"' sh "$config.new"
  # Before anything changes: this refuses a wrong key, a wrong credential and a storage that
  # holds the backup of another server.
  config="$config.new" pgbackrest stanza-create ||
    fail "a storage does not take the backup of this server with these settings; nothing was changed"
  compose exec -T postgres mv "$config.new" "$config" < /dev/null
  # A restored server is on a new timeline, and wrote its history file while it did not archive.
  # Until the first base backup from here is complete, a restore starts from an older one and
  # finds what this server writes by that file only. So it goes first.
  history="$data_dir/pg_wal/$(psql_value "select left(pg_walfile_name(pg_current_wal_lsn()), 8)").history"
  if compose exec -T postgres test -e "$history" < /dev/null; then
    pgbackrest --no-archive-async archive-push "$history" || fail "the timeline's history did not reach a storage"
  fi
  psql_value "alter system set archive_mode = 'on'"
  psql_value "alter system set archive_command = '$(archive_command)'"
  psql_value "alter system set archive_timeout = '60s'"
  psql_value "select pg_reload_conf()" > /dev/null
  if [[ "$(psql_value "show archive_mode")" != on ]]; then
    echo "Restarting Postgres: archiving starts only then."
    compose restart postgres
    wait_for_postgres
  fi
  pgbackrest check
  compose exec -T postgres rm -f "$own_dir/restored" < /dev/null
  echo "Postgres archives its WAL. Taking a full backup."
  take_base_backup full || fail "no full backup"
  echo "Copying the files."
  install -d -m 0700 "$state_dir"
  copy_files exact || fail "the files were not copied"
  touch "$state_dir/last-good-run"

  install -m 0644 "$app_dir/deploy/systemd/$unit".{service,timer} \
    "$app_dir/deploy/systemd/$base_unit".{service,timer} /etc/systemd/system/
  systemctl daemon-reload
  systemctl enable --now "$unit.timer" "$base_unit.timer"
  echo "The continuous backup is on. Keep CONTINUOUS_BACKUP_KEY outside this server: without it nothing can be restored."
}

disable() {
  systemctl disable --now "$unit.timer" "$base_unit.timer" 2> /dev/null || true
  # archive_mode changes with the next restart only. Until then Postgres "archives" with
  # /bin/true, or its WAL would pile up.
  psql_value "alter system set archive_mode = 'off'"
  psql_value "alter system set archive_command = '/bin/true'"
  psql_value "alter system reset archive_timeout"
  psql_value "select pg_reload_conf()" > /dev/null
  compose exec -T postgres rm -f "$config" < /dev/null
  echo "The continuous backup is off. What the storage holds stays there; the nightly dump goes on."
}

status() {
  local repo index problems
  configure_rclone
  for repo in "${repos[@]}"; do
    echo "== Storage $repo: ${buckets[repo]} at ${endpoints[repo]}"
    pgbackrest --repo="$repo" info || true
    for index in "${!labels[@]}"; do
      echo "files \"${labels[index]}\" (${sources[index]}): last copied $(copied_at "$repo" "$index")"
    done
  done
  problems="$(find_problems)"
  if [[ -n "$problems" ]]; then
    printf '%s\n' "$problems" >&2
    fail "the backup is not in order"
  fi
  echo "In order: every storage has all WAL since its last base backup, and recent files. Only a restore proves the content."
}

restore() {
  local repo=1 running index copied started recovered="" copied_files status
  started="$(date +%s)"
  if [[ -n "$from_copy" ]]; then
    [[ " ${repos[*]} " == *" 2 "* ]] || fail "no CONTINUOUS_BACKUP_COPY_* settings in $env_file"
    repo=2
  fi
  running="$(compose ps --services --status running | grep -v -x -e caddy || true)"
  [[ -z "$running" ]] || fail "stop these services first: $(paste -sd ' ' - <<< "$running")"
  # pg_control is the last file pgBackRest restores: without it, an earlier try was cut off.
  if compose run --rm -T --no-deps --entrypoint test postgres -e "$data_dir/global/pg_control" < /dev/null; then
    fail "this server already has a database. A restore needs an empty data volume; nothing was changed"
  fi

  # Everything that can be refused is refused before anything is written.
  inspect_wal "$repo" || fail "storage $repo cannot be restored with these settings and this key"
  echo "Storage $repo: base backup of $base_stop, WAL up to segment $(segment_name "$wal_last")"
  if [[ -n "$wal_gap" ]]; then
    echo "WAL is missing from segment $(segment_name "$wal_gap") on. Postgres would stop there and everything later would be lost." >&2
    [[ -n "$accept_gap" ]] ||
      fail "nothing was changed. Try --from-copy, or --accept-gap to restore up to the gap"
    wal_last=$((wal_gap - 1))
  fi
  configure_rclone
  for index in "${!labels[@]}"; do
    copied="$(copied_at "$repo" "$index")"
    [[ -n "$copied" ]] || fail "storage $repo holds no files \"${labels[index]}\" that this key opens; nothing was changed"
    echo "Files \"${labels[index]}\": copy of $copied"
  done

  for index in "${!labels[@]}"; do
    # Before Postgres, so that a restore cut off here can run again. What the instance still
    # has is left alone: after the loss of the server only, its bucket is newer than the backup.
    status=0
    # shellcheck disable=SC2016
    copied_files="$(rclone_files "$index" rw '
      metadata=""
      [ "$files" != /files ] || metadata=--metadata
      rclone copy "$1:current/$2" "$files" --ignore-existing $metadata \
        --fast-list --transfers 8 --checkers 16
      rclone size "$files" --fast-list' \
      sh "crypt$repo" "${labels[index]}")" || status=$?
    # 3: the instance had no file under this label when it was last copied.
    [[ "$status" == 0 || "$status" == 3 ]] || fail "files \"${labels[index]}\" were not restored completely; run the restore again"
    echo "Files \"${labels[index]}\": ${copied_files//$'\n'/, }"
  done
  echo "Restoring Postgres"
  # The config goes into the volume, because the recovery fetches WAL with it. Archiving is off
  # in the restored server.
  # shellcheck disable=SC2016
  pgbackrest_config | compose run --rm -T --no-deps --entrypoint bash postgres -euc '
    umask 077
    chown postgres:postgres "$1"
    chmod 0700 "$1"
    cat > /tmp/pgbackrest.conf
    chown postgres:postgres /tmp/pgbackrest.conf
    # Goes on where an earlier try was cut off.
    delta=--no-delta
    [ ! -e "$1/backup.manifest" ] || delta=--delta
    gosu postgres pgbackrest --config=/tmp/pgbackrest.conf --stanza="$2" --repo="$3" \
      "$delta" --archive-mode=off \
      --recovery-option="restore_command=pgbackrest --config=$1/continuous-backup/pgbackrest.conf --stanza=$2 --repo=$3 archive-get %f \"%p\"" \
      restore
    gosu postgres mkdir -p "$1/continuous-backup"
    cp -p /tmp/pgbackrest.conf "$1/continuous-backup/pgbackrest.conf"
    gosu postgres touch "$1/continuous-backup/restored"' \
    bash "$data_dir" "$stanza" "$repo"
  echo "Base backup restored after $(($(date +%s) - started)) s. Replaying the WAL."
  compose up -d postgres
  while [[ "$recovered" != f ]]; do
    sleep 1
    recovered="$(psql_value "select pg_is_in_recovery()" 2> /dev/null)" || true
    if [[ "$(docker inspect -f '{{.RestartCount}}' "$(compose ps --all -q postgres)")" != 0 ]]; then
      compose logs --tail=30 postgres >&2
      fail "Postgres does not start from the restored data"
    fi
  done
  # An unreachable storage looks to Postgres like the end of the WAL, so compare.
  [[ "$(psql_value "select pg_wal_lsn_diff(pg_last_wal_replay_lsn(), '0/0') > $wal_last::numeric * $wal_segment_bytes")" == t ]] ||
    fail "the recovery ended before segment $(segment_name "$wal_last"), at $(psql_value "select pg_last_wal_replay_lsn()"). Remove the Postgres volume and restore again"
  echo "Postgres is back after $(($(date +%s) - started)) s. Last transaction: $(psql_value "select pg_last_xact_replay_timestamp()")"

  echo "Restored after $(($(date +%s) - started)) s. This server does not write to the backup yet."
  echo "When it replaces the old one for good: sudo $app_dir/continuous-backup.sh enable --take-over"
}

cd "$app_dir"
case "$mode" in
  run | base)
    install -d -m 0700 "$state_dir"
    configure_rclone
    ;;
esac
"$mode"
