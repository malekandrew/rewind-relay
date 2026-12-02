#!/bin/sh
# Launch real Chrome, not through an automation library, with no automation flags (PLAN §8).
# DevTools listens on 127.0.0.1 only and is never published outside the container.
set -eu
PROFILE_DIR="/data/profiles/${RR_PROFILE:-test}"
mkdir -p "$PROFILE_DIR"
# A crash or kill leaves a stale lock that stops Chrome from starting again.
rm -f "$PROFILE_DIR/SingletonLock" "$PROFILE_DIR/SingletonSocket" "$PROFILE_DIR/SingletonCookie"

set -- \
  --user-data-dir="$PROFILE_DIR" \
  --remote-debugging-port=9222 \
  --remote-debugging-address=127.0.0.1 \
  --no-first-run --no-default-browser-check \
  --password-store=basic \
  --autoplay-policy=no-user-gesture-required \
  --disable-background-timer-throttling \
  --disable-renderer-backgrounding \
  --disable-backgrounding-occluded-windows \
  --window-position=0,0 --window-size=1280,800 \
  --start-maximized

# Last resort only (PLAN §8): when the container can't give Chrome its sandbox.
if [ "${CHROME_NO_SANDBOX:-0}" = "1" ]; then set -- "$@" --no-sandbox; fi

exec google-chrome "$@" "${CHROME_START_URL:-https://www.youtube.com/}"
