# Rewind Relay

> Replay YouTube watch history and search history from an old Google account into a new one.

**Status:** in development. The [technical plan](docs/PLAN.md) and the dashboard design are
approved. M0, the browser spike ([docs/M0.md](docs/M0.md)), and M1, the core engine with the
`rr` command line ([docs/M1.md](docs/M1.md)), are done. Next: the web dashboard (M2).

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
- **Music searches** link to `www.youtube.com/results` like any search; only `"header": "YouTube Music"` marks them.
- **Ads appear in both files**: the search file also holds `From Google Ads` entries that link to videos.
- **Some queries** differ between `title` and the `titleUrl` query only in case or spacing.
- **Shorts** are recorded as ordinary `watch?v=` links (no `/shorts/` URLs).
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

## Moving a channel first

If you are also moving your YouTube channel to another account (via a Brand Account), note
that YouTube Help ("Move your YouTube channel…", answer 3056283) lists **"Watch & search
history"** as **lost** for the Brand Account being moved. History doesn't travel with a channel
move. So:

- **Replay into the final destination account, not the Brand Account.** Anything replayed
  into the Brand Account would be thrown away by the move.
- **Order: do the channel move first, then run Rewind Relay.** The help page doesn't say whether
  the destination account's own history is touched by a move, so don't risk it.
- Before replaying, do a quick check: watch one video on the destination account after the move
  and confirm it appears in its history.
- The move also requires opting the channel out of YouTube Studio channel permissions and
  removing any other users from them first.

## Test results

**Console test #1 (2026-12-02, manual):**
- **A: seek straight to `duration - 1`:** in history, with a **full** red progress bar.
- **B: play ~10 s, then seek to `duration - 1`:** in history, but the progress bar only showed
  the first part, as if only those ~10 s were watched. Our guess: YouTube saves the playback
  position periodically, and jumping to the very last second doesn't give it a chance to save
  the end. Next: seek to ~5–15 s before the end and let it **play out**.
- **D: search via `/results?search_query=…` URL:** ✅ recorded in search history.
- **E: search typed into the box:** ✅ recorded in search history.
  → Searches can be replayed by just loading the URL.
- **Brand accounts:** History belongs to whichever identity is active. When the target is a
  brand account (channel), the browser must be **switched to that channel**. Checking also has
  to look at that channel's activity: My Activity asks you to choose between the Google account
  and the brand account. The service must check the active channel before replaying, and
  periodically while it runs.

**Console test #2 (2026-12-02):** On a fresh video, skipped the ad, then **immediately** ran the
`duration - 1` seek. The video ended about 3 s later, and the history page showed it with a
**full** progress bar. About 5 s per video, not counting page load and ads. Test B's partial bar
was most likely because the video had played before the seek, or the history page updated late.

**Automated test (M0, 2026-12-02, test account, Chrome driven over the DevTools Protocol):**
sign-in through noVNC was allowed, and searches register. Videos always register in history,
but the red bar depends on how they're played:
- ~1 s from the start, then seek to `duration - 1`: bar at **~10%**.
- **~4 s from the start, then seek to `duration - 3` and let it finish: bar at 100%** (first
  confirmed by hand in the same browser, then automated). This also explains test B.

**Replay recipe for videos (current):**
1. Open `watch?v=ID` as the target channel, with **autoplay switched off**.
2. Wait until no ad is playing (`#movie_player.ad-showing` is gone): skip the ad when possible,
   otherwise let it finish.
3. Let it **play ~4 s** from the start.
4. Seek to `duration - 3` and let it **play out** to the end.
5. Throughout, **move the mouse** over the player now and then, like a viewer.
6. Leave it at the end ~1 s, then **click the YouTube logo** to leave (in-app navigation,
   so the player sends its final report), and go on as soon as that report is sent.
   ~13 s per video without ads (4 of 4 full bars, back to back).
7. Check the item registered: YouTube accepted the playback, watch-time and **final** reports.

**History bar investigation (2026-12-02).** With the earlier recipe (no mouse activity, leaving
via `about:blank`), 46 of 48 replayed videos showed only a ~10% bar. A recorded manual watch
differed in two ways: recent user activity (`lact` in every ping) and a `final=1` report sent
when leaving through YouTube's navigation. Each change alone still gave 10%; both together
gave **100% on 6 of 6** fresh videos, also with an ad blocker installed.

**Ads are the main unknown for speed.** A skippable ad costs ~5 s, and an unskippable one 15–30 s.
If the target channel has YouTube Premium, there are no ads. **Recommended: enable Premium on the target account before running Rewind Relay.** The ad handling stays in as a fallback.

## First experiments

1. ~~Get a real Takeout export (JSON) and look at the actual fields and edge cases.~~ Done.
2. ✅ **Console test.** Watches and searches both register (see Test results). By hand, on the new account, in the browser's DevTools console:
   - A: seek straight to the end (`v.currentTime = v.duration - 1`)
   - B: play ~10 s, then seek to the end
   - C: watch ~30 s normally (control)
   - D: load `/results?search_query=…` directly
   - E: type a query into the search box

   Then check whether each one appears in history, whether the red progress bar is full, and
   whether D and E appear in search history.
3. Set up a container with Chrome + Xvfb + noVNC. Sign in by hand through noVNC, then automate one
   video from a script that controls Chrome through the DevTools Protocol. Confirm that Google
   allows the sign-in there.
4. Do the same for **one** search query.
5. Run a small batch (~20 items) and confirm order and completeness in the new account's history.
6. Only after that: build the full pipeline with checkpointing, pacing and a progress report.

## Deployment

- **Host:** any always-on x86-64 machine that can run Docker (home server, mini PC, VM or VPS).
  Rough sizing: 2 CPU cores, 3 GB RAM, 10 GB disk.
- **Sandbox:** Chrome's security sandbox may need extra container privileges (for example
  nesting when running inside an LXC).
- **Optional:** pass the GPU (`/dev/dri`) through so Chrome decodes video (VP9/AV1) in hardware.
  Also force the lowest video quality, since we mostly seek to the end anyway.
- **Access:** keep the dashboard and noVNC on a private network (LAN or VPN such as Tailscale),
  behind a password. The Chrome profile holds a signed-in Google session, so never expose them
  to the internet.
- **Architecture:** Google Chrome on Linux is x86-64 only. ARM hosts would need Chromium instead.

## Decisions

The technical plan (architecture, stack, data model, engine, milestones) is in [docs/PLAN.md](docs/PLAN.md).

| Topic | Decision |
|---|---|
| Form factor | **A self-hosted service with a web dashboard**, running around the clock on a home server (container, VM or small PC). It controls **real Google Chrome** (not headless) on a virtual screen (Xvfb) through Chrome's built-in remote-control interface (DevTools Protocol), with a separate Chrome profile for each migration. A run takes weeks, so it shouldn't depend on a desktop staying on. Not a Chrome extension: we want progress stored in a file on disk and kept apart from the browser. Not an embedded browser: Google blocks sign-in from those. (This replaces an earlier desktop-app plan.) |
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
