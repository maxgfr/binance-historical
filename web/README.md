# Web app

Explore Binance candles and download them as CSV, JSON or JSON Lines, at
<https://binance-historical.maxgfr.fr>. A static page: the browser talks to Binance directly,
there is no server, no account and no tracking.

It imports the sources of the CLI (`../src`, as `@core/*`), so both write identical files.
`src/download/queue.test.ts` compares them byte for byte.

## Commands

Run these in `web/`, after `pnpm install` here and at the root of the repository.

- `pnpm run dev` - development server
- `pnpm run build` - type-check and build to `dist/`
- `pnpm run test` - unit tests
- `pnpm run e2e` - browser tests against the production build, with a simulated exchange
- `pnpm run lint`, `pnpm run format`

## Layout

- `src/data/` - Binance access: one `MarketClient` per market, symbols, candle windows
- `src/download/` - estimate, CLI command, export queue, file writing
- `src/lib/insights.ts` - returns, drawdown, distribution and weekly activity, computed in the page
- `src/components/` - interface; `src/index.css` holds every colour, as light and dark pairs
- `e2e/` - Playwright tests

## What a browser changes

- **Rate limits.** Binance does not expose its weight headers to pages, so the automatic cooldown
  of the CLI cannot work. `REQUEST_SPACING_MS` keeps each market under its budget instead.
- **Clock.** The `Date` header is hidden too: the exchange time comes from `/time`.
- **Refusals.** A response without CORS headers looks like a lost connection, so the message for
  one mentions the other.
- **Files.** Large exports go straight to disk in Chromium browsers. Elsewhere the browser keeps
  them until they are complete.

## Deployment

`.github/workflows/web.yml` checks pull requests and publishes `main` to GitHub Pages. New hosts
must be added to the Content-Security-Policy in `vite.config.ts`.
