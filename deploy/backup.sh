#!/usr/bin/env bash
#
# Template Gallery backup: Postgres custom-format dump + object-storage snapshot,
# timestamped, checksummed, with daily/weekly retention and a --verify mode that
# restores the dump into a scratch database and compares row counts.
#
# Usage:
#   deploy/backup.sh                 take a backup set
#   deploy/backup.sh --verify        verify the newest set (restores to scratch DB)
#   deploy/backup.sh --verify <dir>  verify a specific set directory
#   deploy/backup.sh --help
#
# Environment (see deploy/.env.production.example):
#   DATABASE_URL            required, the database to dump
#   BACKUP_ROOT             required, e.g. /var/backups/template-gallery
#   BACKUP_ADMIN_DATABASE_URL  optional, a DSN that may CREATE DATABASE for
#                           --verify (defaults to DATABASE_URL rewritten to the
#                           /postgres maintenance database)
#   STORAGE_DRIVER          fs (default) | s3
#   STORAGE_DIR             fs storage root, default /data/storage
#   S3_BUCKET, S3_ENDPOINT  s3 backup source (requires the aws CLI)
#   BACKUP_S3_URL           optional off-host destination, e.g.
#                           s3://tg-backups/template-gallery
#   RETENTION_DAILY         default 7
#   RETENTION_WEEKLY        default 4
#
# Exit codes: 0 ok, 1 failure, 2 usage, 3 cannot create the scratch database.
set -euo pipefail

TABLES_DEFAULT="email_template template_version ingest_event api_key thumbnail_job"
TABLES=${TABLES:-$TABLES_DEFAULT}

BACKUP_ROOT=${BACKUP_ROOT:-}
DATABASE_URL=${DATABASE_URL:-}
STORAGE_DRIVER=${STORAGE_DRIVER:-fs}
STORAGE_DIR=${STORAGE_DIR:-/data/storage}
BACKUP_S3_URL=${BACKUP_S3_URL:-}
RETENTION_DAILY=${RETENTION_DAILY:-7}
RETENTION_WEEKLY=${RETENTION_WEEKLY:-4}

SCRATCH_DB=""
TMP_DIR=""

log() { printf '[backup] %s\n' "$*" >&2; }
warn() { printf '[backup] WARN: %s\n' "$*" >&2; }
die() {
  printf '[backup] ERROR: %s\n' "$*" >&2
  exit 1
}

usage() {
  sed -n '2,32p' "$0" | sed 's/^# \{0,1\}//'
}

cleanup() {
  if [ -n "$SCRATCH_DB" ] && [ -n "${ADMIN_URL:-}" ]; then
    psql "$ADMIN_URL" -v ON_ERROR_STOP=0 -q -c "DROP DATABASE IF EXISTS \"$SCRATCH_DB\" WITH (FORCE)" \
      >/dev/null 2>&1 || warn "could not drop scratch database $SCRATCH_DB"
  fi
  if [ -n "$TMP_DIR" ] && [ -d "$TMP_DIR" ]; then
    rm -rf "$TMP_DIR"
  fi
}
trap cleanup EXIT

require_cmd() {
  command -v "$1" >/dev/null 2>&1 || die "required command not found: $1"
}

require_config() {
  [ -n "$DATABASE_URL" ] || die "DATABASE_URL is not set"
  [ -n "$BACKUP_ROOT" ] || die "BACKUP_ROOT is not set (e.g. /var/backups/template-gallery)"
}

row_count() {
  # $1 = DSN, $2 = table
  psql "$1" -v ON_ERROR_STOP=1 -tAc "SELECT count(*) FROM \"$2\"" 2>/dev/null || printf 'missing\n'
}

storage_file_count() {
  # $1 = directory
  find "$1" -type f 2>/dev/null | wc -l | tr -d ' '
}

