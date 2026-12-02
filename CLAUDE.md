# Rewind Relay

Started from Atlas · Control on 2026-12-02. This folder is `~/rewind-relay` on Atlas
(LXC 114), Andrew's always-on Claude Code box; he drives it from his phone.
GitHub remote: git@github.com:malekandrew/rewind-relay.git (public, `origin`, branch `main`).

## The idea

Goal: migrate YouTube watch history and search history from one Google/YouTube account to another.
For: Andrew (personal use).
Stack/constraints: none specified.
Open questions: how to export from the source account (e.g. Google Takeout) and how to import or replay history into the target account, given YouTube has no official history-import API.

## Status

Plan and dashboard design approved (2026-12-02). Read `docs/PLAN.md` §0 "Start here" first.
M0 (browser spike) built and smoke-tested signed out on Atlas (2026-12-02); waiting on Andrew's
sign-in test per `docs/M0.md`. The container runs on Atlas as `rewind-relay` (noVNC :6080). Repo is public under MIT: never commit Takeout data.
