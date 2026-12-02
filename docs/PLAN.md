# Rewind Relay: technical plan

Draft, 2026-12-02. The README covers *why* and the product decisions. This document covers *how*
the tool is structured and built.

---

## 1. Summary

A **single Docker image** that runs on a home server, here an LXC on Proxmox, and contains:

| Component | Role |
|---|---|
| **Google Chrome (stable)**, not headless | The real browser that replays history, signed into the target account. |
| **Xvfb** | A virtual screen for Chrome. |
| **x11vnc + noVNC** | View and use that Chrome from any browser: for the one-time sign-in, and for watching or debugging. |
| **PulseAudio null sink** | A fake sound card, so media playback never stalls for lack of audio hardware. |
| **Rewind Relay service** (Node.js + TypeScript) | Imports Takeout, stores progress, drives Chrome, and serves the dashboard. |
| **SQLite** (one file on a volume) | Every job, history item and status, and the log. |
| **supervisord** | Keeps all of the above running and restarts anything that crashes. |

```
 Phone / laptop (Tailscale)
   │  https://rewind-relay:8080   (dashboard + API + live updates)
   │  https://rewind-relay:6080   (noVNC: see and use the Chrome screen)
   ▼
┌──────────────────────── Docker container ────────────────────────┐
│  Rewind Relay service ──CDP (127.0.0.1:9222)──► Google Chrome     │
│   ├─ web server (dashboard, API, live events)    on Xvfb :99      │
│   ├─ importer / planner                          profile per job  │
│   ├─ replay engine (runner, handlers, guards)                     │
│   └─ SQLite ◄────────────── /data volume ──────► Chrome profiles  │
│  x11vnc → noVNC ──────────────────────────────── watches :99      │
└───────────────────────────────────────────────────────────────────┘
```

## 2. Language and libraries

**TypeScript on Node.js 22 LTS** for everything: service, engine and dashboard. One language
across the whole project, a good fit for driving a browser, and it builds into the Docker image
without fuss.

| Concern | Choice | Why |
|---|---|---|
| Browser control | **`chrome-remote-interface`** (raw DevTools Protocol), wrapped in our own small `BrowserDriver` interface | We need only a handful of commands (navigate, run JS, screenshot, watch network). A thin client leaves fewer automation traces than Puppeteer or Playwright, which turn on extra protocol features that bot detection looks for. The wrapper means we can switch to `puppeteer-core` later if needed. |
| Database | **`better-sqlite3`** | Synchronous, fast and dependable. Ideal for "save after every item". Write-ahead logging (WAL) makes it crash-safe. |
| Web server | **Fastify** | Small, fast, typed request schemas. Live progress goes to the dashboard over **server-sent events (SSE)**. |
| Dashboard | **React + Vite** | Built as static files and served by Fastify. Designed for phones first. |
| Validation | **zod** | Validates Takeout entries and API input. |
| Tests | **Vitest** | Unit and integration tests. |
| Logging | **pino** | Structured logs, also written to the `events` table for the dashboard. |

## 3. Repository layout

```
rewind-relay/
├─ src/
│  ├─ takeout/        parse + classify Takeout JSON (watch, search) → normalized items
│  ├─ planner/        applies toggles → decides which items are pending/skipped + replay order
│  ├─ store/          SQLite schema, migrations, data access (jobs, entries, events)
│  ├─ browser/        Chrome launcher, CDP connection, BrowserDriver, in-page scripts
│  ├─ engine/         runner loop, pacing, circuit breaker, identity + health guards
│  │  └─ handlers/    watch.ts, search.ts, post.ts (one per item kind)
│  ├─ server/         Fastify app, auth, REST routes, SSE stream
│  ├─ cli.ts          `rr` command for experiments and admin (import, replay-one, run)
│  └─ main.ts         service entry point
├─ web/               React dashboard (Vite)
├─ docker/            Dockerfile, supervisord.conf, Chrome seccomp profile, entrypoint
├─ test/
│  ├─ fixtures/       SYNTHETIC Takeout samples only, never real data
│  └─ …
├─ docs/PLAN.md       this file
└─ compose.yaml
```

## 4. Data model (SQLite)

```sql
jobs (
  id, name, created_at,
  status            -- draft | ready | running | paused | completed
  settings_json     -- toggles + pacing (see below)
  profile_dir       -- /data/profiles/<job-id>, the job's own Chrome profile
  expected_identity -- fingerprint of the target account, captured at sign-in
  pause_reason      -- why the engine paused itself (sign-out, CAPTCHA, ...)
)

imports (id, job_id, kind /*watch|search*/, filename, sha256, imported_at, counts_json)

entries (
  id, job_id, import_id,
  kind              -- watch | search | post
  source            -- youtube | music
  source_time       -- original timestamp from Takeout
  video_id | query | post_id, title, channel
  dedupe_key        -- video_id, or the normalized query (lowercased, spaces collapsed)
  seq               -- replay order (computed by the planner)
  status            -- pending | in_progress | done | skipped | failed
  skip_reason       -- e.g. auto:ad, auto:removed, auto:duplicate, auto:toggle_music, user
  attempts, last_error, started_at, finished_at,
  evidence_json     -- what proved it registered (see §6.4)
)

events (id, job_id, entry_id NULL, ts, level, message)   -- log shown on the dashboard
```

