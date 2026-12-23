# Setup, click by click

About 20 minutes, once. You need: a Supabase account (free), a Google account, and Shopify admin access. You don't need any GitHub secrets.

The folder `apps-script` is the older way to run the sync. It switches itself off once Supabase does the work.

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

## 2. Let Google open the sheets for Supabase (10 min)

1. Open https://console.cloud.google.com/projectcreate, name the project `support-dashboard` and click **Create**.
2. Open https://console.cloud.google.com/apis/library/sheets.googleapis.com, check the project at the top, and click **Enable**.
3. Open https://console.cloud.google.com/iam-admin/serviceaccounts, click **Create service account**, name it `support-dashboard`, then **Create and continue** and **Done**. It needs no roles.
4. Open the new account, then **Keys > Add key > Create new key > JSON > Create**. A key file downloads. Keep it private. If key creation is disabled, use a personal Google account for this step.
5. Share every sheet with the account's email (it ends in `iam.gserviceaccount.com`) as **Editor**.

## 3. Set up the database (1 min)

Open **SQL Editor** in Supabase, paste this and click **Run**:

```sql
create extension if not exists http with schema extensions;
do $$ begin
  execute (select content from extensions.http_get('https://raw.githubusercontent.com/roshan-054/support-dashboard/main/supabase/setup.sql'));
end $$;
select count(*) as timers_running from cron.job where active;
```

For a new project, also make your own admin login (use your email; the result shows the password):

```sql
select public.app_add_user('{"email": "you@company.com", "role": "admin", "name": "You"}');
```

## 4. Connect Google and Shopify in the dashboard (3 min)

1. Sign in and open **Settings > Google Sheets**. Paste the links of the two main sheets if they are empty.
2. Under **Google connection**, choose the key file. The page lists which sheets open. Supabase then starts syncing within a minute.
3. Open **Settings > Shopify**, enter the store address and the **Admin API access token** (`shpat_…`) or the **client ID and secret** of a Dev Dashboard app with the **read_orders** scope, and click **Save and test**.

The Google key and the Shopify token are stored in Supabase Vault. They are never in GitHub or in the website. A dashboard admin can run SQL, and so could read them: give the Admin role only to people you trust.

## 5. Add your team

1. Go to **Settings > Users**, type an email, pick a role and click **Add user**. Send the password it shows to that person privately.
2. Go to **Settings > Team link**, click **Copy** and share the link with your team. Each person opens it once, and their browser remembers it after that. The link holds no passwords or secret keys.

Roles: **Admin** sees everything, including Settings. **Customer support**, **Warehouse** and **Viewer** see the reports. The CS and warehouse roles get their own work pages in Phase 2.

---

## Later

- **Code updates** arrive on their own. The website republishes when a change is merged on GitHub, and Supabase fetches new database updates within about 5 minutes.
- **Check the sync:** go to **Settings > Data sync** in the dashboard.
- **Run SQL:** go to **Settings > Database > Run SQL**, as an admin. Every run is logged under "Recent admin actions".
- **GitHub Pages:** in the repository, go to **Settings > Pages**. **Source** must be **GitHub Actions**, which is already set.
