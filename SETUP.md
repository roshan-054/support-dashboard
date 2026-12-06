# Setup guide (about 15 minutes)

You need: the Google account that can open your order sheets, and the GitHub account `roshan-054`.
There are **no keys, secrets or passwords to copy into GitHub**. The only thing you copy is the web app link in step 9 (a normal link, not a secret).

The server is its **own Apps Script project**, separate from the scripts in the master sheet, so it cannot clash with the scripts that fetch Shopify orders.

---

## Part A. GitHub (the dashboard pages)

**1. Turn on GitHub Pages**
1. Open https://github.com/roshan-054/support-dashboard/settings/pages
2. Under **Build and deployment > Source**, pick **GitHub Actions**. (Nothing else to fill in.)

**2. Publish the pages**
1. Open https://github.com/roshan-054/support-dashboard/actions
2. Click **Deploy dashboard** on the left, then **Run workflow > Run workflow**.
3. Wait for the green tick (about 2 minutes). The dashboard is now at **https://roshan-054.github.io/support-dashboard/**
   It will say it is not connected to its server yet. That is the next part.

> The repository must stay **public**: the server downloads its updates from it, and free GitHub Pages needs it. Nothing secret is in it.

---

## Part B. Google Apps Script (the server)

Do all of this signed in to the Google account that can open the master, call and warehouse sheets.

**3. Allow scripts to update themselves (one switch)**
1. Open https://script.google.com/home/usersettings
2. Set **Google Apps Script API** to **On**.

**4. Create the project**
1. Open https://script.google.com and click **New project** (top left).
2. Click **Untitled project** at the top and rename it to `Support Dashboard server`.

**5. Show the settings file**
1. Click the **gear icon (Project Settings)** on the left.
2. Tick **Show "appsscript.json" manifest file in editor**.
3. Click the **< > (Editor)** icon on the left to go back.

**6. Paste the settings file**
1. Open https://raw.githubusercontent.com/roshan-054/support-dashboard/main/apps-script/appsscript.json, select all (Ctrl+A) and copy (Ctrl+C).
2. In the editor click **appsscript.json** on the left, select everything in it, and paste over it.
3. Press **Ctrl+S** to save.

**7. Paste the server code**
1. Open https://raw.githubusercontent.com/roshan-054/support-dashboard/main/apps-script/Code.gs, select all and copy.
2. In the editor click **Code.gs**, select everything (the empty `myFunction`), and paste over it.
3. Press **Ctrl+S**.

**8. Run setup once**
1. In the toolbar, in the function dropdown (next to **Debug**), pick **setup**, then click **Run**.
2. Google asks for permission: **Review permissions** > pick your account > **Advanced** > **Go to Support Dashboard server (unsafe)** > **Allow**.
   ("Unsafe" only means Google has not reviewed your own script. It asks for: your spreadsheets, connecting to GitHub for updates, and managing its own triggers and deployments.)
3. When it finishes, the **Execution log** at the bottom shows:
   - `Data spreadsheet: https://docs.google.com/...`: a new sheet named "Support Dashboard data" (users, settings, change history). Leave it alone.
   - `Automatic updates from GitHub: every hour.`
4. Pick **authorize** in the dropdown and click **Run**. The log should say `Self-update is ready.` If it mentions the Apps Script API, redo step 3, wait 2 minutes and run it again.

**9. Publish it as a web app**
1. Click **Deploy** (top right) > **New deployment**.
2. Click the **gear** next to "Select type" > **Web app**.
3. Description: `Dashboard server`. **Execute as: Me**. **Who has access: Anyone**.
   ("Anyone" lets the dashboard page reach it. Every request still needs a dashboard login, except the sign-in itself.)
4. Click **Deploy** (allow access again if asked).
5. Copy the **Web app URL**. It looks like `https://script.google.com/macros/s/AKfy.../exec`.

> Do this **New deployment** only once. Later updates move this same deployment to the new code, so the link never changes.

---

## Part C. Connect and set up the dashboard

