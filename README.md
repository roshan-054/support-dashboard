# Support Dashboard

Live order dashboard for the store: Shopify orders, COD confirmation calls, warehouse packing, any number of connected Google Sheets, data-quality checks and CSV downloads.

**Live:** `https://<github-user>.github.io/support-dashboard/`

## How it fits together

| Part | Where it runs | What it does |
|---|---|---|
| Dashboard pages (`web/`) | GitHub Pages | Everything you see. Holds no keys: only the signed-in person's own login token. |
| Server (`supabase/functions/api`) | Supabase Edge Function | Logins, all reading and writing, CSV downloads, and the endpoint the sync script talks to. |
| Database (`supabase/migrations`) | Supabase Postgres | Orders, calls, warehouse, connected sheets, users, settings. |
| Sync script (`apps-script/DashboardSync.gs`) | Google Apps Script, as your Google account | Copies sheet rows into the database and writes dashboard entries back into the sheets. Updates itself. |

Data entered in the dashboard is saved to the database first, then written into the Google Sheet by the sync script within a minute.

`.github/workflows/deploy.yml` deploys all of it on every push to `main`: database tables, the server function and its settings, the pages, and the latest sync script (published next to the pages so the script can update itself).

## Keys and secrets
- No key is in this repository or in the published pages. `.env*` files are git-ignored.
- Supabase keys never leave Supabase: the function gets them from Supabase itself.
- Deploy credentials are GitHub secrets, readable only by the deploy workflow.
- Google needs no key: the sync script runs as your Google account. The sync key is created in dashboard Settings and stored in the script's own properties.

## First-time setup

### 1. Supabase
Create a new project at supabase.com. Note the **project ref** (the part before `.supabase.co`) and the **database password**.

### 2. GitHub secrets
Repository Settings > Secrets and variables > Actions > New repository secret:

| Secret | Where to get it |
|---|---|
| `SUPABASE_ACCESS_TOKEN` | supabase.com/dashboard/account/tokens > Generate new token |
| `SUPABASE_PROJECT_REF` | the project ref from step 1 |
| `SUPABASE_DB_PASSWORD` | the database password from step 1 |
| `DASHBOARD_PASSWORD` | any password; asked once to create the first admin account |
| `SESSION_SECRET` (optional) | any long random text. If left out, the deploy makes one and keeps it in Supabase. |

### 3. GitHub Pages
Repository Settings > Pages > Source: **GitHub Actions**. (Pages on a private repository needs a paid GitHub plan; this repository is meant to be public, which is safe because it holds no keys.)

Then run the **Deploy** workflow (Actions > Deploy > Run workflow), or push to `main`. It creates the tables, deploys the server and publishes the pages.

### 4. First login
Open the live link. The first visit asks you to create the admin account; it needs `DASHBOARD_PASSWORD`. Add your team under **Settings**.

### 5. Google Sheets sync (one time; it updates itself afterwards)
1. Turn on **Google Apps Script API** at https://script.google.com/home/usersettings.
2. At script.google.com create a **New project** (its own project, so updates never touch other scripts, such as the Shopify one). Name it "Order Dashboard Sync".
3. Project Settings > tick **Show "appsscript.json" manifest file**. Replace that file with `apps-script/appsscript.json`, and `Code.gs` with `apps-script/DashboardSync.gs`.
4. In dashboard **Settings**, click **Create sync key**. Copy the **Dashboard URL** and **Sync key** into the two `DASH_CONFIG` lines at the top of the script.
5. Paste the three sheet links in dashboard Settings (master, call and warehouse sheets).
6. Run `setupDashboardSync` once and allow access. Settings then shows the sync script's version.

From then on the script checks for a new version every hour and installs it itself. **Settings > Update sync script now** does it at once. The two settings survive updates because the script keeps them in its own properties.

If you used the old sync script inside the master sheet, delete that file and its triggers there so the sheets aren't synced twice.

## Pages
- **Overview:** totals, COD vs prepaid, calling and warehouse progress, orders per day, executives, couriers, hold reasons, states, products. Download as CSV.
- **Call queue:** COD orders not called yet or under review, with a "Log call" form (outcome and customer response are drop-downs).
- **Warehouse:** ready to pack, on hold, packed; update status, courier, people and hold reason.
- **Find order:** by order number, phone or name; products, calls and change history.
- **Sheets:** connect any Google Sheet by link. Map its columns (order ID, phone, name, date, amount, status, category), pick the table columns, an extra chart, a duplicate rule and drop-down choices. Totals, charts, filters, a Repeats tab, CSV download and an optional entry form.
- **Data issues:** cancelled but packed, both confirmed and cancelled on calls, COD packed without a call, COD waiting over 48 hours, the same call logged twice, call or warehouse rows with an unknown order ID, the same phone placing several orders on one day. Each list downloads as CSV.

## Business rules
- Only COD orders are called. Prepaid orders go straight to the warehouse.
- Order numbers are stored as `#OD-12345`. Plain numbers (the older series used until March 2026) become `#6245` so they don't collide.
- Phone numbers are stored as 10 digits (`+91`, a leading 0, spaces and dashes removed). Customer names lose extra spaces, and words typed in ALL CAPS or all lower case get normal capitals.
- Duplicates are refused when entering data: the same call attempt can't be logged twice, an order already confirmed or cancelled needs "log anyway", a cancelled order can't be marked packed, and a connected sheet's duplicate rule blocks a repeated order ID or phone.

## Logins and permissions
Roles: Admin (everything incl. Settings), Manager (everything except Settings), Support / calling, Warehouse, View only. Single permissions can be ticked per person. Changing a password or switching an account off signs that person out immediately.

## Develop
```
npm install
npm test          # data cleaning and sheet-mapping tests
cp .env.example .env   # point VITE_API_URL at your Supabase function
npm run dev
```