# ---------------------------------------------------------------------------
# Take a backup set
# ---------------------------------------------------------------------------
do_backup() {
  require_config
  require_cmd pg_dump
  require_cmd psql
  require_cmd sha256sum

  local ts set dir_count
  ts=$(date -u +%Y%m%dT%H%M%SZ)
  set="$BACKUP_ROOT/$ts"
  mkdir -p "$set"
  log "writing backup set $set"

  pg_dump --format=custom --no-owner --no-privileges --compress=9 \
    --file="$set/db.dump" "$DATABASE_URL"
  log "database dump: $(du -h "$set/db.dump" | cut -f1)"

  : >"$set/rowcounts.tsv"
  local table count
  for table in $TABLES; do
    count=$(row_count "$DATABASE_URL" "$table")
    printf '%s\t%s\n' "$table" "$count" >>"$set/rowcounts.tsv"
  done

  local storage_files=0 storage_note="skipped"
  if [ "$STORAGE_DRIVER" = "s3" ]; then
    if command -v aws >/dev/null 2>&1 && [ -n "${S3_BUCKET:-}" ]; then
      log "syncing s3://$S3_BUCKET to the backup set"
      aws s3 sync "s3://$S3_BUCKET" "$set/storage" --only-show-errors
      storage_files=$(storage_file_count "$set/storage")
      storage_note="s3-sync"
    else
      warn "STORAGE_DRIVER=s3 but the aws CLI or S3_BUCKET is missing; storage is NOT in this set"
      storage_note="s3-skipped"
    fi
  elif [ -d "$STORAGE_DIR" ]; then
    dir_count=$(storage_file_count "$STORAGE_DIR")
    if [ "$dir_count" -gt 0 ]; then
      # Archive contents relative to STORAGE_DIR, not the directory itself, so a
      # restore does not depend on the target being named the same.
      tar -czf "$set/storage.tar.gz" -C "$STORAGE_DIR" .
      storage_files=$dir_count
      storage_note="tar"
      log "storage archive: $storage_files files"
    else
      log "storage directory is empty; no archive written"
      storage_note="empty"
    fi
  else
    warn "STORAGE_DIR $STORAGE_DIR does not exist; no storage archive written"
    storage_note="missing"
  fi

  # Manifest is written before the checksum file so the checksums cover the
  # payload only, not the manifest describing it.
  {
    printf 'created_at=%s\n' "$ts"
    printf 'host=%s\n' "$(hostname 2>/dev/null || echo unknown)"
    printf 'pg_dump=%s\n' "$(pg_dump --version | awk '{print $3}')"
    printf 'storage_driver=%s\n' "$STORAGE_DRIVER"
    printf 'storage_note=%s\n' "$storage_note"
    printf 'storage_files=%s\n' "$storage_files"
    printf 'tables=%s\n' "$TABLES"
  } >"$set/manifest.env"

  (
    cd "$set"
    if [ -f storage.tar.gz ]; then
      sha256sum db.dump storage.tar.gz >SHA256SUMS
    else
      sha256sum db.dump >SHA256SUMS
    fi
  )

  # Weekly copy on Sunday (ISO weekday 7), hard-linked so it costs no space.
  if [ "$(date -u +%u)" -eq 7 ]; then
    mkdir -p "$BACKUP_ROOT/weekly"
    cp -al "$set" "$BACKUP_ROOT/weekly/$ts" 2>/dev/null || cp -a "$set" "$BACKUP_ROOT/weekly/$ts"
    log "weekly copy: $BACKUP_ROOT/weekly/$ts"
  fi

  prune "$BACKUP_ROOT" "$RETENTION_DAILY" "daily"
  prune "$BACKUP_ROOT/weekly" "$RETENTION_WEEKLY" "weekly"

  if [ -n "$BACKUP_S3_URL" ]; then
    if command -v aws >/dev/null 2>&1; then
      log "uploading to $BACKUP_S3_URL/$ts/"
      aws s3 cp "$set" "$BACKUP_S3_URL/$ts/" --recursive --only-show-errors
    else
      warn "BACKUP_S3_URL is set but the aws CLI is missing; backup stayed local"
    fi
  fi

  log "done: $set"
  printf '%s\n' "$set"
}

prune() {
  # $1 = directory, $2 = keep count, $3 = label
  local dir=$1 keep=$2 label=$3 excess
  [ -d "$dir" ] || return 0
  excess=$(find "$dir" -mindepth 1 -maxdepth 1 -type d -name '20*' | sort | head -n "-$keep" || true)
  if [ -n "$excess" ]; then
    printf '%s\n' "$excess" | while IFS= read -r old; do
      [ -n "$old" ] || continue
      log "pruning $label set $old"
      rm -rf "$old"
    done
  fi
}

