#!/usr/bin/env bash
#
# Build the operator deploy bundle.
#
#   dist/template-gallery-<shortsha>.tar.gz    the payload
#   dist/SHA256SUMS                            one line: the tarball's sha256
#
# Payload = the tracked source tree at HEAD (`git archive`: no .git, no
# node_modules/, no dist/, no var/) + a generated MANIFEST.txt + a bundle-
# internal SHA256SUMS over every payload file. `deploy/**` and the operator docs
# (docs/DEPLOY.md, docs/INTEGRATION.md, RUNBOOK.md, STATE.md) are tracked, so
# they arrive with the archive — the script asserts they are there and refuses to
# build a partial bundle.
#
# Re-runnable: the same sha is overwritten in place, never accumulated.
#
# Byte-reproducible on demand: tar entries are sorted, owned by 0/0 and stamped
# with one mtime, and gzip runs with -n (no name/mtime in the header). Set
# SOURCE_DATE_EPOCH to make the tarball byte-identical across runs:
#
#   SOURCE_DATE_EPOCH=$(git show -s --format=%ct HEAD) scripts/build-bundle.sh
#
# Without it, `build_date` records the real packaging time (one-second
# resolution), which is provenance the operator can trust — so two runs are not
# byte-identical. The manifest says which epoch was used.
#
# Usage:
#   scripts/build-bundle.sh                 # clean tree only (refuses otherwise)
#   scripts/build-bundle.sh --dirty         # allow uncommitted changes; the
#                                           # manifest records them
#   scripts/build-bundle.sh -o DIR          # output dir (default: ./dist)
#   scripts/build-bundle.sh --help
#
# Exit codes: 0 ok, 1 failure, 2 usage.
set -euo pipefail

REPO_ROOT=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
cd "$REPO_ROOT"

OUT_DIR="$REPO_ROOT/dist"
ALLOW_DIRTY=0
ROOT_PREFIX="template-gallery"

die() {
  printf 'build-bundle: ERROR: %s\n' "$*" >&2
  exit 1
}
log() { printf 'build-bundle: %s\n' "$*" >&2; }

usage() {
  sed -n '2,28p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
}

while [ $# -gt 0 ]; do
  case "$1" in
    --dirty) ALLOW_DIRTY=1; shift ;;
    -o | --out)
      [ $# -ge 2 ] || die "-o/--out needs a directory"
      OUT_DIR=$2
      shift 2
      ;;
    -h | --help) usage; exit 0 ;;
    *) die "unknown argument: $1 (try --help)" ;;
  esac
done

for cmd in git tar gzip sha256sum mktemp; do
  command -v "$cmd" >/dev/null 2>&1 || die "required command not found: $cmd"
done

git rev-parse --is-inside-work-tree >/dev/null 2>&1 || die "not a git repository: $REPO_ROOT"

# ---------------------------------------------------------------------------
# Identify the release
# ---------------------------------------------------------------------------
SHA=$(git rev-parse HEAD)
SHORT=$(git rev-parse --short=12 HEAD)
BRANCH=$(git rev-parse --abbrev-ref HEAD)
COMMIT_ISO=$(git show -s --format=%cI HEAD)
# SOURCE_DATE_EPOCH is the standard hook for byte-reproducible artifacts. Default
# to "now" so build_date is real provenance; the manifest records which one won.
BUILD_EPOCH=${SOURCE_DATE_EPOCH:-$(date -u +%s)}
BUILD_DATE=$(date -u -d "@$BUILD_EPOCH" +%Y-%m-%dT%H:%M:%SZ)
if [ -n "${SOURCE_DATE_EPOCH:-}" ]; then
  BUILD_DATE_SOURCE="SOURCE_DATE_EPOCH"
else
  BUILD_DATE_SOURCE="wall clock"
fi
BUILD_HOST=$(hostname 2>/dev/null || echo unknown)
ROOT_NAME="$ROOT_PREFIX-$SHORT"
TARBALL="$OUT_DIR/$ROOT_NAME.tar.gz"

# Ignored files (dist/, var/, .env) are invisible to `git status`, so this only
# sees real modifications, staged changes and untracked-but-not-ignored files.
STATUS=$(git status --porcelain=v1)
DIRTY_FILES=0
if [ -n "$STATUS" ]; then
  DIRTY_FILES=$(printf '%s\n' "$STATUS" | wc -l | tr -d ' ')
  if [ "$ALLOW_DIRTY" -eq 0 ]; then
    printf '%s\n' "$STATUS" >&2
    die "working tree is dirty ($DIRTY_FILES path(s) above); commit, stash, or re-run with --dirty"
  fi
  log "WARNING: building from a dirty tree ($DIRTY_FILES path(s)); MANIFEST.txt records it"
