# Bus or Bust

Bus or Bust is a daily VTA trip-cancellation guessing game. It runs on Cloudflare Workers, with a Discord bot and a web app. Players can guess as guests or link Discord to keep their history across devices.

## Project layout

- `src/` — API, scheduled GTFS scans, Discord interactions, and game logic.
- `web/` — Astro web app.
- `migrations/` — D1 database migrations.
- `cloudflare.config.ts` — backend Worker, D1/KV bindings, scheduled jobs, and secret bindings.
- `web/cloudflare.config.ts` — web Worker configuration.

## Local development

Requirements: Node.js and the Cloudflare `cf` CLI.

```sh
npm ci
cp .dev.vars.example .dev.vars
```

Put development credentials in `.dev.vars`, then start the backend:

```sh
npm run dev
```

The web app has its own dependencies and configuration:

```sh
npm --prefix web ci
cp web/.env.example web/.env
npm run web:dev
```

The web app is served at `https://transitrid.ing/busorbust/`; its `PUBLIC_API_URL` continues to point to the backend Worker at `https://busorbust.quacksire.workers.dev`. That public API origin is not a credential. Do not put secrets in `web/.env` or any `PUBLIC_` variable.

## Rider stories

The “Share your story” form stores submissions privately in the D1 `rider_stories` table. It collects the story, impact category, and optional route/date; it does not request a name or contact information. Submissions are not public. A submitter must opt in before organizers may quote a story anonymously, and organizers should review it first.

Story submissions run through an invisible Cloudflare Turnstile widget when the form is submitted. The public sitekey is in `web/src/lib/turnstile.ts`; the matching `TURNSTILE_SECRET` is a Cloudflare Worker secret and is verified server-side. The site privacy page links Cloudflare's Turnstile Privacy Addendum.

Use the backend's protected `GET /admin/stories` endpoint to review new submissions. It requires `Authorization: Bearer $ADMIN_TOKEN`; add `?status=all` to include reviewed, approved, and archived stories. Update a story with `POST /admin/stories/status` and JSON such as `{"id": 12, "status": "reviewed"}`. Supported statuses are `new`, `reviewed`, `approved`, and `archived`.

## Secrets

Never commit `.dev.vars`, `.env` files containing credentials, API keys, bot tokens, or admin tokens. These local files are ignored by Git. The checked-in `.dev.vars.example` leaves secret values blank and includes local development URLs.

For local backend development, provide these values in the ignored root `.dev.vars` file:

- `GTFS_API_KEY`
- `DISCORD_PUBLIC_KEY`
- `DISCORD_BOT_TOKEN`
- `DISCORD_APPLICATION_ID`
- `DISCORD_CLIENT_SECRET`
- `ADMIN_TOKEN`
- `TURNSTILE_SECRET`

For the deployed backend, add the same bindings as **Worker secrets** in Cloudflare under the `busorbust` Worker settings. The backend config declares them with `bindings.secret()`; `cf deploy` deploys code and does not put secret values in this repository. Keep non-sensitive settings such as `WEB_ORIGIN` in Worker configuration.

## Commands

```sh
npm run dev          # backend Worker
npm run build        # backend build
npm run typecheck    # regenerate Worker types and run TypeScript checks
npm run deploy       # deploy backend Worker
npm run web:dev      # web app
npm run web:build    # build web app
npm run web:preview  # preview web build
```

Deploy the web Worker from `web/` with `cf deploy ./dist`. Its Worker route and asset base path are configured in `web/cloudflare.config.ts`. Deploy the backend from the repository root with `cf deploy` when backend configuration or code changes.
