# Support Dashboard

Order operations dashboard for the store: Shopify orders, COD confirmation calls, warehouse packing, any number of connected Google Sheets, data-quality checks and CSV downloads.

**Live:** https://roshan-054.github.io/support-dashboard/

**First time?** Follow [SETUP.md](SETUP.md), step by step (about 15 minutes, no keys or secrets).

## How it fits together

| Part | Where it runs | What it does |
|---|---|---|
| Dashboard pages (`web/`) | GitHub Pages | Everything you see. Holds no keys: only the signed-in person's own login token. |
| Server (`apps-script/Code.gs` loader + `apps-script/app.js`) | Google Apps Script web app, as your Google account | Logins, reading the sheets, writing entries into the sheets, numbers, CSV downloads. The loader fetches `app.js` from this repo every 10 minutes, so changes go live by themselves. |
| Data | Your Google Sheets | The master, call and warehouse sheets, any connected sheets, and one "Support Dashboard data" sheet the server makes for users, settings, change history and a fast copy of all orders (refreshed every 10 minutes). |

Entries made in the dashboard are written straight into the Google Sheet, under a lock, after checking for duplicates (same call attempt twice, an order already confirmed or cancelled, packing a cancelled order, repeated order IDs or phones in connected sheets).

Pushing to `main` runs `.github/workflows/deploy.yml`: tests, then builds and publishes the pages. It needs no secrets. Within about 10 minutes the Apps Script server loads the new `apps-script/app.js` (or press **Settings > Update backend now**).

## Keys and secrets
- Nothing secret is in this repository or in the published pages. `.env*` files are git-ignored.
- Google needs no key: the server runs as your Google account.
- The login signing secret is made automatically and kept in the script's own Script properties.
- Sheet links are saved in the dashboard (Settings), not in the code.

## Changing the code
- Pages: `web/src`. Run `npm run dev` with `VITE_API_URL` in a `.env` file (see `.env.example`).
- Server: `apps-script/src/*.ts`, then `npm run build:gas` and commit the new `apps-script/app.js` (the deploy check fails if you forget). `apps-script/Code.gs` is the hand-written loader and rarely changes.
- Shared cleaning rules (order IDs, phones, names, dates): `shared/`.
- Tests: `npm test` (the server is tested against in-memory stand-ins for Google Sheets).