# ---------------------------------------------------------------------------
# Verify a backup set (restore into a scratch database, compare row counts)
# ---------------------------------------------------------------------------
do_verify() {
  require_cmd pg_restore
  require_cmd psql
  require_cmd sha256sum

  local set=${1:-}
  if [ -z "$set" ]; then
    [ -n "$BACKUP_ROOT" ] || die "BACKUP_ROOT is not set and no set directory was given"
    set=$(find "$BACKUP_ROOT" -mindepth 1 -maxdepth 1 -type d -name '20*' | sort | tail -n 1)
    [ -n "$set" ] || die "no backup sets found under $BACKUP_ROOT"
  fi
  [ -d "$set" ] || die "backup set not found: $set"
  [ -f "$set/db.dump" ] || die "missing $set/db.dump"
  [ -f "$set/rowcounts.tsv" ] || die "missing $set/rowcounts.tsv (cannot compare counts)"

  log "verifying $set"

  ( cd "$set" && sha256sum -c SHA256SUMS ) || die "checksum verification failed"

  local manifest_storage_files=0 storage_note="" created_at="unknown"
  # Parsed, never sourced: the manifest is generated data, not shell code.
  manifest_value() {
    sed -n "s/^$1=//p" "$set/manifest.env" 2>/dev/null | head -n 1
  }
  if [ -f "$set/manifest.env" ]; then
    manifest_storage_files=$(manifest_value storage_files)
    manifest_storage_files=${manifest_storage_files:-0}
    storage_note=$(manifest_value storage_note)
    created_at=$(manifest_value created_at)
  fi
  log "manifest: created_at=$created_at storage=${storage_note:-unknown} files=$manifest_storage_files"

  if [ -f "$set/storage.tar.gz" ]; then
    TMP_DIR=$(mktemp -d)
    tar -xzf "$set/storage.tar.gz" -C "$TMP_DIR"
    local extracted
    extracted=$(storage_file_count "$TMP_DIR")
    [ "$extracted" -eq "$manifest_storage_files" ] ||
      die "storage file count mismatch: archive has $extracted, manifest says $manifest_storage_files"
    log "storage archive OK ($extracted files)"
  fi

  ADMIN_URL=${BACKUP_ADMIN_DATABASE_URL:-}
  if [ -z "$ADMIN_URL" ]; then
    [ -n "$DATABASE_URL" ] || die "DATABASE_URL or BACKUP_ADMIN_DATABASE_URL must be set for --verify"
    ADMIN_URL=$(printf '%s\n' "$DATABASE_URL" | sed -E 's#^(postgres(ql)?://[^/]+)/[^?]*#\1/postgres#')
  fi

  SCRATCH_DB="tg_verify_$(date -u +%Y%m%d%H%M%S)_$$"
  if ! psql "$ADMIN_URL" -v ON_ERROR_STOP=1 -q -c "CREATE DATABASE \"$SCRATCH_DB\"" >/dev/null 2>&1; then
    SCRATCH_DB=""
    warn "cannot create a scratch database; grant CREATEDB to the role or set BACKUP_ADMIN_DATABASE_URL"
    exit 3
  fi
  log "restoring into scratch database $SCRATCH_DB"

  local scratch_url
  scratch_url=$(printf '%s\n' "$ADMIN_URL" | sed -E "s#/postgres([?].*)?\$#/$SCRATCH_DB#")
  pg_restore --no-owner --no-privileges --single-transaction --exit-on-error \
    --dbname="$scratch_url" "$set/db.dump"

  local failed=0 table expected actual
  while IFS="$(printf '\t')" read -r table expected; do
    [ -n "$table" ] || continue
    actual=$(row_count "$scratch_url" "$table")
    if [ "$expected" = "$actual" ]; then
      log "  $table: $actual rows (expected $expected)"
    else
      warn "  $table: $actual rows but the backup recorded $expected"
      failed=1
    fi
  done <"$set/rowcounts.tsv"

  [ "$failed" -eq 0 ] || die "row counts do not match the backup manifest"
  log "verify OK"
}

case "${1:-}" in
  --help | -h)
    usage
    exit 0
    ;;
  --verify)
    shift || true
    do_verify "${1:-}"
    ;;
  "")
    do_backup
    ;;
  *)
    die "unknown argument: $1 (try --help)"
    ;;
esac