**Settings (per job):** `videos: unique|all`, `searches: unique|all`, `includeMusic`,
`includePosts`, `order: merged|separate`, plus pacing: delay range, hourly and daily caps,
quiet hours, and breaks.

**Two kinds of skip.** `auto:*` skips come from the import rules and the toggles. They are
**recalculated** whenever a toggle changes, but only for items that aren't `done`. `user` skips
are **sticky**: changing toggles never overrides your own decision.

## 5. Import and planning

1. **Upload** `watch-history.json` / `search-history.json` on the dashboard (zip support later).
   The SHA-256 hash of each file makes re-importing the same file a no-op.
2. **Classify** each raw item:
   - `From Google Ads` in `details` → `auto:ad`
   - watch title is `Watched https://…` with no `subtitles` → `auto:removed`
   - `Viewed …` + `/post/` URL → kind `post`
   - `header: Ask YouTube` → `auto:ask_youtube`
   - `Used …`, `Answered …`, `Visited …` → `auto:other`
   - `header: YouTube Music` → source `music`
3. **Plan**: apply the toggles. For `unique`, keep the **newest** item of each `dedupe_key` and
   mark the older ones `auto:duplicate`. Then assign `seq`, sorting by `source_time`
   **ascending**. `merged` sorts watches and searches together; `separate` sorts by kind first.
4. The dashboard shows a **preview** before the job starts: counts per kind and per skip reason,
   date range, and an estimated duration.

## 6. Replay engine

### 6.1 Runner loop

```
on start/resume:
  any in_progress → pending          (crash recovery; replaying one item twice is harmless)
  run guards (identity, history-on, Chrome alive)

loop:
  if paused or outside allowed hours → wait
  entry = next pending ORDER BY seq
  mark in_progress (commit)
  result = handler[entry.kind](entry)   with a hard timeout
  mark done | failed | skipped (commit, with evidence or error)
  push update to dashboard (SSE)
  circuit breaker: N failures in a row → pause job with reason
  every K items → re-run guards
  sleep(pacing delay with random jitter, caps)
```

**Every state change is a single SQLite commit.** Killing the container at any moment loses at
most the item in progress, and that item is retried on resume.

### 6.2 Watch handler: the recipe proven in console tests 1–2

1. `Page.navigate` → `https://www.youtube.com/watch?v=<id>` (Music: see §10).
2. Read the player response (`ytInitialPlayerResponse.playabilityStatus`). If the video isn't
   playable, mark it `skipped` with the reason: private, removed, age-restricted, members-only
   or region-blocked.
3. Ask the player for the lowest quality, to cut decoding work.
4. **Ads:** while `#movie_player` has the class `ad-showing`, click the skip button if there is
   one, otherwise wait. (With Premium, this never happens.)
5. Live streams or videos with infinite duration: open for a short time only, then mark `done`
   with a note. To be refined after testing.
6. **Seek to `duration - 1` straight away and play.**
7. Wait for the `ended` event plus ~3 s (timeout: e.g. 60 s).
8. Collect the evidence (§6.4) → `done`, or `failed` if the evidence is missing.

### 6.3 Search and post handlers

- **Search:** `Page.navigate` → `/results?search_query=<urlencoded>`. Wait until the results show
  and the search request has succeeded. Test D proved a URL-loaded search is recorded.
- **Post:** `Page.navigate` → `/post/<id>`, wait until it loads.

### 6.4 Checking that an item registered

| Level | How | When |
|---|---|---|
| **Per item** | Watch Chrome's network traffic and require YouTube's **playback/watch-time reporting requests** (`/api/stats/playback`, `/api/stats/watchtime`) to succeed. For searches, require the search request to succeed. Save which requests were seen as `evidence_json`. | Every item |
| **Spot check** | Open `/feed/history` and confirm the last few replayed video IDs are there. | Every ~25 items, plus at the start |
| **Manual** | The dashboard links straight to My Activity for a human check. | Whenever you like |

If a spot check fails, the job **pauses**. It doesn't keep going, because the likely causes are
a sign-out, paused history or a changed YouTube page. Items since the last successful spot check
are re-queued.

### 6.5 Guards (auto-pause conditions)

- **Identity:** the signed-in account and channel must match the `expected_identity` captured
  at sign-in. This catches sign-outs and the wrong brand channel. The identity comes from the
  page's own config (`ytcfg`).
