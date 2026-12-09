# Rewind Relay: technical plan

**Approved for implementation, 2026-12-02.** The README covers *what* the tool is; [BACKGROUND.md](BACKGROUND.md) covers *why* and the product decisions.
This document covers *how* the tool is structured and built, and what the dashboard looks like.

## 0. Start here (for a new session)

- **Where things stand (2026-12-02):** plan and dashboard design (§7a, v3 "Studio feel")
  approved. **M0 passed** (`docs/M0.md`): sign-in through noVNC works. **M1 passed**
  (`docs/M1.md`): import, plan, SQLite store, resumable `rr run`; a 50-item live run with a
  container kill came back complete and in order. **M2 built** (`docs/M2.md`): the dashboard on
  `:8080` runs the whole flow (upload → rules → sign in and confirm → start / pause / resume,
  resume on boot); live-tested on the test account. Still to do by hand: tap through it on a
  real phone, and sign in to a fresh profile through the embedded viewer.
- **Watch recipe (§6.2), current:** autoplay off → real-click Skip on ads → play ~4 s → seek
  to `duration - 3`, play out → real mouse moves over the player while it plays → 1 s at the
  end → leave via a real click on the YouTube logo. `done` requires the `final=1` watchtime
  report at the end (without it the history bar is ~10%). ~13 s per video; full bars on
  every fresh video since the fix. How we got there: `docs/M1.md` → History bar investigation.
- **Pacing (§6.6):** every value is a per-job setting, changeable mid-run; presets
  cautious / balanced / **fast (default)** / unlimited; caps of 0 = no limit. Owner's rule:
  faster is better as long as YouTube doesn't push back.
- **M3 done** (`docs/M3.md`): history spot checks + paused-history guard done
  (`src/engine/spotcheck.ts`); they found that **songs** only get a full bar when played
  through (§6.2, setting `musicVideos`). Forced failures (sign-out + Chrome restart, history
  paused mid-run) pause correctly and lose nothing. Webhook notifications (System page,
  `src/server/notify.ts`), "Skip this one" and YouTube Music items replayed on
  `music.youtube.com` (§6.2) are in; Shorts and live streams work. The
  several-hour acceptance run (2026-12-03) finished with 0 failures (`docs/M3.md` §8).
- **M5 done** (`docs/M5.md`, design §12): subscriptions and YouTube Music library saves imported
  from Takeout CSVs, placed on the history timeline (`placeActions` in `src/planner/plan.ts`),
  replayed by `src/engine/handlers/subscribe.ts` / `library.ts` (saves ride inside the song's
  YouTube Music replay when they can). New-migration flow is Export → Import → Rules → Account;
  rules whose file is missing are dimmed (`RULE_REQUIRES`). **M4** (the real run) is under way.
  What M2 added, to build on:
  - `src/main.ts` + `src/server/service.ts`: the service owns the one runner (start / pause /
    resume on boot), sharing the run lock (`src/engine/lock.ts`) with `rr run`. Runner progress
    reaches the UI through `RunOptions.onUpdate` → SSE `/api/stream`.
  - `src/server/app.ts`: REST API, screenshot, noVNC behind the dashboard login.
  - `src/browser/chrome.ts`: Chrome profile per job (service writes `/data/chrome-profile`, closes
    Chrome, supervisord restarts it) and `checkAccount` (email, brand, avatar, history on/off).
  - `web/`: the dashboard (React + Vite).
- **Where it runs during development:** any machine can build and unit-test (`npm test`,
  44 tests). Live tests need the Docker container with Chrome signed in to the **test
  account** (`docker compose up -d --build`; dashboard on :8080; `docker exec rewind-relay rr …`).
  Environment-specific details (host, password location, test job, browser extensions) are in
  the git-ignored `docs/private/NOTES.md`.
- **Rules that always apply:** the repo is public (MIT). Never commit Takeout files, the SQLite
  database, Chrome profiles, credentials or personal history (§11, `.gitignore`). Test fixtures
  are synthetic.
