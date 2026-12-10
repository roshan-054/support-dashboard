# Setup, click by click

About 20 minutes, once. You need: a Supabase account (free), the Google account that can open both sheets, and Shopify admin access.

You don't need any GitHub secrets. You don't paste anything into the Supabase SQL Editor.

---

## 1. Create the Supabase project (5 min)

1. Open https://supabase.com/dashboard and sign in.
2. Click **New project**. Use a **new, empty** project. Don't reuse the one from the earlier version.
   - **Name:** `support-dashboard`
   - **Database password:** click **Generate a password**. You won't need it again.
   - **Region:** Mumbai (ap-south-1)
3. Click **Create new project** and wait about 2 minutes.
4. Copy the **project ref**: the 20 letters at the end of the address bar (`supabase.com/dashboard/project/abcdefghijklmnopqrst`).
5. Open **Authentication > Sign In / Providers**, turn **off** "Allow new users to sign up", and click **Save**. From then on, only people you add in the dashboard can log in.

## 2. Make a Supabase access token (1 min)

1. Open https://supabase.com/dashboard/account/tokens
2. Click **Generate new token** and name it `apps-script`.
3. Copy the token. It starts with `sbp_`, and Supabase shows it only once.

This token stays inside your Apps Script. The script uses it to create and update the database tables, to read the project's keys, and to run SQL from the dashboard.

## 3. Create the Apps Script (5 min)

1. Open https://script.google.com and sign in with the Google account that can open **both** sheets. Click **New project** and name it `Support dashboard sync`.
2. Delete everything in `Code.gs`, then paste the whole file from
   https://raw.githubusercontent.com/roshan-054/support-dashboard/main/apps-script/Code.gs
3. Fill in `CONFIG` at the top:
   ```js
   SUPABASE_PROJECT_REF: 'abcdefghijklmnopqrst',   // step 1.4
   SUPABASE_ACCESS_TOKEN: 'sbp_…',                  // step 2
   ADMIN_EMAIL: 'you@company.com',                  // your dashboard login
   CALLS_SHEET: 'https://docs.google.com/spreadsheets/d/…',      // customer support sheet
   WAREHOUSE_SHEET: 'https://docs.google.com/spreadsheets/d/…',  // warehouse sheet
   ```
4. Click **Save** (the disk icon).
5. Click ⚙ **Project Settings**, set **Time zone** to `(GMT+05:30) India Standard Time`, then go back to the editor.

## 4. Publish the Apps Script as a web app (2 min)

The dashboard's Settings page uses this link for admin actions.

1. Click **Deploy > New deployment**.
2. Click the ⚙ next to "Select type" and choose **Web app**.
3. **Execute as:** Me. **Who has access:** Anyone.
   "Anyone" is safe here. The script only answers a signed-in dashboard admin, and it checks every request against Supabase.
4. Click **Deploy**, then **Authorize access**, choose your Google account, then **Advanced > Go to Support dashboard sync (unsafe) > Allow**. You see "unsafe" because this is your own unpublished script.

## 5. Run setup (3 min)

1. In the editor, pick **setup** in the function dropdown at the top and click **Run**.
2. Wait for **Execution completed**. The first run copies everything, so it can take a few minutes. The log shows:
   - `1/4 Database`: the tables were created.
   - `2/4 Admin login created. Email: … Password: …`: **copy this password**.
   - `3/4 Automatic sync every 10 minutes: on.`
   - `4/4 First sync: …`: the row counts for each sheet.
   - **Open your dashboard with this link**: copy the link.

If the log says `Next: Deploy > New deployment > Web app…`, finish step 4, then run **setup** again.

## 6. Open the dashboard and connect Shopify (4 min)

1. Open the link from step 5 and sign in with the email and password from the log.
2. Click **Settings > Shopify**, enter your store address (`your-store.myshopify.com`), and choose one of these:
   - **Admin API access token** (`shpat_…`), if you already have a custom app in Shopify admin (**Settings > Apps > Develop apps**) with the **read_orders** scope.
   - **Dev Dashboard app (client ID + secret)**. Since 1 Jan 2026, Shopify creates new apps this way. Go to https://dev.shopify.com, create an app with the **read_orders** scope, install it on your store, and copy the **Client ID** and **Client secret**.
3. Click **Save and test**. A green message means Shopify answered. Orders from 1 Jan 2026 then copy over the next few runs. You can click **Sync now** to start right away.

The Shopify token is stored only in your Apps Script (Script properties). It is never in GitHub, in Supabase or in the website.

## 7. Add your team

1. Go to **Settings > Users**, type an email, pick a role and click **Add user**. Send the password it shows to that person privately.
2. Go to **Settings > Team link**, click **Copy** and share the link with your team. Each person opens it once, and their browser remembers it after that. The link holds no passwords or secret keys.

Roles: **Admin** sees everything, including Settings. **Customer support**, **Warehouse** and **Viewer** see the reports. The CS and warehouse roles get their own work pages in Phase 2.

---

## Later

- **Code updates** reach the dashboard and the Apps Script on their own. The website republishes when a change is merged on GitHub, and the Apps Script loads new code and new database updates within about 10 minutes. You only paste `Code.gs` again if it changes, which is rare. When it does, also open **Deploy > Manage deployments > ✏ > Version: New version > Deploy**.
- **Check the sync:** go to **Settings > Data sync** in the dashboard, or **Executions** in Apps Script.
- **Run SQL:** go to **Settings > Database > Run SQL**, as an admin. Every run is logged under "Recent admin actions".
- **Lost the team link?** In Apps Script, run **showDashboardLink**.
- **GitHub Pages:** in the repository, go to **Settings > Pages**. **Source** must be **GitHub Actions**, which is already set.