- **History paused:** the `/feed/history` page shows the "paused" banner → pause.
- **Bot challenge:** a CAPTCHA, "unusual traffic" page or Google sign-in wall → pause, plus a
  notification.
- **Chrome died or stopped responding** → restart Chrome (supervisord), reconnect, resume.
- **Circuit breaker:** e.g. 5 failures in a row → pause.

### 6.6 Pacing

Default: a random 2–6 s pause between items, plus a hard cap per hour and per day, optional
quiet hours, and a longer break every N items. Everything can be changed per job. The dashboard
shows the ETA under the current pacing.

## 7. Dashboard

- **Jobs:** list, then create one (name → upload files → toggles → preview → set up the browser).
- **Browser setup:** an embedded noVNC view of the job's Chrome. You sign in, then press
  "Confirm account". The service captures the identity and shows it back (name, handle, avatar)
  for you to confirm.
- **Run view:** start / pause / resume; the current item with a live screenshot (taken through
  the DevTools Protocol every few seconds); done / pending / failed / skipped counts; rate; ETA;
  pause reason.
- **Entries:** filter by status, kind or text; skip / unskip / retry each item; "retry all
  failed".
- **Settings:** toggles and pacing (changing a toggle re-plans only items not yet done).
- **Log:** the `events` stream.
- **Auth:** a single password (from an environment variable) with a session cookie. Only
  reachable over the LAN or Tailscale.
- **Optional notifications:** a webhook (e.g. Home Assistant or ntfy) when a job pauses itself
  or finishes.

## 8. Chrome setup

Chrome is launched by supervisord, **not** by an automation library, with:

```
google-chrome --user-data-dir=/data/profiles/<job> --remote-debugging-port=9222
  --no-first-run --no-default-browser-check --autoplay-policy=no-user-gesture-required
  --disable-background-timer-throttling --disable-renderer-backgrounding
  --disable-backgrounding-occluded-windows  --window-size=1280,800
```

- There are **no** automation flags (`--enable-automation` and similar), so `navigator.webdriver`
  stays false.
- Remote control listens on **127.0.0.1 only**, and is never exposed outside the container.
- **One job runs at a time** (v1): the service restarts Chrome with that job's profile.
- **Sandbox:** keep Chrome's sandbox on by running the container with Chrome's seccomp profile.
  As a last resort only, use `--no-sandbox`, which is acceptable as Chrome visits only YouTube.
- **Optional:** pass `/dev/dri` through for Intel hardware video decoding (VA-API).

## 9. Delivery milestones

| # | Milestone | Done when |
|---|---|---|
| **M0** | **Browser spike**: Docker image with Chrome + Xvfb + noVNC + audio; `rr replay-one <videoId>` and `rr search-one "<q>"` over the DevTools Protocol | You sign in through noVNC **without Google blocking it**. One video registers with a full bar and one search registers, both on the **test account**. **This is the go/no-go milestone.** |
| **M1** | Core: importer, planner, SQLite store, runner with resume, CLI `rr run` | A run of ~50 mixed items on the test account; kill and restart the container mid-run; history order and completeness are right. |
| **M2** | Dashboard: jobs, upload, preview, browser setup, run view, entries, settings, auth, SSE | The whole flow works from a phone, with no CLI needed. |
| **M3** | Hardening: guards, circuit breaker, spot checks, pacing, notifications, Music, posts, live streams, Shorts | A several-hour run on the test account with no babysitting. Forced failures (sign-out, history paused) pause the job correctly. |
| **M4** | Deploy to a new Proxmox LXC over Tailscale | It survives an LXC reboot and resumes on its own. Then: the real migration, after the channel move. |

## 9a. Test account

All development and testing (M0–M3) uses a **separate, spare Google account**: a personal
account with no channel, which matches the final target. The real migration into the new Gmail
happens only after M4 and the channel move.

Dashboard design (wireframes and screens): https://claude.ai/artifact/NLoUaqVdgKwWkTx7oL1sgK
(a private link; it opens only for the owner unless shared).

## 10. Still to test (in the M0 / M3 spikes)

- **YouTube Music:** does replaying on `music.youtube.com/watch?v=…` record it as a Music watch
  (matching the `YouTube Music` header)? Or does `www.youtube.com` work for both?
- **Shorts / live streams / premieres** with the seek recipe.
- How strict YouTube is at our pace over **days** (CAPTCHAs?). Start slow, measure, then adjust.
- Whether the history **spot check** can also cover searches automatically (My Activity), or
  those stay a manual check.

## 11. Privacy

- Takeout files and the SQLite database contain personal history. They live only on the `/data`
  volume, are **never committed** (the repo is public), and are never sent anywhere.
- Chrome profiles hold a live Google session. The dashboard and noVNC are password-protected
  and reachable only over the LAN or Tailscale.
- Test fixtures are synthetic.