- **Dashboard changes:** follow §7a and `docs/design/v3/`. README screenshots in
  `docs/screenshots/` use synthetic data only.

---

## 1. Summary

A **single Docker image** that runs on a home server and contains:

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
 Phone / laptop (LAN or VPN)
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
├─ docs/design/      logo.svg + v3/ reference screens (§7a)
├─ LICENSE           MIT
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

### 6.2 Watch handler: the recipe proven in the M0 test

1. `Page.navigate` → `https://www.youtube.com/watch?v=<id>` (YouTube Music items: see below).
2. Read the player response (`ytInitialPlayerResponse.playabilityStatus`). If the video isn't
   playable, mark it `skipped` with the reason: private, removed, age-restricted, members-only
   or region-blocked.
3. **Switch autoplay off** (`button.ytp-autonav-toggle`; it sticks for the account). Never run
   with it on: it starts, and logs, the next video. (Lowest quality is not requested for now:
   changing quality reloads the stream and cancels the seek's `play()`. Revisit in M3.)
4. **Ads:** while `#movie_player` has the class `ad-showing`, click the skip button if there is
   one, otherwise wait. (With Premium, this never happens.)
5. Live streams or videos with infinite duration: open for a short time only, then mark `done`
   with a note. To be refined after testing.
6. **Play the first ~4 s for real**, then **seek to `duration - 3` and let it play out.**
7. **Act like a viewer the whole time:** small real mouse moves over the player every 1–3 s
   (DevTools Input domain). YouTube reports the time since the last user activity (`lact`)
   with every ping.
8. Wait for the real end (ads share the `<video>`, so a stale `ended` must be ignored; a
   post-roll ad after the end counts as ended), leave the player at the end ~5 s, then
   **leave through YouTube's own navigation** (a real click on the logo → home). That makes
   the player send its last report (`final=1`).
   Without both 7 and 8 the video is in history but with a **~10% bar** (investigation
   2026-12-02, `docs/M1.md`). Activity alone or logo-exit alone was not enough.
9. Collect the evidence (§6.4) → `done`, or `failed` if the evidence is missing.

**Songs** keep no resume point. The recipe above records the watch, final report included, but
YouTube shows a **~10% bar**, and replaying the same way doesn't change it; played all the way
through they show 100% (test account, 2026-12-02). Most are in YouTube's **Music** category
(read from the player response), but not all: an official song upload filed under "Film &
Animation" behaved the same, and nothing else on the page tells them apart. The per-job setting
`musicVideos` (Rules → Songs on YouTube → **Play songs in full**; confirmed by a manual test too) picks **quick** (default: the recipe above, short bar for songs) or **full**:
Music-category videos play through right away, and any video whose bar comes out short in a spot
check (§6.4) is retried in full.

**YouTube Music items** (Takeout header "YouTube Music") replay on `music.youtube.com` (setting
`musicSite`, default `music`), so My Activity records them as **YouTube Music**, like the
original; played on `www` they are recorded as "YouTube" (M3, `docs/M3.md` §6). The recipe
there: switch YouTube Music's **Autoplay** (`#automix`) off (it sticks for the account; with it
on, the radio's next song plays and is recorded), **listen ~30 s** (`musicIntroSec`; YouTube
Music's own History page only lists songs listened to for a while), seek to the last ~6 s
(`musicLeadSec`; seeking to the last 3 s stalls on some songs), play out, then **stop the player**
(`stopVideo()`), which sends `final=1` at once; its logo doesn't (the player keeps running across
its pages). About 40 s per song. Videos YouTube Music won't play (non-music: "Video
unavailable") replay on `www` instead. YouTube Music plays don't appear on `/feed/history`, so
spot checks leave them out. A seek that stalls (no progress for 2.5 s) is retried a little
earlier, on both sites.