**10. Connect the pages to the server**
1. Open https://roshan-054.github.io/support-dashboard/
2. Paste the web app link from step 9 and click **Connect**.

**11. Create your admin account**
Enter your email and a password (8+ characters) and click **Create admin and sign in**. The first account made on a new dashboard becomes the admin, like VMS, so do this right after step 10.

**12. Paste your sheet links**
Go to **Settings > Main Google Sheets** and fill in:

| Field | Link | Tab name |
|---|---|---|
| Master sheet (Shopify orders) | the "Call Master Report" sheet | `shopify_order_report` (the tab with one row per Shopify line item, header `Name` in row 1) |
| Call sheet | the "Support call 2026" sheet | `Order_confirmation_call` |
| Warehouse sheet | the "Orders Packed by details 2026" sheet | `Website` |

Copy each link from the browser's address bar. Click **Save sheet links**. The Overview, Calls and Warehouse pages now show data.
If a page says it **can't open** a sheet, share that sheet with the Google account from Part B (Editor, so the dashboard can write calls and warehouse updates).

**13. Add your team**
1. **Settings > Users and permissions > Add a user**: name, email, password, role (Support / calling, Warehouse, Manager, View only).
2. Copy **Settings > Server > Link for your team** and send it with their email and password. Opening that link once connects their browser to the server.

**14. Other sheets (optional)**
**Settings > Connected sheets**: paste any Google Sheet link and tab name, then choose which column is the order ID, phone, date and so on, which columns to show, whether to block repeated order IDs or phones, and whether your team can add rows from the dashboard.

**Optional: skip the "paste the link" step for everyone.** On GitHub open **Settings > Secrets and variables > Actions > Variables tab > New repository variable**, name `VITE_API_URL`, value = the web app link, then re-run the workflow (step 2). This is a variable, not a secret: the link is not a key.

---

## Updates

- **Automatic:** every hour the server checks GitHub and installs a new `Code.gs` if there is one. **Settings > Server** shows the running version and the last check.
- **Right away:** **Settings > Update backend now**.
- **Pages:** published automatically on every push to `main`.

**Updating by hand** (only if Settings says the new version needs extra Google permissions):
1. Repeat steps 6 and 7 with the new files, and save.
2. Run **authorize** and allow access.
3. **Deploy > Manage deployments** > pencil icon on the existing deployment > **Version: New version** > **Deploy**. (Not "New deployment", which would change the link.)

## Troubleshooting

| Message | Fix |
|---|---|
| Could not reach the server | Step 9: "Who has access" must be **Anyone**. Check the link ends in `/exec`. |
| Can't open the ... sheet | Share that sheet with the Google account from Part B, or fix the link in Settings. |
| Tab "..." not found | Fix the tab name in Settings (exactly as at the bottom of the sheet). |
| The script does not have permission / Apps Script API | Do step 3, wait 2 minutes, run **authorize** again. |
| Found 2 web app deployments | **Deploy > Manage deployments**: archive every deployment except the one whose link the dashboard uses. |
| Locked out of the admin account | Open the "Support Dashboard data" sheet, tab **Users**, delete all rows below the header, then sign in on the dashboard again: the first account becomes admin. |

## Automatic sync (speed)

**Settings > Automatic sync to the dashboard database** copies all your data every few minutes (1, 5, 10, 15 or 30; 5 by default) from the Google Sheets into the "Support Dashboard data" sheet: **Orders (live copy)**, **Calls (live copy)**, **Warehouse (live copy)** and one "(live copy)" tab per connected sheet, with clean order IDs, phones and dates. Pages read this copy, so they open in about a second. Calls and warehouse updates made in the dashboard show at once; new Shopify orders and edits made directly in the sheets show at the next sync, or right away with **Sync now** (Overview or Settings). The table under it shows rows copied and any problem per sheet.

A free Gmail account gets about 90 minutes of automatic runs a day, so pick 5 or 10 minutes there; Google Workspace accounts can use 1 minute.
