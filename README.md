# Rewind Relay

> Replay YouTube watch history and search history from an old Google account into a new one.

**Status:** in development. The replay recipe works when done by hand (see
[Test results](#test-results)), the [technical plan](docs/PLAN.md) and the dashboard design are
approved. Milestone M0 (the browser spike) is built and awaiting the sign-in test: see
[docs/M0.md](docs/M0.md).

Open source under the [MIT License](LICENSE).

---

## Why this exists

YouTube lets you move a channel to another Google account. You turn the channel into a
**Brand Account**, then make a different Google account its owner. After that, the following
show up under the new owner:

- Subscriptions
- Liked videos
- Watch Later
- Playlists

The following **do not** move. They stay with the original Google account:

- **Watch history**
- **Search history**

YouTube has no official way to import history. The YouTube Data API can't write watch or
search history. Rewind Relay tries to fill that gap: it takes the history exported from the old
account and replays it on the new account, one item at a time, until the new account's history
looks like the old one's.

## How it should work

```
Google Takeout (old account)          Rewind Relay                     New account
────────────────────────────          ────────────                     ───────────
watch-history.json   ──┐
                       ├──► parse → clean → sort oldest→newest ──► replay one by one
search-history.json  ──┘                                            • open video, seek to end
                                                                    • run search query
```

1. **Export.** Use [Google Takeout](https://takeout.google.com) on the old account and choose
   *YouTube and YouTube Music → history*. **Set the history format to JSON.** Takeout uses HTML
   by default.
2. **Parse.** Read `watch-history.json` and `search-history.json`.
3. **Clean.** Drop items we shouldn't replay (see [Input data](#input-data)).
4. **Sort chronologically.** Takeout lists items newest first. We replay **oldest first** so the
   new account's history ends up in the same relative order.
5. **Authenticate as the new account.** The tool needs a signed-in session for the target
   account (see [Authentication](#authentication)).
6. **Replay watch history.** For each video: open it, seek to the last second (or near it) so
   YouTube counts it as watched or fully watched, **check that it registered**, then go to the
   next one.
7. **Replay search history.** For each query, oldest first: run the search on YouTube as the
   new account so it's logged in search history.
8. **Track progress.** Save a checkpoint after each item so a run can stop and resume later.
   With thousands of items, a run will take a long time.

## Input data

Google Takeout files (JSON format). Typical entries look like this:

**`watch-history.json`**
```json
{
  "header": "YouTube",
  "title": "Watched Some Video Title",
  "titleUrl": "https://www.youtube.com/watch?v=VIDEO_ID",
  "subtitles": [{ "name": "Channel Name", "url": "https://www.youtube.com/channel/..." }],
  "time": "2024-05-01T18:23:45.123Z",
  "products": ["YouTube"],
  "activityControls": ["YouTube watch history"]
}
```

**`search-history.json`**
```json
{
  "header": "YouTube",
  "title": "Searched for some query",
  "titleUrl": "https://www.youtube.com/results?search_query=some+query",
  "time": "2024-05-01T18:20:02.456Z",
  "products": ["YouTube"],
  "activityControls": ["YouTube search history"]
}
```

Edge cases, confirmed against a real export (how each is handled is in [Decisions](#decisions)):
- **Ads**: entries with `details: [{"name": "From Google Ads"}]`. Both files contain them.
- **Removed or private videos**: the title is just the URL (`"Watched https://www.youtube.com/watch?v=…"`) and there's no `subtitles` (channel).
- **YouTube Music**: `"header": "YouTube Music"`, with `music.youtube.com` links for watches.
- **Community posts**: `"Viewed …"` titles linking to `youtube.com/post/…`.
- **"Ask YouTube"**: `"header": "Ask YouTube"`, with no `titleUrl`.
- **Repeats**: the same video or query appears many times.
- **Order**: newest first, but not strictly sorted.
- **Shorts, live streams and premieres** may behave differently when seeking to the end. This still needs testing.

## Authentication

The service launches **real Google Chrome** (not headless, on a virtual screen) with a separate
profile for each migration. The user opens that Chrome screen **in their own browser through
noVNC** and signs into the new account **by hand, once**. The profile keeps them signed in for
later runs. The service never handles the password. It then controls that Chrome remotely
through the DevTools Protocol. It launches Chrome itself, without the flags that automation
tools add, so Google sees a normal browser. Requests come from the user's home IP, not a data
centre.

Approaches we ruled out:

| Option | Why not |
|---|---|
| Embedded browser (Electron/Tauri webview, CEF) | Google blocks sign-in from embedded browsers, and pretending to be Chrome is fragile. |
| Playwright/Selenium-launched browser | Exposes automation markers (`navigator.webdriver`, automation flags). Sign-in is likely to be blocked and bot detection likely to trigger. |
| Chrome extension | Workable, but progress would live inside the browser profile. We want it in a file on disk, kept apart from the browser (see Decisions). |
| YouTube Data API (OAuth) | **Can't write history.** Possibly useful later for checks only. |
| Undocumented internal YouTube endpoints | Brittle and riskier. Only worth it if driving the browser can't be made to work. |

## Open questions and risks

Answered items are struck through; the rest are checked during M0–M3 (see [docs/PLAN.md §10](docs/PLAN.md#10-still-to-test-in-the-m0--m3-spikes)).

- ~~**Does seeking to the end count as a watch?**~~ Answered: yes. Seeking straight to the last
  second registers a full watch (see [Test results](#test-results)).
- **Timestamps can't be backdated.** Replayed items will carry the date of the *replay*, not
  the original date. Order is kept, but dates are not. This is a hard limit as far as we know.
- **Speed vs. detection.** Thousands of automated plays may trigger bot detection, CAPTCHAs or
  account flags. We need a sensible pace (delays, batches, daily caps) and a way to stop cleanly.
- ~~**Do automated searches get recorded?**~~ Answered: yes. Loading
  `/results?search_query=...` directly is recorded, and so is typing into the box.
- **History settings on the new account.** Watch history and search history must be **turned
  on** (not paused) on the target account.
- **Effect on recommendations.** Replaying history will change the new account's
  recommendations. That's partly the goal, but worth knowing.
- **Terms of service.** Automating playback is a grey area under YouTube's terms. This is for
  personal use on one's own accounts, at a modest pace.
- **Chrome remote control and sign-in.** We expect Google to allow sign-in in real Chrome launched
  this way (separate profile, no automation flags). This still needs testing. Recent Chrome
  versions refuse remote control on the default profile, which is why each migration gets its
  own profile.
- **Background throttling.** Chrome slows down or pauses media in hidden or background tabs.
  Replay should use a single focused tab on the virtual screen and play muted. Chrome needs a
  virtual audio output (e.g. a PulseAudio null sink) so playback doesn't stall.

## Target account (owner's migration)

The owner's setup: the old Gmail's channel was moved into a **brand account**, and the new Gmail
was added as an owner. After the 7-day wait, the new Gmail becomes **primary owner**. The plan is
then to **move the channel from the brand account into the new Gmail's personal account**, which
has no channel of its own yet, so it becomes that account's own channel.

YouTube Help ("Move your YouTube channel…", answer 3056283) lists **"Watch & search history"** as
**lost** for the brand account being moved. History doesn't travel with a channel move. So:

- **Replay into the new Gmail's personal account, not the brand account.** Anything replayed
  into the brand account would be thrown away by the move.
- **Order: do the channel move first, then run Rewind Relay.** The help page doesn't say whether
  the destination account's own history is touched by a move, so we don't risk it.
- Before replaying, do a quick check: watch one video on the new Gmail after the move and confirm
  it appears in its history.
- The move also requires opting the channel out of YouTube Studio channel permissions and
  removing any other users from them first.

## Test results

**Console test #1 (2026-12-02, manual, target = brand-account channel):**
- **A: seek straight to `duration - 1`:** in history, with a **full** red progress bar.
- **B: play ~10 s, then seek to `duration - 1`:** in history, but the progress bar only showed
  the first part, as if only those ~10 s were watched. Our guess: YouTube saves the playback
  position periodically, and jumping to the very last second doesn't give it a chance to save
  the end. Next: seek to ~5–15 s before the end and let it **play out**.
- **D: search via `/results?search_query=…` URL:** ✅ recorded in search history.
- **E: search typed into the box:** ✅ recorded in search history.
  → Searches can be replayed by just loading the URL.
- **Brand accounts:** (Test 1 ran as the brand-account channel. Those entries will be lost in the
  move, which is fine.) History belongs to whichever identity is active. When the target is a
  brand account (channel), the browser must be **switched to that channel**. Checking also has
  to look at that channel's activity: My Activity asks you to choose between the Google account
  and the brand account. The service must check the active channel before replaying, and
  periodically while it runs.

**Console test #2 (2026-12-02):** On a fresh video, skipped the ad, then **immediately** ran the
`duration - 1` seek. The video ended about 3 s later, and the history page showed it with a
**full** progress bar. About 5 s per video, not counting page load and ads. Test B's partial bar
was most likely because the video had played before the seek, or the history page updated late.

**Replay recipe for videos (current):**
1. Open `watch?v=ID` as the target channel.
2. Wait until no ad is playing (`#movie_player.ad-showing` is gone): skip the ad when possible,
   otherwise let it finish.
3. **Immediately** seek to `duration - 1` and play.
4. Wait for the `ended` event, plus a few seconds, then move on.
5. Check the item registered (see Open questions: how to check automatically at scale).

**Ads are the main unknown for speed.** A skippable ad costs ~5 s, and an unskippable one 15–30 s.
If the target channel has YouTube Premium, there are no ads. **Plan: the owner will enable Premium on the target account before running Rewind Relay.** The ad handling stays in as a fallback.

## First experiments

1. ~~Get a real Takeout export (JSON) and look at the actual fields and edge cases.~~ Done; see
   [Reference](#reference-the-owners-takeout-dec-2026).
2. ✅ **Console test.** Watches and searches both register (see Test results). By hand, on the new account, in the browser's DevTools console:
   - A: seek straight to the end (`v.currentTime = v.duration - 1`)
   - B: play ~10 s, then seek to the end
   - C: watch ~30 s normally (control)
   - D: load `/results?search_query=…` directly
   - E: type a query into the search box

   Then check whether each one appears in history, whether the red progress bar is full, and
   whether D and E appear in search history.
3. Set up the LXC with Chrome + Xvfb + noVNC. Sign in by hand through noVNC, then automate one
   video from a script that controls Chrome through the DevTools Protocol. Confirm that Google
   allows the sign-in there.
4. Do the same for **one** search query.
5. Run a small batch (~20 items) and confirm order and completeness in the new account's history.
6. Only after that: build the full pipeline with checkpointing, pacing and a progress report.

## Deployment (owner's setup)

- **Host:** a MOREFINE M9 mini PC (Intel N100, 4 cores, 16 GB RAM) running Proxmox VE alongside
  ~14 LXCs and a Home Assistant VM.
- **Container:** a **new** Debian 12 LXC, separate from Atlas (LXC 114, the Claude Code box):
  2 cores (leaving room for Home Assistant), 3 GB RAM, 10 GB disk, with **nesting enabled**
  (Chrome's security sandbox and Docker need it).
- **Optional:** pass the Intel integrated graphics (`/dev/dri`) through to the LXC so Chrome
  decodes video (VP9/AV1) in hardware. Also force the lowest video quality, since we mostly seek
  to the end anyway.
- **Access:** over **Tailscale** (the owner uses it). The Chrome profile holds a signed-in Google
  session, so the dashboard and noVNC stay on the LAN/tailnet only, behind a password, and are
  never exposed to the internet.
- **Who deploys:** the owner provides Proxmox access when the package is ready, and Claude
  creates the LXC and deploys it.
- **Architecture:** Google Chrome on Linux is x86-64 only. The N100 qualifies. ARM hosts would
  need Chromium instead.

## Decisions

The technical plan (architecture, stack, data model, engine, milestones) is in [docs/PLAN.md](docs/PLAN.md).

| Topic | Decision |
|---|---|
| Form factor | **A self-hosted service with a web dashboard**, running around the clock on a home server (Proxmox LXC or VM). It controls **real Google Chrome** (not headless) on a virtual screen (Xvfb) through Chrome's built-in remote-control interface (DevTools Protocol), with a separate Chrome profile for each migration. A run takes weeks, so it shouldn't depend on a desktop staying on. Not a Chrome extension: we want progress stored in a file on disk and kept apart from the browser. Not an embedded browser: Google blocks sign-in from those. (This replaces an earlier desktop-app plan.) |
| Stack (proposed) | Node.js + TypeScript service, SQLite for storing progress, a web dashboard usable from a phone, and noVNC to view and use the Chrome screen in a browser (for the one-time sign-in and debugging). Packaged as a **Docker image** + `docker compose`. That makes it portable: anyone can run it on any Docker host. |
| Progress & resume | Each migration ("job") has a name, a target account and its own Chrome profile. Every history item is a row with a status: `pending`, `done`, `skipped` or `failed` (with the error and number of attempts). An item is marked `done` only after the app checks that YouTube registered it, and the status is saved after every item. Resume = continue from the oldest `pending` item. The user can skip or retry any item. |
| Repeat watches | **Toggle: unique / all.** "Unique" (default) replays each video once, at the position of its **most recent** watch. "All" replays every watch. |
| YouTube Music entries | **Optional toggle.** |
| Community posts ("Viewed …") | **Optional toggle.** |
| Repeated searches | **Toggle: unique / all.** "Unique" replays each query once, at its most recent position. Matching ignores case and spacing. |
| Replay order | **Option:** merge watches and searches into **one chronological timeline** (default), or run them as **separate passes**. |
| "Ask YouTube" prompts | **Ignored.** Skipped on import with that reason. |
| Auto-skipped on import | Ads ("From Google Ads"), removed or private videos (title is just the URL, no channel), and other activity ("Used Shorts creation tools", surveys). These are stored as `skipped` with a reason, not dropped. |
| Order | Sort by `time` ourselves. Don't trust the file's order: Takeout lists items newest first and isn't strictly sorted. |

## Reference: the owner's Takeout (Dec 2026)

Data for sizing the run (the file itself is never committed):
62,269 watch-history entries from Jun 2017 to Dec 2026. Of those, 55,307 are replayable watches:
46,250 YouTube and 9,057 Music. That is **36,658 unique videos**: 33,038 YouTube and 4,480 Music.
Also 2,398 ads, 3,695 removed or private videos and 856 community posts. At ~20 s per item, the
unique videos take ~8.5 days non-stop, or ~5 weeks at 1,000 a day.
Search history: 10,571 entries from May 2015 to Dec 2026. Of those, **8,330 are searches**:
7,815 YouTube, 498 Music and 17 "Ask YouTube". That is 6,366 unique queries, ignoring case and
spacing. The other 2,241 entries are ads, and the file also holds those. Searches are quick to replay: ~8 s each
works out to ~14–18 h in total. Two quirks:
- "Ask YouTube" entries have no `titleUrl`. The query appears only in the title ("Searched for …").
- Search history starts in 2015, two years before watch history (2017).

## Design

The approved dashboard design is **v3 "Studio feel"**: a dark, YouTube Studio–like layout with
its own logo. See [docs/PLAN.md §7a](docs/PLAN.md#7a-dashboard-design-approved-v3-studio-feel)
for the design tokens and screens, and [docs/design/](docs/design/) for the logo and the
reference screen files.

## License

[MIT](LICENSE) © 2026 Andrew Malek.

## Trademarks

Rewind Relay is an independent open-source project. It is not affiliated with, endorsed by, or
sponsored by Google or YouTube. YouTube is a trademark of Google LLC.
