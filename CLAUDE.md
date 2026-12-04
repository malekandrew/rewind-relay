# Rewind Relay

Migrates YouTube watch history and search history from one Google/YouTube account to another.

## Open questions

How to export from the source account (e.g. Google Takeout) and how to import or replay history into the target account, given YouTube has no official history-import API.

## Status

Plan and dashboard design approved. Read `docs/PLAN.md` §0 "Start here" first.
M0 (browser spike) passed on the test account (2026-12-02): **go**. Results and the corrected
watch recipe are in `docs/M0.md`. M1 (core engine) passed 2026-12-02: `docs/M1.md` (incl. the
history-bar fix and speed-ups). M2 (dashboard) built and live-tested 2026-12-02: `docs/M2.md`
(phone tap-through and fresh-profile sign-in still to check by hand). **M3 (hardening) done** 2026-12-03: `docs/M3.md`.
**M5 (subscriptions + YouTube Music library on the timeline) done** 2026-12-04: `docs/M5.md`, design in PLAN §12. M4 (real run on the home server) is under way; start from PLAN §0. Private environment notes: `docs/private/NOTES.md`. Repo is public under MIT: never commit Takeout data.

## Public-repo rules

Everything committed is public, and the app is for anyone to use. Tracked files (README, docs/PLAN.md, CLAUDE.md, code) stay generic.
Anything personal or environment-specific (the owner's accounts, hosts, container IDs, IPs, network setup, Takeout stats, private links, deployment plans) goes in `docs/private/` (git-ignored, e.g. `docs/private/NOTES.md`), never in tracked files.
