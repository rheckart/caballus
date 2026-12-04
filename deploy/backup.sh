#!/usr/bin/env bash
# ADR 0006 / ADR 0033 durability story: Litestream v0.5 continuous LTX
# replication to MEGA S4, verified every fifteen minutes, restored and checked
# nightly, and archived monthly for long-term retention.
#
#   backup.sh replication-check  sync + verify remote LTX frames (every 15 min)
#   backup.sh restore-check      cold-restore each org DB & verify integrity (nightly)
#   backup.sh monthly-archive    cold-restore + gzip + immutable S4 archive (monthly)
#
# Run by the systemd timers in deploy/systemd/, and by hand the same way.
#
# A job that succeeds writes a stamp into backup-state/, which the application
# container mounts read-only and `/health` reads (scripts/backup-freshness.mjs).
# A stamp is written **after** every organisation DB passes and never before, so
# a failure anywhere leaves the previous stamp to go stale — that is the alert.
set -euo pipefail

MODE="${1:-}"
STACK="${CABALLUS_STACK:-/docker/caballus}"
DATA_DIR="${CABALLUS_DATA_DIR:-$STACK/data}"
ORGS_DIR="$DATA_DIR/orgs"
STATE="$STACK/backup-state"
WORK="$STACK/backup-work"
ENV_FILE="$STACK/backup.env"

LITESTREAM_IMAGE="${CABALLUS_LITESTREAM_IMAGE:-litestream/litestream:0.5@sha256:d079dc4d93507f3ac8c7b6a34ede85433056002eacc463f401dc5624e7fff25c}"
RCLONE_IMAGE="${CABALLUS_RCLONE_IMAGE:-rclone/rclone:1.74.0}"
S3_ENDPOINT="${CABALLUS_S3_ENDPOINT:-https://s3.ca-central-1.s4.mega.io}"
S3_REGION="${CABALLUS_S3_REGION:-ca-central-1}"
S3_PATH_PREFIX="${CABALLUS_S3_PATH_PREFIX:-orgs}"
LITESTREAM_SOCKET="${CABALLUS_LITESTREAM_SOCKET:-/tmp/litestream.sock}"
DOCKER_NETWORK="${CABALLUS_BACKUP_DOCKER_NETWORK:-}"
LITESTREAM_CONTAINER="${CABALLUS_LITESTREAM_CONTAINER:-}"
VERIFY_CMD="${CABALLUS_VERIFY_CMD:-}"

say() { printf '==> %s\n' "$*"; }
die() { printf 'backup: %s\n' "$*" >&2; exit 1; }

case "$MODE" in
  replication-check | restore-check | monthly-archive) ;;
  *) die "usage: backup.sh replication-check|restore-check|monthly-archive" ;;
esac

# Restored DBs and archive files hold volunteers' names and mobile numbers.
# Nothing written here should exist at a mode another account on the box reads.
umask 077

[ -r "$ENV_FILE" ] || die "no $ENV_FILE — render it with render-env.sh (docs/deploy.md, Backups)"

env_val() {
  sed -nE "s/^$1=(.*)$/\1/p" "$ENV_FILE" | tail -n 1
}

BUCKET=$(env_val CABALLUS_BACKUP_BUCKET)
S4_KEY=$(env_val S4_ACCESS_KEY_ID)
S4_SECRET=$(env_val S4_SECRET_ACCESS_KEY)
[ -n "$BUCKET" ] || die "CABALLUS_BACKUP_BUCKET is empty in $ENV_FILE"
[ -n "$S4_KEY" ] || die "S4_ACCESS_KEY_ID is empty in $ENV_FILE"
[ -n "$S4_SECRET" ] || die "S4_SECRET_ACCESS_KEY is empty in $ENV_FILE"

if [ "$(id -u)" = "0" ]; then
  BACKUP_USER="${CABALLUS_BACKUP_USER:-1000:1000}"
else
  BACKUP_USER="${CABALLUS_BACKUP_USER:-$(id -u):$(id -g)}"
