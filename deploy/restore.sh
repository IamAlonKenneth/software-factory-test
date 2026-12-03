#!/usr/bin/env bash
#
# Template Gallery restore: load a backup set produced by deploy/backup.sh back
# into the live database (and storage), after taking a safety dump of what is
# about to be overwritten.
#
# Usage:
#   deploy/restore.sh --from <set-dir> --confirm
#   deploy/restore.sh --from <set-dir> --confirm --force      # skip safety dump
#   deploy/restore.sh --verify-only --from <set-dir>          # checksums only
#   deploy/restore.sh --help
#
# STOP THE APPLICATION FIRST — the restore drops and recreates every table:
#   docker compose -f deploy/compose.yaml --profile selfhosted stop api worker
#   deploy/restore.sh --from /var/backups/template-gallery/20261203T020000Z --confirm
#   docker compose -f deploy/compose.yaml --profile selfhosted start api worker
#
# Environment: DATABASE_URL (required), BACKUP_ROOT (for the safety dump),
# STORAGE_DRIVER (fs|s3), STORAGE_DIR, S3_BUCKET, BACKUP_ADMIN_DATABASE_URL.
#
# Exit codes: 0 ok, 1 failure, 2 usage.
set -euo pipefail

DATABASE_URL=${DATABASE_URL:-}
BACKUP_ROOT=${BACKUP_ROOT:-}
STORAGE_DRIVER=${STORAGE_DRIVER:-fs}
STORAGE_DIR=${STORAGE_DIR:-/data/storage}
TABLES=${TABLES:-email_template template_version ingest_event api_key thumbnail_job}

SET=""
CONFIRM=0
FORCE=0
VERIFY_ONLY=0

log() { printf '[restore] %s\n' "$*" >&2; }
warn() { printf '[restore] WARN: %s\n' "$*" >&2; }
die() {
  printf '[restore] ERROR: %s\n' "$*" >&2
  exit 1
}

usage() { sed -n '2,22p' "$0" | sed 's/^# \{0,1\}//'; }

require_cmd() {
  command -v "$1" >/dev/null 2>&1 || die "required command not found: $1"
}

row_count() {
  psql "$1" -v ON_ERROR_STOP=1 -tAc "SELECT count(*) FROM \"$2\"" 2>/dev/null || printf 'missing\n'
}

while [ $# -gt 0 ]; do
  case "$1" in
    --from)
      [ $# -ge 2 ] || die "--from needs a directory"
      SET=$2
      shift 2
      ;;
    --confirm) CONFIRM=1; shift ;;
    --force) FORCE=1; shift ;;
    --verify-only) VERIFY_ONLY=1; shift ;;
    --help | -h) usage; exit 0 ;;
    *) die "unknown argument: $1 (try --help)" ;;
  esac
done

[ -n "$SET" ] || die "--from <set-dir> is required (try --help)"
[ -d "$SET" ] || die "backup set not found: $SET"
[ -f "$SET/db.dump" ] || die "missing $SET/db.dump"

require_cmd sha256sum
if [ -f "$SET/SHA256SUMS" ]; then
  ( cd "$SET" && sha256sum -c SHA256SUMS ) || die "checksum verification failed"
else
  warn "no SHA256SUMS in $SET; continuing without integrity verification"
fi

if [ "$VERIFY_ONLY" -eq 1 ]; then
  log "checksums OK"
  exit 0
fi

[ "$CONFIRM" -eq 1 ] || die "refusing to restore without --confirm (this destroys current data)"
[ -n "$DATABASE_URL" ] || die "DATABASE_URL is not set"
require_cmd pg_restore
require_cmd psql

# --- safety dump of the current database -----------------------------------
if [ "$FORCE" -eq 0 ]; then
  require_cmd pg_dump
  [ -n "$BACKUP_ROOT" ] || die "BACKUP_ROOT is not set; needed for the safety dump (or pass --force)"
  mkdir -p "$BACKUP_ROOT/pre-restore"
  safety="$BACKUP_ROOT/pre-restore/pre-restore-$(date -u +%Y%m%dT%H%M%SZ).dump"
  log "safety dump of the current database -> $safety"
  pg_dump --format=custom --no-owner --no-privileges --file="$safety" "$DATABASE_URL"
else
  warn "--force: skipping the safety dump of the current database"
fi

# --- database ---------------------------------------------------------------
log "restoring database from $SET/db.dump"
pg_restore --clean --if-exists --no-owner --no-privileges --single-transaction \
  --exit-on-error --dbname="$DATABASE_URL" "$SET/db.dump"

# --- storage ----------------------------------------------------------------
if [ -f "$SET/storage.tar.gz" ]; then
  mkdir -p "$STORAGE_DIR"
  log "restoring storage into $STORAGE_DIR"
  # Clear the target first: restored objects, not a mix of old and new.
  find "$STORAGE_DIR" -mindepth 1 -maxdepth 1 -exec rm -rf {} +
  tar -xzf "$SET/storage.tar.gz" -C "$STORAGE_DIR"
  log "storage restored ($(find "$STORAGE_DIR" -type f | wc -l | tr -d ' ') files)"
elif [ "$STORAGE_DRIVER" = "s3" ] && [ -d "$SET/storage" ]; then
  command -v aws >/dev/null 2>&1 || die "aws CLI is required to restore S3 storage"
  [ -n "${S3_BUCKET:-}" ] || die "S3_BUCKET is not set"
  log "syncing $SET/storage to s3://$S3_BUCKET"
  # --delete makes the bucket match the backup; object versioning on the bucket
  # is the undo button if this is wrong.
  aws s3 sync "$SET/storage" "s3://$S3_BUCKET" --delete --only-show-errors
else
  warn "no storage payload in $SET (manifest note: $(grep -E '^storage_note=' "$SET/manifest.env" 2>/dev/null || echo unknown)); storage left untouched"
fi

# --- post-restore row-count check ------------------------------------------
if [ -f "$SET/rowcounts.tsv" ]; then
  failed=0
  while IFS="$(printf '\t')" read -r table expected; do
    [ -n "$table" ] || continue
    actual=$(row_count "$DATABASE_URL" "$table")
    if [ "$expected" = "$actual" ]; then
      log "  $table: $actual rows (expected $expected)"
    else
      warn "  $table: $actual rows but the backup recorded $expected"
      failed=1
    fi
  done <"$SET/rowcounts.tsv"
  [ "$failed" -eq 0 ] || die "restored row counts do not match the backup manifest"
fi

log "restore complete. Next: apply migrations and start the stack."
log "  docker compose -f deploy/compose.yaml --profile selfhosted start api worker"
log "  curl -fsS https://\$SITE_ADDRESS/api/v1/health"
