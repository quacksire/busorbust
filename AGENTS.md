# Bus or Bust: project guide

This repository contains the Bus or Bust daily VTA cancellation guessing game. The backend runs on Cloudflare Workers; the browser app is an Astro Worker; D1 stores durable game/player data and KV holds the live cancellation set.

## Where things live

- `src/index.ts` — Worker entry point, HTTP dispatch, and scheduled-job orchestration.
- `src/http.ts` — public API, Discord OAuth, Discord interactions, and protected admin routes.
- `src/public-api.ts` — guest/Discord player endpoints, live status, guesses, day results, and global leaderboard.
- `migrations/0005_rider_stories.sql` and the story handlers in `src/public-api.ts` / `src/http.ts` — private rider story intake and admin review endpoints.
- `src/gtfs.ts` and `src/gtfs-realtime.ts` — fetch and parse 511 trip updates.
- `src/kv-cancels.ts` — per-trip KV keys, count snapshots, rebuild, and day-specific deletion.
- `src/finalize.ts` — reveal, nearest-guess winners, XP awards, and post-reveal KV cleanup.
- `src/time.ts` and `src/constants.ts` — Pacific-time service-day boundaries, game phases, cron schedules, XP, and retention windows.
- `src/db.ts` — D1 queries and writes for guesses, players, guild settings, daily totals, and leaderboards.
- `src/discord/` — Discord API, commands, embeds, OAuth, and linked-role integration.
- Discord web sign-in starts as a top-level navigation to the API Worker so Safari can retain the OAuth state cookie. The callback hands a signed session to the web app in a URL fragment; the app stores it locally and sends it as a bearer token to the Worker API, which remains on `busorbust.quacksire.workers.dev`.
- `migrations/` — ordered D1 schema migrations. Add a new migration for schema changes; do not rewrite an applied migration.
- `web/src/pages/` — Astro pages; `web/src/lib/api.ts` calls the backend at `busorbust.quacksire.workers.dev`; `web/src/styles/global.css` holds the web presentation. The site is hosted at `https://transitrid.ing/busorbust/`.
- `cloudflare.config.ts` and `web/cloudflare.config.ts` — backend and web Worker configuration.
- `PRODUCT.md` and `DESIGN.md` — product intent and visual direction.

## How the daily count works

The scheduled scan runs every five minutes. It asks 511 for trip updates, keeps entities whose schedule relationship is `Canceled` and whose `StartDate` matches the active VTA service date, and writes each unique trip ID to a dated KV key:

```text
canceled:<agency>:<YYYYMMDD>:<trip-id>
```

The count is the number of distinct dated trip keys, not the number of feed entities in one response. Each scan adds observed cancellations to the set, then lists the keys to get the current total. The service day is Pacific time from 3:00 a.m. through 2:59 a.m. the next calendar day. Between midnight and 2:59 a.m., the app is still scanning the previous service date.

At 9:00 a.m. Pacific, finalization reads the previous service day's count, saves the result in D1, ranks all guesses by absolute distance, awards XP, and posts results. An exact guess earns 100 XP; each point away subtracts 5 XP down to zero. All guesses tied for closest are winners. Guesses are open from 9:00 a.m. until 7:00 p.m. Pacific.

## Storage and cleanup

- **KV** holds live per-trip cancellation keys and short-lived count snapshots. KV is not the permanent results store.
- **D1** holds guesses, player XP/streaks/display names, guild configuration, and finalized daily cancellation totals. The global leaderboard is derived from player XP in D1.
- D1 `rider_stories` holds private rider-submitted stories. The public form does not ask for names or contact details; quoting permission is an explicit opt-in. Review submissions through the bearer-protected `/admin/stories` endpoint and change their status through `/admin/stories/status`.
- After finalization, the scheduled job checks from 9:05 to 9:19 a.m. Pacific that the day's total exists in D1, then removes only that finalized service day's trip keys and final snapshot. A scheduled TTL expiration at noon Pacific is the safety net for live keys and snapshots. The next service day's keys are left alone.
- The admin rebuild path clears the selected service day's keys and legacy undated keys before fetching the feed and rebuilding the count. Use it only when intentionally correcting the live count.

## Local setup and secrets

Use Node.js and the Cloudflare `cf` CLI. Install root dependencies with `npm ci`; run the backend with `npm run dev`. For the web app, run `npm --prefix web ci` and `npm run web:dev`.

Copy `.dev.vars.example` to `.dev.vars` for local backend secrets. Both `.dev.vars` and `.env` files containing local values are ignored by Git. The backend declares `GTFS_API_KEY`, `DISCORD_PUBLIC_KEY`, `DISCORD_BOT_TOKEN`, `DISCORD_APPLICATION_ID`, `DISCORD_CLIENT_SECRET`, and `ADMIN_TOKEN` with `bindings.secret()` in `cloudflare.config.ts`. Set production values as Worker secrets in Cloudflare; never put values in source, examples, `PUBLIC_` variables, or commits. The web app's `PUBLIC_API_URL` remains the public backend Worker URL, not a secret. `WEB_ORIGIN` is the frontend origin used for CORS; `WEB_BASE_URL` is the frontend path used for OAuth return links.

## Change and deploy workflow

- Keep backend API behavior in `src/`; keep browser rendering and interaction in `web/`.
- Keep Pacific-time calculations centralized in `src/time.ts`; avoid hard-coded UTC offsets because daylight saving time changes.
- For schema edits, add a numbered SQL migration under `migrations/` and apply it to the intended D1 environment before relying on the new columns.
- Run `npm run typecheck` for backend TypeScript changes and `npm run web:build` for web changes when verification is requested.
- `cf deploy` from the repository root deploys the backend Worker. From `web/`, build the Astro app and run `cf deploy ./dist`; its route and `/busorbust` asset base path are declared in `web/cloudflare.config.ts`.
- Before staging or publishing, check `git status` and confirm `.dev.vars`, `.env`, Cloudflare state, and generated build output remain untracked.
