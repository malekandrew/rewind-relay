# Rewind Relay

Migrates YouTube watch history and search history from one Google/YouTube account to another.

## Open questions

How to export from the source account (e.g. Google Takeout) and how to import or replay history into the target account, given YouTube has no official history-import API.

## Status

Plan and dashboard design approved. Read `docs/PLAN.md` §0 "Start here" first.
M0 (browser spike) is built and smoke-tested signed out; waiting on the sign-in test per
`docs/M0.md`. Repo is public under MIT: never commit Takeout data.

## Public-repo rules

Everything committed is public, and the app is for anyone to use. Tracked files (README, docs/PLAN.md, CLAUDE.md, code) stay generic.
Anything personal or environment-specific (the owner's accounts, hosts, container IDs, IPs, network setup, Takeout stats, private links, deployment plans) goes in `docs/private/` (git-ignored, e.g. `docs/private/NOTES.md`), never in tracked files.
