#!/bin/sh
set -eu

if [ -z "${VNC_PASSWORD:-}" ]; then
  echo "VNC_PASSWORD is required: noVNC shows a browser signed in to Google." >&2
  exit 1
fi

# A restarted (not recreated) container keeps /tmp: clear what the last boot left behind,
# or a hard kill would stop it from ever starting again (stale X lock, old password file).
rm -f /tmp/vncpass /tmp/.X99-lock /tmp/.X11-unix/X99 /tmp/supervisord.pid
rm -rf "$XDG_RUNTIME_DIR/pulse"

mkdir -p /data/profiles "$XDG_RUNTIME_DIR" /tmp/.X11-unix
chmod 1777 /tmp/.X11-unix
chown "$RR_USER:$RR_USER" /data /data/profiles "$XDG_RUNTIME_DIR"
chmod 700 "$XDG_RUNTIME_DIR"

# x11vnc reads the password from a file only the service user can read.
x11vnc -storepasswd "$VNC_PASSWORD" /tmp/vncpass >/dev/null
chown "$RR_USER:$RR_USER" /tmp/vncpass
chmod 600 /tmp/vncpass

exec "$@"