fi

mkdir -p "$WORK"
if [ "$(id -u)" = "0" ]; then
  chown "$BACKUP_USER" "$WORK"
fi
chmod 700 "$WORK"

# The state directory is the one thing here the application reads, as the
# container's `node` user, and it holds nothing but two timestamps.
mkdir -p "$STATE"
chmod 755 "$STATE"

# One job at a time. A monthly archive or restore check must not race a
# replication check over $WORK.
exec 9>"$STACK/backup.lock"
flock -w 900 9 || die "another backup job has held the lock for fifteen minutes"

cd "$STACK"

[ -d "$ORGS_DIR" ] || die "no org databases directory at $ORGS_DIR"
shopt -s nullglob
ORG_DB_PATHS=("$ORGS_DIR"/*.db)
shopt -u nullglob
[ "${#ORG_DB_PATHS[@]}" -gt 0 ] || die "no organisation databases found in $ORGS_DIR"

mapfile -t ORG_FILES < <(
  for path in "${ORG_DB_PATHS[@]}"; do
    basename "$path"
  done | LC_ALL=C sort
)

litestream_exec() {
  if [ -n "$LITESTREAM_CONTAINER" ]; then
    docker exec "$LITESTREAM_CONTAINER" "$@"
  else
    docker compose exec -T litestream "$@"
  fi
}

litestream_cold() {
  local net_args=()
  if [ -n "$DOCKER_NETWORK" ]; then
    net_args=(--network "$DOCKER_NETWORK")
  fi
  docker run --rm \
    --user "$BACKUP_USER" \
    --env-file "$ENV_FILE" \
    "${net_args[@]}" \
    -v "$WORK:/work" \
    "$LITESTREAM_IMAGE" "$@"
}

rclone() {
  local net_args=()
  if [ -n "$DOCKER_NETWORK" ]; then
    net_args=(--network "$DOCKER_NETWORK")
  fi
  # Configured wholly by the environment, so the config file it would otherwise
  # look for — and complain about on every call — is told to be nothing.
  docker run --rm \
    --user "$BACKUP_USER" \
    --env-file "$ENV_FILE" \
    -e RCLONE_CONFIG=/dev/null \
    "${net_args[@]}" \
    -v "$WORK:/work" \
    "$RCLONE_IMAGE" "$@"
}

write_dr_config() {
  local org_file="$1"
  local target_path="$2"
  cat > "$WORK/dr.yml" <<EOF
access-key-id: \${S4_ACCESS_KEY_ID}
secret-access-key: \${S4_SECRET_ACCESS_KEY}

dbs:
  - path: ${target_path}
    replica:
      type: s3
      region: ${S3_REGION}
      endpoint: ${S3_ENDPOINT}
      bucket: ${BUCKET}
      path: ${S3_PATH_PREFIX}/${org_file}
      force-path-style: true
EOF
  if [ "$(id -u)" = "0" ]; then
    chown "$BACKUP_USER" "$WORK/dr.yml"
  fi
  chmod 600 "$WORK/dr.yml"
}

verify_restored_db() {
  local live_path="$1"
  local restored_path="$2"
  local org_file
  org_file=$(basename "$live_path")
  if [ -n "$VERIFY_CMD" ]; then
    local -a verify_argv
    read -r -a verify_argv <<< "$VERIFY_CMD"
    "${verify_argv[@]}" "$live_path" "$restored_path"
  else
    # SQLite requires scratch directory write access to create transient `-shm`
    # files for a WAL-mode restored database even when opened read-only.
    docker compose run --rm -T --no-deps --entrypoint node \
      -v "$WORK:/work" app \
      /app/scripts/verify-sqlite-restore.mjs "/data/orgs/$org_file" "/work/$(basename "$restored_path")"
  fi
}

stamp() {
  date -u +%Y-%m-%dT%H:%M:%SZ > "$STATE/.$1.next"
  chmod 644 "$STATE/.$1.next"
  mv "$STATE/.$1.next" "$STATE/$1"
}

cleanup() {
  rm -f "$WORK"/*.db "$WORK"/*.db-wal "$WORK"/*.db-shm "$WORK"/*.yml "$WORK"/*.gz
}
trap cleanup EXIT

# Prove the Litestream sidecar daemon is up and answering on its control socket
# before inspecting or syncing individual databases.
litestream_exec litestream info -socket "$LITESTREAM_SOCKET" >/dev/null \
  || die "litestream daemon is not answering on $LITESTREAM_SOCKET"

case "$MODE" in
  replication-check)
    for org_file in "${ORG_FILES[@]}"; do
      litestream_exec litestream sync -wait -timeout 30 -socket "$LITESTREAM_SOCKET" "/data/orgs/$org_file" >/dev/null
      write_dr_config "$org_file" "/work/check.db"
      ltx_out=$(litestream_cold ltx -config /work/dr.yml -level all /work/check.db)
      ltx_count=$(awk 'NF && $1 != "min_txid" { count++ } END { print count + 0 }' <<< "$ltx_out")
      [ "$ltx_count" -ge 1 ] \
        || die "no remote LTX frames found in s4:$BUCKET/$S3_PATH_PREFIX/$org_file"
      say "$org_file: $ltx_count remote LTX segment(s) verified"
      rm -f "$WORK/dr.yml"
    done
    stamp last-backup
    say "replication check passed for ${#ORG_FILES[@]} org database(s)"
    ;;

  restore-check)
    for org_file in "${ORG_FILES[@]}"; do
      litestream_exec litestream sync -wait -timeout 30 -socket "$LITESTREAM_SOCKET" "/data/orgs/$org_file" >/dev/null
      restored_local="$WORK/${org_file}.restored.db"
      rm -f "${restored_local}" "${restored_local}-wal" "${restored_local}-shm" "$WORK/dr.yml"
      write_dr_config "$org_file" "/work/${org_file}.restored.db"
      litestream_cold restore -config /work/dr.yml -integrity-check full \
        -o "/work/${org_file}.restored.db" "/work/${org_file}.restored.db" >/dev/null
      verify_restored_db "$ORGS_DIR/$org_file" "$restored_local"
      rm -f "${restored_local}" "${restored_local}-wal" "${restored_local}-shm" "$WORK/dr.yml"
      say "$org_file: cold restore and integrity verified"
    done
    stamp last-restore-check
    say "restore check passed for ${#ORG_FILES[@]} org database(s)"
    ;;

  monthly-archive)
    MONTH=$(date -u +%Y-%m)
    for org_file in "${ORG_FILES[@]}"; do
      litestream_exec litestream sync -wait -timeout 30 -socket "$LITESTREAM_SOCKET" "/data/orgs/$org_file" >/dev/null
      archive_local="$WORK/${org_file}.archive.db"
      gz_local="$WORK/${org_file}.gz"
      rm -f "$archive_local" "${archive_local}-wal" "${archive_local}-shm" "$gz_local" "$WORK/dr.yml"
      write_dr_config "$org_file" "/work/${org_file}.archive.db"
      litestream_cold restore -config /work/dr.yml -integrity-check full \
        -o "/work/${org_file}.archive.db" "/work/${org_file}.archive.db" >/dev/null
      gzip -9 -c "$archive_local" > "$gz_local"
      if [ "$(id -u)" = "0" ]; then
        chown "$BACKUP_USER" "$gz_local"
      fi
      chmod 600 "$gz_local"
      rclone copyto "/work/${org_file}.gz" "s4:$BUCKET/monthly-archives/$MONTH/${org_file}.gz"
      rm -f "$archive_local" "${archive_local}-wal" "${archive_local}-shm" "$gz_local" "$WORK/dr.yml"
      say "$org_file: archived to monthly-archives/$MONTH/${org_file}.gz"
    done
    say "monthly archive complete for ${#ORG_FILES[@]} org database(s)"
    ;;
esac
