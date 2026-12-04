# Rewind Relay

> Replay your YouTube watch and search history from one Google account into another.

**Status:** in development. The replay engine and the web dashboard work
([M0](docs/M0.md), [M1](docs/M1.md), [M2](docs/M2.md)). Hardened and tested in a several-hour unattended run ([M3](docs/M3.md)):
YouTube-history spot checks, pause guards, and phone notifications (ntfy or Home Assistant) when a
migration pauses itself or finishes.

![Migration dashboard](docs/screenshots/dashboard.png)

## What it is, and what it isn't

YouTube can move a channel, subscriptions, likes and playlists to another account, but **not
your watch history or search history**. It also has no way to import them.

Rewind Relay **doesn't migrate your history. It replays it.** It reads your
[Google Takeout](https://takeout.google.com) export and, signed in as the new account, plays
each video and runs each search again, oldest first. If your export includes them, it also
subscribes to your channels and saves your YouTube Music library songs, each placed in the
timeline where it fits (right after your first watch of the channel, or the song's first play),
since Takeout gives no dates for those.

- **Dates are not kept.** Every replayed item shows the date and time it was replayed, not when
  you originally watched it. YouTube offers no way to backdate history. The *order* is kept.
- **What you do get:**
  - **Recommendations** on the new account that are based on everything you've watched and
    searched.
  - **Watched markers.** Videos you've seen show the red "watched" bar again, so you can tell
    at a glance what you've already watched.

If you need an exact record of *when* you watched something, keep your Takeout export. This
tool can't recreate it.

## How it works

1. Export from the old account with Google Takeout (*YouTube and YouTube Music → history*,
   format **JSON**; optionally *subscriptions* and *music (library and uploads)*). The dashboard's
   first step walks you through it.
2. Rewind Relay runs in Docker with real Google Chrome on a virtual screen. You sign in to the
   new account once, by hand, through noVNC in your own browser. The tool never sees your
   password.
3. It cleans the export (skips ads, removed videos and repeats), then replays the rest, oldest
   first. For each video it plays a few seconds, jumps near the end and lets it finish, which
   leaves a full red bar. It checks that YouTube recorded each item before moving on.
4. Progress is saved after every item, so a run can stop and resume at any time. Large
   histories take days. Pacing presets range from cautious to unlimited, and every value can be
   changed.

## Quick start

```sh
cp .env.example .env                  # set RR_PASSWORD (the dashboard password) and TZ
docker compose up -d --build
```

Open `http://<host>:8080` from a computer or phone on the same network and sign in with
`RR_PASSWORD`. Then **New migration**:

1. **Export.** How to get the files from Google Takeout, and which options to pick.
2. **Import.** Add your Takeout `.zip` (or `watch-history.json`, `search-history.json`,
   `subscriptions.csv`, `music library songs.csv`). Zips are opened in your browser and only
   those files are uploaded; each file is recognised by its content. Optionally limit the date
   range.
3. **Rules.** Choose what to replay (videos, Music, searches, posts, subscriptions, library
   songs) and how fast. Rules whose file you didn't add are greyed out, with a link to add it.
   Presets range from cautious to unlimited, and every value can be changed, even mid-run.
4. **Account.** Sign in to the **new** account in the server's own Chrome, shown live in the
   page. The checks confirm you're signed in, which channel it is, and that watch history is on.
   Press **Use … for this migration**.
5. **Start.** The dashboard shows the video being replayed, progress, an estimate, and every
   item's result. Pause and resume any time; a restart picks up where it left off.

| Migrations | Rules & pacing | Entries | On a phone |
|---|---|---|---|
| ![Home](docs/screenshots/home.png) | ![Rules](docs/screenshots/rules.png) | ![Entries](docs/screenshots/entries.png) | ![Phone](docs/screenshots/phone-paused.png) |

Screenshots use made-up data.

**Command line.** Everything also works with `rr` inside the container
(`docker exec rewind-relay rr help`). The dashboard and `rr run` share a lock, so only one
replays at a time.

## Before you run it

- **Turn on watch and search history** on the target account.
- **YouTube Premium on the target account** avoids ads and is much faster. Without it, ads are
  skipped when possible.
- **Moving a channel too?** Do the channel move first, then replay into the final account.
  Watch history doesn't survive a channel move
  ([details](docs/BACKGROUND.md#moving-a-channel-first)).
- **It's automation.** Replaying thousands of videos is a grey area under YouTube's terms, and
  heavy pacing could trigger bot checks. The tool pauses on its own if one appears. Use it on
  your own accounts.
- **Keep it private.** The Chrome profile holds a signed-in Google session, so keep the
  dashboard (port 8080) on your LAN or a VPN, with a strong `RR_PASSWORD`. Never expose it to
  the internet.

## More

- [docs/BACKGROUND.md](docs/BACKGROUND.md): Takeout format and edge cases, design decisions,
  risks, early tests
- [docs/PLAN.md](docs/PLAN.md): technical plan, replay recipe, pacing, milestones
- [docs/M0.md](docs/M0.md), [docs/M1.md](docs/M1.md), [docs/M2.md](docs/M2.md): test results

## License

[MIT](LICENSE) © 2026 Andrew Malek.

Rewind Relay is an independent open-source project. It is not affiliated with, endorsed by, or
sponsored by Google or YouTube. YouTube is a trademark of Google LLC.
