#!/bin/sh
# Publishes the built SPA from the image into the shared volume Caddy serves.
# Idempotent: runs on every container start and on restart.
#
# The process must stay alive after publishing because Caddy declares a
# depends_on: service_healthy on this service; exiting would leave `web`
# unhealthy forever. It idles instead of restarting in a loop.
set -eu

SRC=${WEB_SRC:-/srv/www-src}
DEST=${WEB_ROOT:-/srv/www}

if [ ! -f "$SRC/index.html" ]; then
  echo "publish-web: $SRC/index.html is missing; the image build is broken" >&2
  exit 1
fi

mkdir -p "$DEST"
# Drop the readiness marker first so Caddy's healthcheck fails for the (very
# short) window where hashed asset filenames from the old build no longer match.
rm -f "$DEST/.published"
# Remove the hashed asset directory wholesale; old filenames must not linger.
rm -rf "$DEST/assets"
cp -a "$SRC"/. "$DEST"/
: >"$DEST/.published"

echo "publish-web: published $(find "$DEST" -type f | wc -l) files into $DEST"

# Idle forever. `docker compose stop` sends SIGTERM to this shell, which ends
# the wait and the container promptly.
while :; do
  sleep 3600 &
  wait $!
done