**Shorts** (since 2026-12-09): YouTube redirects `/watch?v=<a Short>` to `/shorts/<id>` (every
URL variant tried), which plays in `#shorts-player` while `#movie_player` stays empty. The page
helpers use whichever player the page has. A Short **loops** (no `ended`; the player keeps
`loop` on), so after the seek a small in-page timer pauses it at its last moment; then the
logo exit sends `final=1` at the end as usual. In history, Shorts sit in a Shorts shelf
(`shortsLockupViewModel`, no progress bar). On other accounts `/feed/history` has filter chips
(All / Videos / Shorts / …): "All" leaves Shorts out, and the Shorts filter shows only a few per
day (6 of 19 played), though My Activity lists them all. So **spot checks leave Shorts out**
(evidence `short: true`), like YouTube Music plays; the per-item evidence still covers them.

**Where a video ends** (2026-12-09): some videos' `<video>` runs on past the real end (1299.4 s
for a 1220 s video; the reports' `len` is the longer one too). Seeking into that tail ends the
player at once, and playing up to the real end leaves it buffering for good. The real end is the
player's `getProgressState().seekableEnd`: the seek aims there, being at it with no progress for
1 s counts as ended, and the final report counts when `cmt` reaches it (history shows 100%).
**A seek that stalls for good:** re-seek 5 s earlier, twice; if it's still stuck, or the player
resets itself (length gone, back at 0), reload the page once and seek 15 s before the end (a
seek to −3 s stalled every time on one video, −12 s played out). Still stuck → failed.

### 6.3 Search and post handlers

- **Search:** `Page.navigate` → `/results?search_query=<urlencoded>`. Wait until the results show
  and the search request has succeeded. Test D proved a URL-loaded search is recorded.
- **Post:** `Page.navigate` → `/post/<id>`, wait until it loads.

### 6.4 Checking that an item registered

| Level | How | When |
|---|---|---|
| **Per item** | Watch Chrome's network traffic and require YouTube's **playback/watch-time reporting requests** (`/api/stats/playback`, `/api/stats/watchtime`) to succeed, including the **final** watchtime report (`final=1`) with the player at the end, which is what gives a full history bar. For searches, require the search request to succeed. Save which requests were seen as `evidence_json`. | Every item |
| **Spot check** ✅ M3 | Open `/feed/history` and confirm the most recent unchecked videos are there **with a full bar** (`lockupViewModel.contentId` + `thumbnailOverlayProgressBarViewModel.startPercent`). Settings: `spotCheckEvery` (25, 0 = off), `spotCheckSize` (10), `fullBarPct` (90). | Every 25 items, plus at the start of each run |
| **Manual** | The dashboard links straight to My Activity for a human check. | Whenever you like |