fi

# Everything the operator runbook tells them to use. A missing one is a bug in
# the release, not something to ship quietly.
REQUIRED=(
  RUNBOOK.md
  STATE.md
  docs/DEPLOY.md
  docs/INTEGRATION.md
  deploy/compose.yaml
  deploy/compose.seed.yaml
  deploy/Caddyfile
  deploy/Dockerfile.api
  deploy/Dockerfile.web
  deploy/Dockerfile.worker
  deploy/backup.sh
  deploy/restore.sh
  deploy/.env.production.example
  scripts/build-bundle.sh
)
for path in "${REQUIRED[@]}"; do
  git cat-file -e "HEAD:$path" 2>/dev/null || die "required file is not committed at HEAD: $path"
done

# ---------------------------------------------------------------------------
# Stage the payload
# ---------------------------------------------------------------------------
WORK_DIR=$(mktemp -d "${TMPDIR:-/tmp}/tg-bundle.XXXXXX")
cleanup() { rm -rf "$WORK_DIR"; }
trap cleanup EXIT
STAGE="$WORK_DIR/stage"
STAGE_ROOT="$STAGE/$ROOT_NAME"
mkdir -p "$STAGE_ROOT"

SOURCE_KIND="git archive HEAD"
log "extracting tracked tree at $SHORT ($BRANCH)"
git archive --format=tar HEAD | tar -x -C "$STAGE_ROOT"

# --dirty: overlay the working tree (modified, added and untracked files) so the
# bundle matches what the operator would build locally. Deletions are applied
# too. Without --dirty the tree is clean and this block never runs.
if [ "$ALLOW_DIRTY" -eq 1 ] && [ -n "$STATUS" ]; then
  SOURCE_KIND="git archive HEAD + working-tree overlay (dirty)"
  mapfile -t DIRTY_PATHS < <(git diff --name-only -z HEAD -- . | tr '\0' '\n')
  mapfile -t UNTRACKED_PATHS < <(git ls-files -z --others --exclude-standard | tr '\0' '\n')
  for rel in "${DIRTY_PATHS[@]:-}" "${UNTRACKED_PATHS[@]:-}"; do
    [ -n "$rel" ] || continue
    if [ -f "$rel" ]; then
      mkdir -p "$STAGE_ROOT/$(dirname "$rel")"
      cp -p "$rel" "$STAGE_ROOT/$rel"
    elif [ -e "$rel" ]; then
      mkdir -p "$STAGE_ROOT/$(dirname "$rel")"
      cp -Rp "$rel" "$STAGE_ROOT/$rel"
    else
      rm -f "$STAGE_ROOT/$rel" # deleted in the working tree
    fi
  done
  log "overlaid $DIRTY_FILES dirty path(s) from the working tree"
fi

# ---------------------------------------------------------------------------
# Guardrails: nothing that must not travel
# ---------------------------------------------------------------------------
for forbidden in .git node_modules dist var; do
  rm -rf "${STAGE_ROOT:?}/$forbidden"
  hit=$(find "$STAGE_ROOT" -name "$forbidden" -print -quit 2>/dev/null || true)
  [ -z "$hit" ] || die "forbidden path ended up in the bundle: $hit"
done

while IFS= read -r -d '' envfile; do
  case "$(basename "$envfile")" in
    .env.example | .env.production.example) ;;
    *) die "refusing to bundle a non-template env file: ${envfile#"$STAGE_ROOT"/}" ;;
  esac
done < <(find "$STAGE_ROOT" -type f -name '.env*' -print0)

while IFS= read -r -d '' keyfile; do
  die "refusing to bundle a key/cert file: ${keyfile#"$STAGE_ROOT"/}"
done < <(find "$STAGE_ROOT" -type f \( -name '*.pem' -o -name '*.key' \) -print0)

# ---------------------------------------------------------------------------
# Manifest + payload checksums
# ---------------------------------------------------------------------------
SUMS=$(mktemp "$WORK_DIR/sums.XXXXXX")
(
  cd "$STAGE_ROOT"
  find . -type f -print0 | LC_ALL=C sort -z | xargs -0 sha256sum
) | sed 's|  \./|  |' >"$SUMS"

