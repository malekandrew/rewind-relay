# Rewind Relay

> Replay YouTube watch history and search history from an old Google account into a new one.

**Status:** kickoff / exploration. Nothing here is built yet, and we haven't yet shown that the core idea works.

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

Edge cases to handle:
- **Ads**: entries with `details: [{"name": "From Google Ads"}]`. Skip these.
- **Removed or private videos**: no `titleUrl`, or a title like "Watched a video that has been removed". Skip and log these.
- **YouTube Music** entries (`"header": "YouTube Music"`). Decide whether to replay them.
- **Duplicates**: the same video watched several times. Replay every watch, or only the most recent?
- **Shorts, live streams and premieres** may behave differently when seeking to the end.

## Authentication

The tool has to act as the **new** account. Options to explore:

| Option | Notes |
|---|---|
| **Browser automation with a persistent profile** (e.g. Playwright) | Most likely path. Google often blocks automated sign-in, so the user signs in **manually once** in a real browser window. The tool then reuses that saved profile and cookies. |
| Reuse cookies from the user's normal browser | Simpler, but fragile, and cookies expire. |
| YouTube Data API (OAuth) | Good for checking things (e.g. reading the channel), but **it can't write history**. It can't do the replay itself. |
| Undocumented internal YouTube endpoints | Probably faster, but brittle and riskier. Only worth it if the browser approach can't be made to work. |

## Open questions and risks

These need answers before we commit to a design:

- **Does seeking to the end count as a watch?** We need to test whether YouTube records history
  when you jump straight to the last second, or whether some real play time is needed (e.g. a
  few seconds before seeking).
- **Timestamps can't be backdated.** Replayed items will carry the date of the *replay*, not
  the original date. Order is kept, but dates are not. This is a hard limit as far as we know.
- **Speed vs. detection.** Thousands of automated plays may trigger bot detection, CAPTCHAs or
  account flags. We need a sensible pace (delays, batches, daily caps) and a way to stop cleanly.
- **Do automated searches get recorded?** Typing into the search box may behave differently
  from loading `/results?search_query=...` directly. Test both.
- **Interleaving.** Should watches and searches be merged into one timeline and replayed in
  true chronological order, or replayed as two separate passes?
- **History settings on the new account.** Watch history and search history must be **turned
  on** (not paused) on the target account.
- **Effect on recommendations.** Replaying history will change the new account's
  recommendations. That's partly the goal, but worth knowing.
- **Terms of service.** Automating playback is a grey area under YouTube's terms. This is for
  personal use on one's own accounts, at a modest pace.
- **Where it runs.** Headless on Atlas (always-on box), or headed on a desktop? Video playback
  and sign-in may behave differently when headless.

## First experiments

1. Get a real Takeout export (JSON) and look at the actual fields and edge cases.
2. By hand, on the new account: open a video, seek to the end, and confirm it appears in
   history. Try both an immediate seek and a seek after a few seconds of play.
3. Automate that same check for **one** video with Playwright and a saved, manually signed-in
   profile.
4. Do the same for **one** search query.
5. Run a small batch (~20 items) and confirm order and completeness in the new account's history.
6. Only after that: build the full pipeline with checkpointing, pacing and a progress report.

## Decisions

| Topic | Decision |
|---|---|
| Form factor | **Desktop app** (cross-platform) that launches and controls the user's **real installed Chrome** through Chrome's built-in remote-control interface (DevTools Protocol), using a separate Chrome profile for each migration. Not a Chrome extension: we want progress stored in a file on disk and kept apart from the browser. Not an embedded browser: Google blocks sign-in from those. |
| Stack (proposed) | Electron + TypeScript for the app window, SQLite for storing progress. Electron only shows the app's own interface; Google sign-in happens in real Chrome. |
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
