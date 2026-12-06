# Setup, click by click

How it works: **Google Sheets → Supabase database → dashboard.** A small sync script in your Google account copies the sheets into Supabase every few minutes. The dashboard reads only Supabase. Entries made in the dashboard are saved in Supabase first and then written into the sheet within a minute.

Keys are never in the code or on the website. They live only in **GitHub secrets** and **Supabase**.

Time: about 20 minutes, once.

---

## Part 1. Create the Supabase project (5 min)

1. Open https://supabase.com/dashboard and sign in (GitHub sign-in is fine).
2. Click **New project**.
3. Fill in:
   - **Name:** `support-dashboard`
   - **Database password:** click **Generate a password**, then **Copy**. Paste it somewhere safe for now (Notepad). This is secret no. 1.
   - **Region:** Mumbai (ap-south-1) or the closest to you.
4. Click **Create new project** and wait about 2 minutes until it is ready.
5. Look at the address bar. It looks like `https://supabase.com/dashboard/project/abcdefghijklmnopqrst`. The last part (`abcdefghijklmnopqrst`, 20 letters) is your **project ref**. Copy it to Notepad. This is secret no. 2.
   (You can also find it at **Project Settings > General > Project ID**.)

## Part 2. Make a Supabase access token (1 min)

1. Open https://supabase.com/dashboard/account/tokens
2. Click **Generate new token**. Name it `github-deploy`. If it asks for access, give it access to the `support-dashboard` project (all permissions).
3. Click **Generate token**, then **Copy**. It starts with `sbp_`. Paste it in Notepad. This is secret no. 3. Supabase shows it only once.

## Part 3. Put the 3 secrets into GitHub (3 min)

1. Open https://github.com/roshan-054/support-dashboard/settings/secrets/actions
2. Click **New repository secret** and add each one exactly with these names:

| Name | Value |
|---|---|
| `SUPABASE_ACCESS_TOKEN` | the token from Part 2 (`sbp_…`) |
| `SUPABASE_PROJECT_REF` | the 20-letter project ref from Part 1, step 5 |
| `SUPABASE_DB_PASSWORD` | the database password from Part 1, step 3 |

3. Delete the Notepad copy. That's it: nothing else is secret. The login-signing secret is created automatically inside Supabase on the first deploy.

## Part 4. Deploy (5 min, automatic)

1. Open https://github.com/roshan-054/support-dashboard/actions/workflows/deploy.yml
2. Click **Run workflow > Run workflow**.
3. Wait for the three green ticks: **test**, **supabase** (creates the database tables and the server), **pages** (publishes the website). If **supabase** fails with "Add these GitHub secrets", a name in Part 3 is misspelled.
4. Check that **Settings > Pages > Source** is **GitHub Actions** (it already is).

From now on every push to `main` deploys by itself.

## Part 5. First sign-in (1 min)

1. Open https://roshan-054.github.io/support-dashboard/
2. Enter your email and a password (8+ characters). **The first account becomes the admin.**
3. Everyone else: add them in **Settings > Users**. They open the same link and sign in with their email and password. Non-admins see and use every page and filter; only admins see Settings.

## Part 6. Tell the dashboard where your sheets are (2 min)

In **Settings > Main Google Sheets**, paste the link and tab name of:
- Master sheet: tab `shopify_order_report`
- Call sheet: tab `Order_confirmation_call`
- Warehouse sheet: tab `Website`

Click **Save sheet links**. Any other sheet: **Settings > Connected sheets > Connect**.

## Part 7. Turn on the sheet sync (3 min)

The sync script runs as your Google account in **its own Apps Script project**, so it never touches the Shopify scripts in your master sheet.

1. In the dashboard: **Settings > Sheet sync > Create sync key**.
2. Click **Copy sync script** (the link and key are already filled in).
3. Open https://script.google.com/home/projects/create with the Google account that can open your sheets. Click **Untitled project** at the top and name it `Dashboard sync`.
4. In `Code.gs`, select everything (Ctrl+A), paste (Ctrl+V), and save (Ctrl+S).
5. In the bar at the top, choose **setupDashboardSync** in the function list and click **Run**.
6. Google asks for permission: **Review permissions > your account > Advanced > Go to Dashboard sync (unsafe) > Allow**. (It says "unsafe" only because you wrote the script yourself and Google hasn't reviewed it.)
7. The first run copies everything (a few minutes for ~10,000 rows). Back in **Settings**, the script version and the sync table fill in.

**Settings > Automatic sync** sets how often (1, 5, 10, 15 or 30 minutes; 5 is the default). **Sync now** re-sends everything at once.

The script loads its code from this repository, so fixes reach it within about 10 minutes with no re-pasting. That code runs as your Google account, so only trusted people should have push access to the repository. Paste the script again only if you click **Replace sync key**.

---

## If something goes wrong
- **Website says "not connected to its server yet":** Part 4 has not finished green yet.
- **Sync table shows an error for a sheet:** the tab name is wrong, or the Google account running the script can't open that sheet.
- **Nothing syncs:** in Apps Script, open **Executions** (left menu) to see the error, then run `setupDashboardSync` again.
- **Forgot the admin password:** another admin can set a new one in Settings > Users.
