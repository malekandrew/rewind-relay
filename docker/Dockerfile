# Rewind Relay: Chrome + Xvfb + noVNC + PulseAudio + the service, under supervisord (PLAN §1, §8).
# Google Chrome is x86-64 only.

FROM node:22-bookworm-slim AS build
# better-sqlite3 compiles its native module here; the runtime image doesn't need compilers.
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json tsconfig.json ./
RUN npm ci
COPY src ./src
COPY web ./web
RUN npm run build && npm prune --omit=dev

FROM node:22-bookworm-slim
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates curl gnupg \
      xvfb x11vnc novnc websockify \
      pulseaudio supervisor tzdata \
      fonts-liberation fonts-noto-color-emoji fonts-noto-cjk \
 && curl -fsSL https://dl.google.com/linux/linux_signing_key.pub \
      | gpg --dearmor -o /usr/share/keyrings/google-chrome.gpg \
 && echo "deb [arch=amd64 signed-by=/usr/share/keyrings/google-chrome.gpg] https://dl.google.com/linux/chrome/deb/ stable main" \
      > /etc/apt/sources.list.d/google-chrome.list \
 && apt-get update && apt-get install -y --no-install-recommends google-chrome-stable \
 && rm -rf /var/lib/apt/lists/*

# Run everything but supervisord as an unprivileged user (uid 1000 = the `node` user).
ENV RR_USER=node \
    DISPLAY=:99 \
    XDG_RUNTIME_DIR=/tmp/runtime-node \
    PULSE_SERVER=unix:/tmp/runtime-node/pulse/native \
    RR_PROFILE=test \
    RR_MANAGE_CHROME=1 \
    SCREEN=1280x800x24

WORKDIR /app
COPY --from=build /app/dist ./dist
COPY --from=build /app/node_modules ./node_modules
COPY package.json ./
COPY docker/supervisord.conf /etc/supervisor/conf.d/rewind-relay.conf
COPY docker/entrypoint.sh docker/chrome.sh /usr/local/bin/
# `docker exec rewind-relay rr ...` runs as root; drop to the service user so files in /data
# (database, Chrome profile) always belong to it.
RUN printf '#!/bin/sh\nif [ "$(id -u)" = 0 ]; then exec setpriv --reuid=node --regid=node --init-groups node /app/dist/cli.js "$@"; fi\nexec node /app/dist/cli.js "$@"\n' > /usr/local/bin/rr \
 && chmod +x /usr/local/bin/rr /usr/local/bin/entrypoint.sh /usr/local/bin/chrome.sh \
 && ln -sf /usr/share/novnc/vnc.html /usr/share/novnc/index.html

VOLUME /data
EXPOSE 8080 6080
ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
CMD ["/usr/bin/supervisord", "-n", "-c", "/etc/supervisor/supervisord.conf"]
