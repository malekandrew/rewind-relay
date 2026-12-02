# Rewind Relay

> Replay your YouTube watch and search history from one Google account into another.

**Status:** in development. The replay engine and the `rr` command line work
([M0](docs/M0.md), [M1](docs/M1.md)). Next: the web dashboard (M2). Screenshots will be added
once it exists.

## What it is, and what it isn't

YouTube can move a channel, subscriptions, likes and playlists to another account, but **not
your watch history or search history**. It also has no way to import them.

Rewind Relay **doesn't migrate your history. It replays it.** It reads your
[Google Takeout](https://takeout.google.com) export and, signed in as the new account, plays
each video and runs each search again, oldest first.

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

1. Export history from the old account with Google Takeout (*YouTube and YouTube Music →
   history*, format **JSON**).
2. Rewind Relay runs in Docker with real Google Chrome on a virtual screen. You sign in to the
   new account once, by hand, through noVNC in your own browser. The tool never sees your
   password.
3. It cleans the export (skips ads, removed videos and repeats), then replays the rest, oldest
   first. For each video it plays a few seconds, jumps near the end and lets it finish, which
   leaves a full red bar. It checks that YouTube recorded each item before moving on.
4. Progress is saved after every item, so a run can stop and resume at any time. Large
   histories take days. Pacing presets range from cautious to unlimited, and every value can be
   changed.

## Quick start (command line, for now)

```sh
docker compose up -d --build          # noVNC on http://<host>:6080/vnc.html
# Sign in to the target account in the Chrome window shown in noVNC, then turn autoplay off.
# Put your Takeout files in ./data/takeout/
docker exec rewind-relay rr job create main
docker exec rewind-relay rr import main /data/takeout/watch-history.json /data/takeout/search-history.json
docker exec rewind-relay rr preview main   # what will be replayed, and how long it will take
docker exec rewind-relay rr run main
```

`docker exec rewind-relay rr help` lists every command and setting.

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
- **Keep it private.** The Chrome profile holds a signed-in Google session, so keep noVNC (and
  later the dashboard) on your LAN or a VPN. Never expose it to the internet.

## More

- [docs/BACKGROUND.md](docs/BACKGROUND.md): Takeout format and edge cases, design decisions,
  risks, early tests
- [docs/PLAN.md](docs/PLAN.md): technical plan, replay recipe, pacing, milestones
- [docs/M0.md](docs/M0.md), [docs/M1.md](docs/M1.md): test results

## License

[MIT](LICENSE) © 2026 Andrew Malek.

Rewind Relay is an independent open-source project. It is not affiliated with, endorsed by, or
sponsored by Google or YouTube. YouTube is a trademark of Google LLC.