If **most** of the sample is missing (≥ half and ≥ 3), or history shows as paused, the job
**pauses**: the likely causes are a sign-out, paused history or a changed YouTube page. Every
video since the last good check (`jobs.history_checked_at`) is re-queued. A **few** missing or
short-bar videos are re-queued once; still missing after that → `failed` ("not in YouTube
history"), still short → a warning only. Music-category videos in quick mode are expected to show
a short bar (§6.2) and aren't retried; in full mode a short-bar retry plays the video through.
YouTube updates a bar a little late (10% two seconds after a replay, 100% later), so a check only
looks at videos finished at least a minute earlier, and one last check runs before a job
completes. Code: `src/engine/spotcheck.ts`.

### 6.5 Guards (auto-pause conditions)

- **Identity:** the signed-in account and channel must match the `expected_identity` captured
  at sign-in. This catches sign-outs and the wrong brand channel. The identity comes from the
  page's own config (`ytcfg`).
- **History paused:** ✅ M3: checked with every spot check (start of a run, then every 25
  items) → pause, and the videos since the last good check go back in the queue.
- **Bot challenge:** a CAPTCHA, "unusual traffic" page or Google sign-in wall → pause, plus a
  notification.
- **Chrome died or stopped responding** → restart Chrome (supervisord), reconnect, resume.
- **Circuit breaker:** e.g. 5 failures in a row → pause.

### 6.6 Pacing

Every value is a per-job setting the user can change at any time, also mid-run (`rr settings
<job> key=value`; the dashboard's Rules & pacing screen in M2). Presets set all pacing values
at once (`preset=…`), and single values can be changed after:

| Preset | Pause between items | Max per hour | Max per day | Break | Full history (~43k items) |
|---|---|---|---|---|---|
| cautious | 2–6 s | 200 | 2,500 | 3–8 min every 100 | ~17 days |
| balanced | 1–3 s | 250 | 4,000 | 3–8 min every 100 | ~10 days |
| **fast** (default) | 0–1 s | 300 | 6,000 | 3–8 min every 200 | ~7 days |
| unlimited | none | no cap | no cap | none | ~5.5 days |

A cap or `breakEvery` of 0 means no limit. Optional quiet hours. The owner's rule: faster is
better as long as YouTube doesn't push back; a bot check or CAPTCHA pauses the job (§6.5).
At ~13 s per video the tool tops out around 260 items/hour. The dashboard shows the ETA under
the current pacing.

## 7. Dashboard

What it does is below; how it looks is §7a.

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
  reachable over the LAN or a VPN.
- **Optional notifications:** a webhook (e.g. Home Assistant or ntfy) when a job pauses itself
  or finishes. ✅ M3 (System → Notifications, or `RR_NOTIFY_URL`).

## 7a. Dashboard design (approved: v3 "Studio feel")

The dashboard should feel like **YouTube Studio**: same design language, so it's familiar, but
with its own name and logo, and nothing suggesting it's a Google product. The README carries a
"not affiliated" trademark note; keep it.

**References**
- Same screens in the repo: `docs/design/v3/S-*.dc.html`. They are HTML with inline styles plus a
  tiny template layer (`{{holes}}`, `<sc-for>`, `<sc-if>`, a `renderVals()` class) used by the
  design tool, so they don't open standalone. Read them for layout, spacing, copy and colours,
  then rebuild as React components. Don't copy the template syntax.
- Logo: `docs/design/logo.svg`.

**Logo.** A red (#FF0000) rounded rectangle, 34×24 with radius 7 (about YouTube's proportions),
holding a white **circular rewind arrow** (Material "replay" glyph), followed by "Rewind Relay"
in Roboto 20px, weight 500, letter-spacing -0.5px. It deliberately does **not** use a triangle or
play symbol: the circular arrow is what keeps it from imitating YouTube's mark. Also the favicon.

**Type.** Roboto 400/500/700 for all UI (YouTube's own UI font, open source on Google Fonts).
Google Sans Code 400/500 for numbers, counts, IDs and timestamps (`.num`). Google Sans and
YouTube Sans are proprietary: don't use them. Self-host both fonts in the build (no runtime
Google Fonts call), since the dashboard may run without internet access to fonts.

**Colour tokens (dark only for v1).**

| Token | Value | Use |
|---|---|---|
| `bg` | `#1F1F1F` | page background |
| `bg-deep` | `#0E0E0E` | behind dialogs, preview panels |
| `surface` | `#282828` | header, sidebar, cards, dialogs |
| `border` | `#3E3E3E` | 1px card borders, row dividers |
| `text` / `text-2` | `#FFFFFF` / `#AAAAAA` | primary / secondary text |
| `red` | `#FF0000` | logo, progress bars, "done" progress |
| `red-nav` | `#FF4E45` | selected sidebar item, + icon on NEW MIGRATION, "replaying" dot |
| `live` | `#CC0000` | RUNNING badge |
| `blue` | `#3EA6FF` | primary pill buttons (text `#0F0F0F`), links, radios/checkboxes |
| `grey-pill` | `#3E3E3E` (hover `#4D4D4D`) | secondary pill buttons, chips |
| `ok` | `#2BA640` | health checks, done status dot |
| `warn` | `#FDD663` (text) / `#F9AB00` (PAUSED badge) | failed counts, warnings |

**Components.**
- *Header (64px, `surface`):* logo → "Search this migration" field (4px radius, bordered) →
  outlined **NEW MIGRATION** button with red + icon (like Studio's CREATE) → help icon.
- *Sidebar (255px, `surface`):* 112px round avatar block at the top; 48px nav rows with a 24px
  icon; selected row = `red-nav` text + 4px left border + `bg` fill. On the home screen it shows
  "Your server" with Migrations / Activity log / System; inside a migration it shows the
  migration's letter avatar with Dashboard / Entries / Rules & pacing / Live browser / Account
  and "All migrations" at the bottom.
- *Cards:* `surface`, 1px `border`, radius 8, padding 24; key/value rows separated by `border`.
- *Buttons:* pills, height 36, radius 18, weight 500. Blue = primary, grey = secondary, text-only
  blue = Back. Studio-style uppercase text links ("GO TO ENTRIES").
- *Badges:* square-ish (radius 2), 12px caps: RUNNING (`live`, with play icon), PAUSED (amber),
  DRAFT (grey).
- *Dialog (new migration):* centred 960px modal on `bg-deep`, radius 12, title + "Saved as draft"
  chip + close; a 3-step stepper (Import → Rules → Account) with circles on a line, done = blue
  check; body = main column + grey side panel; footer with note, Back and blue Next.
- *Thumbnails:* 16:9, radius 4, duration chip bottom-right, red progress bar along the bottom.
- *Table (Entries):* Studio Content style: tabs (All / Videos / Searches / Music) with a white
  underline, a filter row of chips with counts (selected chip = white with dark text), rows with
  thumbnail (or a search-icon tile), status dot + label, original date, evidence, row actions
  (retry, skip), and a "Rows per page" footer.
- *Icons:* Material icons, filled, 24px.

**Screens → app routes.**

| Screen (file) | Route | Notes |
|---|---|---|
| Migrations home (`S-Main`) | `/` | Current migration card, drafts, server health, tips. |
| New migration · Import (`S-Import`) | `/new` (step 1) | Name field with counter, file list, drop zone, "What we found" counts. |
| · Rules (`S-Rules`) | `/new` (step 2), also `/m/:id/rules` | Radios/checkboxes for the toggles; live plan preview (counts, ETA, "not replayed" breakdown) recalculated on change. |
| · Account (`S-Account`) | `/new` (step 3), also `/m/:id/browser` | Embedded noVNC live browser, "Before you start" checklist (signed in, right identity, watch/search history on, Premium), schedule, **Start migration**. |
| Migration dashboard (`S-Run`) | `/m/:id` | Now replaying (live screenshot + item + step + next), Migration analytics (big count, progress, done/skipped/failed/remaining, reached date, ETA, items-per-hour chart), Health, Recent activity; Pause/Resume. |
| Entries (`S-Entries`) | `/m/:id/entries` | Table described above; server-side filtering and paging. |
| Phone · run / auto-paused (`S-PhoneRun`, `S-PhonePaused`) | same routes, < 600px | Compact top bar with logo + status badge, bottom nav (Dashboard / Entries / Browser / Rules). The paused screen explains why, numbered steps to fix it, Open live browser, disabled Resume until the guard clears. |

All numbers in the designs are examples taken from a sample Takeout and a pretend test run.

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
| **M0** ✅ go | **Browser spike**: Docker image with Chrome + Xvfb + noVNC + audio; `rr replay-one <videoId>` and `rr search-one "<q>"` over the DevTools Protocol | You sign in through noVNC **without Google blocking it**. One video registers with a full bar and one search registers, both on the **test account**. **This is the go/no-go milestone.** |
| **M1** ✅ | Core: importer, planner, SQLite store, runner with resume, CLI `rr run` | A run of ~50 mixed items on the test account; kill and restart the container mid-run; history order and completeness are right. |
| **M2** ✅ | Dashboard: jobs, upload, preview, browser setup, run view, entries, settings, auth, SSE | The whole flow works from a phone, with no CLI needed. README has real screenshots. |
| **M3** ✅ | Hardening: guards, circuit breaker, spot checks, pacing, notifications, Music, posts, live streams, Shorts | A several-hour run on the test account with no babysitting. Forced failures (sign-out, history paused) pause the job correctly. |
| **M4** | Deploy to a home server | It survives a host reboot and resumes on its own. Then: the real migration, after any channel move. |
| **M5** ✅ | Subscriptions + YouTube Music library on the same timeline; Takeout guide step and file-aware rules (§12) | Imported, placed and replayed in order on the test account; a forced rate limit pauses correctly; rules without their file are dimmed with a note. |

## 9a. Test account

All development and testing (M0–M3) uses a **separate, spare Google account**: a personal
account with no channel, which matches the final target. The real migration happens only after M4
(and after any channel move).

Dashboard design: approved v3 "Studio feel", specified in §7a.

## 10. Still to test (in the M0 / M3 spikes)

- ~~**YouTube Music:** does replaying on `music.youtube.com` record it as a Music watch?~~ Yes;
  `www` records it as YouTube (M3, §6.2).
- ~~**Shorts / live streams** with the seek recipe.~~ Work (M3 §7). Premieres not tested.
- How strict YouTube is at our pace over **days** (CAPTCHAs?). Start slow, measure, then adjust.
- Whether the history **spot check** can also cover searches automatically (My Activity), or
  those stay a manual check.

## 11. Privacy

- Takeout files and the SQLite database contain personal history. They live only on the `/data`
  volume, are **never committed** (the repo is public), and are never sent anywhere.
- Chrome profiles hold a live Google session. The dashboard and noVNC are password-protected
  and reachable only over the LAN or a VPN.
- Test fixtures are synthetic.

---

## 12. Phase 2: subscriptions and YouTube Music library on the same timeline (M5)

**Goal:** besides the watch and search history, the target account subscribes to the old
account's channels and saves its YouTube Music library songs, **interleaved with the history in
a plausible order** (e.g. "watched a few videos from X, then subscribed"). Recommendations learn
from sequence, so these actions go into the same `seq` timeline as watches and searches, not
into a batch at the end.

**Scope rule:** only what Google Takeout exports is replayed. Anything Takeout doesn't contain is
left out (see 12.5), with no extra sources (no YouTube Data API, no reading the old account).

### 12.1 Takeout files (YouTube and YouTube Music)

| Takeout item | File | Use | Dates? |
|---|---|---|---|
| history | `history/watch-history.json`, `search-history.json` | already imported (M1) | yes |
| subscriptions | `subscriptions/subscriptions.csv`: Channel Id, Channel Url, Channel Title | **subscribe** | no |
| music library | `music (library and uploads)/music library songs.csv`: Video ID, Song Title, Album Title, Artist Name 1…25 | **YouTube Music "Save to library"** | no |

**Not needed:** `channel/channel.csv` and the other `channel_*.csv` files (the old account's own
channel settings and branding), comments, live chats, posts, videos, recordings (publishing
content, not watching it), and music **uploads** (your own audio files; only the library list is
read).

**What the YouTube Music library is:** songs (and albums/artists) you pressed "Save to library"
on in YouTube Music. Not file uploads.

### 12.2 New entry kinds

| kind | key | Action on the target account | Done when (evidence) |
|---|---|---|---|
| `subscribe` | channel ID | channel page → Subscribe (bell left as default) | button shows Subscribed after reload |
| `library_add` | video ID | YouTube Music → "Save to library" for the song | shown as saved after reload |

Both are idempotent: already subscribed / saved → `done` with `evidence.already = true`. Nothing
is ever removed.

Data model: `entries.kind` gets the two values; `entries.target` holds the channel ID for
`subscribe`; `entries.time_basis = exact | inferred` (all inferred for now, shown in the
dashboard); `entries.host_id` (see piggyback); `imports.kind` gains
`subscriptions | music_library`.

### 12.3 Placing undated actions on the timeline

Neither file has dates, so each action gets an **inferred** `source_time`, then the existing
planner sorts everything by it (§5 step 3).

**As built (M5):** placement is relative to the watches that are actually **replayed** (after the
toggles and unique mode), not the raw history: in unique mode a video replays once, at its
newest watch, so on the new account that replay *is* the first watch. Placement is recomputed on
every re-plan for actions not yet done (`src/planner/plan.ts` `placeActions`). Watches store the
channel ID from the history (`entries.channel_id`); imports from before M5 match by channel name.

- **Subscribe:** right after the replayed watch of that channel's Nth video
  (`subscribeAfterWatches`, default 1 = the first). Channel IDs come from the history's
  `subtitles[0].url` (most watches carry one). Channels never watched go at the very start
  (subscribed before the history begins).
- **Library add:** right after the first listen to that song (library songs almost always appear
  in the history); never played → at the start. Trim the Video ID column: real exports can carry
  a stray leading space.

**Piggyback.** Opening a video again on the target account replaces its history bar (M3 §2).
A `library_add` placed right after the song's own replay runs **inside that watch item** on the
YouTube Music page that's already open, after the final report and before leaving
(`entries.host_id` → the watch; own status and evidence). If the song's replay was on `www`
(`musicSite = www`) or is not in the plan, it is a standalone item that saves the song **without
playing it** (e.g. from its menu on the album or search page; decide in the spike).

### 12.4 Rules, pacing, dashboard

- **What to replay:** checkboxes for Subscriptions and YouTube Music library; counts in the preview.
- **Placement:** `subscribeAfterWatches` (number), "Put subscriptions and library saves at the start
  instead" (checkbox).
- **Pacing (every value adjustable; default = as fast as YouTube tolerates):** `actionDelaySec`,
  `subscribesPerHour`, `librarySavesPerHour` (0 = no limit). A refusal (limit message, toast, or
  the button reverting) **pauses with a reason** like any other guard; the cap can be lowered
  mid-run.
- **Upload:** the dashboard accepts the two CSVs (and later a Takeout `.zip`); see 12.5.
- **Estimate:** subscribe ~5 s, library save ~2 s piggybacked / ~5 s standalone.
- Entries list, Now replaying, Skip this one, notifications: the new kinds work like the others.

### 12.5 New-migration flow: Takeout guide, then rules that follow the files

**Stepper becomes Export → Import → Rules → Account** (§7a; same look as the other steps).

**Step 1, Export (guide).** Explains how to get the files *before* asking for them, so the user
can decide what to export:

1. Open Google Takeout signed in to the **old** account → "Deselect all" → tick **YouTube and
   YouTube Music** only.
2. "All YouTube data included": a table of each Takeout option, what it contains, and what Rewind
   Relay does with it, so the user can relate and choose:

   | Takeout option | Contains | In Rewind Relay | Pick it? |
   |---|---|---|---|
   | history | every video watched (YouTube and YouTube Music) and every search, with dates | watch + search replay (the core) | **yes** |
   | subscriptions | the channels you're subscribed to (no dates) | subscribe, placed after your first watch of each channel | recommended |
   | music (library and uploads) | songs saved to your YouTube Music library (+ your uploaded audio files) | "Save to library", placed after each song's first play; uploads ignored | if you use YouTube Music |
   | channel, comments, live chats, posts, videos, recordings, playlists, … | your own channel and content you published | not used | no (makes the export bigger) |

   Plus "Not included" in one line each (likes, playlists, dates; from 12.6), so nobody exports
   expecting them.
3. "Multiple formats": history as **JSON** (the default is HTML, which isn't supported); the
   CSVs stay CSV.
4. Create export → wait for Google's email → download, unzip. Which files to look for, with
   their paths inside the zip.

"I already have my files" skips straight to Import. The guide lives in this step only (the Import
step's "How do I get these?" link repeated it word for word and was removed, 2026-12-09).

**Step 2, Import.** Drop zone accepts any of the known files (later the whole zip). Each
uploaded file is **recognised by its content** (JSON history items, CSV headers), not only by its
name, and listed with what it contributes (e.g. "N channels", "N library songs"). A checklist shows
every supported file as **uploaded** or **not uploaded (optional)**. Only watch history *or*
search history is required to continue. Files can be added later from the migration's Rules
page (re-plans items not yet done, like any rule change).

**Period to replay** (2026-12-09): once files are in, a two-handle slider spans every month from
the oldest item to this month, with the history drawn above it (items per month) and shortcuts
(Everything, Last 5 / 2 years, Last year, Last 6 / 3 months, Last month). It moves a month at a
time and saves the job settings `rangeFrom` / `rangeUntil` (ISO dates, until not included); the
planner skips dated items (watches, searches, posts) outside it as `auto:out_of_range`, so
widening it again brings them back. Subscriptions and library saves aren't dated and stay. It
replaces the upload-time "From / Until" fields (the CLI's `import --since/--until` remain).

**Step 3, Rules adapt to the files.** Each rule declares which import it needs
(`requires: ['watch' | 'search' | 'subscriptions' | 'music_library']`). The form reads the
migration's imports:

- Rule's file present → normal.
- Rule's file **not uploaded** → the control is **dimmed and disabled**, its value treated as off,
  with a short line under it: *"Needs `subscriptions.csv` (Takeout → subscriptions). Not uploaded:
  [Add file]"*. The link opens the Import step / file picker; once uploaded, the rule lights up
  with its default.
- The plan preview lists only kinds that have data; "not replayed" can show "subscriptions: no
  file".
- Dependent options follow their parent: e.g. `subscribeAfterWatches` needs both subscriptions and
  watch history (without watch history it says "placed at the start: no watch history to place
  them by"); YouTube Music options (music site, songs in full) need watch history with YouTube
  Music items; search options need search history.

Server side, the same `requires` map is enforced: the planner ignores a rule whose import is
missing, so the API can't enable an action with no data.

### 12.6 Not included: not in Takeout (as of 2026-12)

Checked against a real export; revisit if Google adds them.

| Wanted | Why it's left out |
|---|---|
| **Likes** (videos and songs) | Takeout has no liked-videos list, and the history has no "Liked" events. |
| **Dates of subscriptions and library saves** | Not in the CSVs; placement is inferred (12.3). |
| **Playlists, Watch later** | Not in the export this plan is based on. If a user's export has a `playlists/` folder, supporting it is a later milestone. |
| **Saved albums, followed artists (YouTube Music)** | Only the songs file is exported; followed artists usually show up as channel subscriptions anyway. |
| Dislikes, "Not interested", notification bell choices | Not exported. |

### 12.7 Milestone M5

1. **Spike** (test account): subscribe click + evidence; YouTube Music "Save to library" on the open
   watch page and without playing the song; what YouTube says when subscribing too fast.
2. Importers for both CSVs (synthetic fixtures), new kinds, migration.
3. Placement (12.3) with `time_basis` and `host_id` piggyback in the planner.
4. Handlers `subscribe` and `library_add` (+ piggyback in the watch handler), guards.
5. Rules, pacing caps, preview, estimate, entries list.
6. New-migration flow (12.5): Export guide step, content-recognised uploads with the file
   checklist, rules dimmed with "not uploaded" notes, server-side `requires`. Follow §7a; mock the
   Export step first (synthetic data), then build.
7. Live test on the test account (including a migration with only watch history: the new rules
   show as dimmed): a slice of history with its channels' subscriptions and library
   songs; check order and that every action stuck; a forced rate-limit pause.

Best result: finish M5 before the real migration and run everything as one job. On an account
that already has the history, the actions can still run on their own (placed at the start).
