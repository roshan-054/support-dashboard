# Support Dashboard

Order operations dashboard for the store: Shopify orders, COD confirmation calls, warehouse packing, any number of connected Google Sheets, data-quality checks and CSV downloads.

**Live:** https://roshan-054.github.io/support-dashboard/

**First time?** Follow [SETUP.md](SETUP.md), click by click (about 20 minutes).

## How it fits together

**Google Sheets → Supabase database → dashboard**

| Part | Where it runs | What it does |
|---|---|---|
| Dashboard pages (`web/`) | GitHub Pages | Everything you see. Reads only the Supabase server. Holds no keys: only the signed-in person's own login token. |
| Server (`supabase/functions/api`) and database (`supabase/migrations`) | Supabase | Logins, numbers, entries, CSV downloads. Data is cleaned and de-duplicated on the way in. |
| Sheet sync (`apps-script/Code.gs` loader + `apps-script/sync.js`) | Its own Google Apps Script project, as your Google account | Every few minutes (Settings > Automatic sync) sends new or changed rows of the master, call, warehouse and connected sheets to Supabase; every minute writes dashboard entries back into the sheets. |

Entries made in the dashboard go to Supabase first (with duplicate checks: same call attempt twice, an order already confirmed or cancelled, packing a cancelled order, repeated order IDs or phones in connected sheets), then into the sheet.

Pushing to `main` runs `.github/workflows/deploy.yml`: tests, then database + server to Supabase, then the pages. The sync script loads the new `apps-script/sync.js` from this repo within about 10 minutes (or **Settings > Sheet sync > Update sync script now**).

## Keys and secrets
- Nothing secret is in this repository or in the published pages. `.env*` files are git-ignored.
- GitHub secrets: `SUPABASE_ACCESS_TOKEN`, `SUPABASE_PROJECT_REF`, `SUPABASE_DB_PASSWORD` (used only to deploy).
- Supabase keeps the login-signing secret (made automatically) and the sync key.
- The sync key is pasted only into your own Apps Script project (Settings > Sheet sync > Copy sync script).
- The sync script runs code from this repo's `main` branch as your Google account: give push access only to trusted people.

## Changing the code
- Pages: `web/src`. Run `npm run dev` with `VITE_API_URL` in a `.env` file (see `.env.example`).
- Server: `supabase/functions/api`. Shared cleaning rules (order IDs, phones, names, dates): `supabase/functions/_shared`.
- Sheet sync: `apps-script/sync.js`. `apps-script/Code.gs` is the loader that is pasted once; it rarely changes.
- Checks: `npm test` and `npm run build` (type-checks the pages and the server).