PAYLOAD_FILES=$(wc -l <"$SUMS" | tr -d ' ')
PAYLOAD_BYTES=$(find "$STAGE_ROOT" -type f -printf '%s\n' | awk '{s+=$1} END {print s+0}')

{
  printf 'bundle=%s\n' "$ROOT_NAME"
  printf 'git_sha=%s\n' "$SHA"
  printf 'git_short=%s\n' "$SHORT"
  printf 'git_branch=%s\n' "$BRANCH"
  printf 'git_commit_date=%s\n' "$COMMIT_ISO"
  printf 'build_date=%s\n' "$BUILD_DATE"
  printf 'build_date_source=%s\n' "$BUILD_DATE_SOURCE"
  printf 'source_date_epoch=%s\n' "$BUILD_EPOCH"
  printf 'build_host=%s\n' "$BUILD_HOST"
  printf 'built_from=%s\n' "$SOURCE_KIND"
  printf 'dirty=%s\n' "$([ "$ALLOW_DIRTY" -eq 1 ] && [ -n "$STATUS" ] && echo yes || echo no)"
  printf 'dirty_files=%s\n' "$DIRTY_FILES"
  printf 'file_count=%s\n' "$PAYLOAD_FILES"
  printf 'total_bytes=%s\n' "$PAYLOAD_BYTES"
  printf 'verify_with=%s\n' "grep -E '^[0-9a-f]{64}  ' MANIFEST.txt | sha256sum -c -"
  printf '#\n'
  printf '# Payload sha256, one line per file (%s files). The two files that carry\n' "$PAYLOAD_FILES"
  printf '# these checksums (MANIFEST.txt, SHA256SUMS) are not listed.\n'
  printf '#\n'
  cat "$SUMS"
} >"$STAGE_ROOT/MANIFEST.txt"

cp "$SUMS" "$STAGE_ROOT/SHA256SUMS"

# Prove the payload matches the checksums before it is packaged: a truncated
# archive or a file changed mid-run fails here, not on the operator's VM.
(
  cd "$STAGE_ROOT"
  sha256sum -c --quiet SHA256SUMS
) || die "payload does not match SHA256SUMS (corrupt staging copy)"
log "payload verified: $PAYLOAD_FILES files, $PAYLOAD_BYTES bytes"

# ---------------------------------------------------------------------------
# Package (deterministic) and publish the checksum beside it
# ---------------------------------------------------------------------------
mkdir -p "$OUT_DIR"
TMP_TARBALL=$(mktemp "$OUT_DIR/.$ROOT_NAME.tar.gz.XXXXXX")
# shellcheck disable=SC2064 # expand now: $TMP_TARBALL must not change later
trap "rm -f '$TMP_TARBALL'; rm -rf '$WORK_DIR'" EXIT

tar -C "$STAGE" \
  --sort=name \
  --owner=0 --group=0 --numeric-owner \
  --mtime="@$BUILD_EPOCH" \
  --format=gnu \
  -cf - "$ROOT_NAME" | gzip -n -9 >"$TMP_TARBALL"
mv -f "$TMP_TARBALL" "$TARBALL"
# mktemp creates 0600; the operator usually scp's as another user.
chmod 0644 "$TARBALL"

TARBALL_SHA=$(sha256sum "$TARBALL" | cut -d' ' -f1)
TARBALL_SIZE=$(wc -c <"$TARBALL" | tr -d ' ')
TARBALL_HUMAN=$(du -h "$TARBALL" | cut -f1)
(
  cd "$OUT_DIR"
  sha256sum "$ROOT_NAME.tar.gz" >SHA256SUMS
)

log "done"
cat <<EOF
bundle:    $TARBALL
size:      $TARBALL_HUMAN ($TARBALL_SIZE bytes)
sha256:    $TARBALL_SHA
commit:    $SHA ($BRANCH)
payload:   $PAYLOAD_FILES files, $PAYLOAD_BYTES bytes, dirty=$([ "$ALLOW_DIRTY" -eq 1 ] && [ -n "$STATUS" ] && echo yes || echo no)
checksums: $OUT_DIR/SHA256SUMS

verify before use:
  (cd "$OUT_DIR" && sha256sum -c SHA256SUMS)
  tar -xzf "$(basename "$TARBALL")" && cd "$ROOT_NAME" && sha256sum -c SHA256SUMS
EOF
