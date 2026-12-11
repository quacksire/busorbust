# Bus or Bust web app

The Astro app is the player-facing site, served under `https://transitrid.ing/busorbust/`. The backend API remains at `https://busorbust.quacksire.workers.dev`.

## Local development

```sh
npm ci
cp .env.example .env
npm run dev
```

`PUBLIC_API_URL` selects the backend API origin. It is public configuration, not a secret.

The rider story form uses an invisible Cloudflare Turnstile widget on submission. Its public sitekey is in `src/lib/turnstile.ts`; the matching secret belongs only in the backend Worker's `TURNSTILE_SECRET` binding. `/privacy/` links Cloudflare's Turnstile Privacy Addendum.

## Build and deploy

```sh
npm run build
cf deploy ./dist
```

`astro.config.mjs` sets the `/busorbust` base path. `cloudflare.config.ts` sets the matching asset base path and attaches the Worker to `transitrid.ing/busorbust*`. The root of `transitrid.ing` is served by its existing origin and is not routed to this app.

## Code map

- `src/pages/` contains the game page, rider story intake form, and Discord link confirmation page.
- `src/lib/api.ts` handles calls to the backend API.
- `src/styles/global.css` contains the app styles and animations.
- `public/` contains PWA metadata and icons.
