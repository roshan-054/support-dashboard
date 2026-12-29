# Support Dashboard

Order status dashboard for customer support and the warehouse. It shows Prepaid and COD orders, whether each one is processed, the CS confirmation calls, orders under review, and logistic partner RTO, all filtered by date range.

**Live:** https://roshan-054.github.io/support-dashboard/ (open it with the team link from Settings)
**First time?** Follow [SETUP.md](SETUP.md).

## How it fits together

```
Google Sheets (calls, warehouse, RTO, more) ◀─▶ Supabase (Postgres, with timers) ◀─▶ Dashboard (GitHub Pages)
Shopify orders (Admin API) ───────────────────▶        ▲
                                                       └── database updates from this repo (main branch)
```

| Part | Where | What it does |
|---|---|---|
| `web/` | GitHub Pages | The dashboard. It reads Supabase directly after sign-in. One database call per date range, about 30 ms for a month. |
| `supabase/migrations/` | Supabase | Tables, row level security, and the `dashboard(from, to)` function that computes every number. New files listed in `index.json` are applied automatically, once, in order. |
| Timers in Supabase (`pg_cron`) | Supabase | `sheets_pull` every minute, `sheets_push` every 10 seconds, `shopify_sync_orders` every minute, `app_update` every 5 minutes. `app_action()` answers Settings and the order pop-up. |
| `supabase/setup.sql` | Pasted once in the SQL Editor | Applies missing database updates; the last ones set the timers. |
| `apps-script/` | The older sync | Switches itself off once Supabase runs the sync. |

## Keys and privacy

- No secrets are in this repository, in the website, or in GitHub settings.
- The Google service account key and the Shopify token live only in Supabase Vault. An admin can run SQL, and so could read them: give the Admin role only to people you trust.
- The team link holds the Supabase address, the publishable key (Supabase designed it to be public) and the Apps Script web app link. Without a staff login, the database returns nothing: every table has row level security that requires an active row in `staff`.
- Customer names, phones and emails from the sheets are **not** copied. Customer details from Shopify are copied only if you tick the box in Settings (needed for Phase 2).
- Admin actions (run SQL, users, settings) go through `app_action()`, which checks the person's login and admin role on every call and logs each action in `admin_log`.
- Supabase runs the database updates on this repo's `main` branch by itself. **Give push access to this repository only to people you trust.**

## What the numbers mean

The orders come from Shopify: every order, its date in India time, and its type. COD means the payment gateway or a tag says COD. Everything else is Prepaid. All three sources are joined on the order number, so `#OD-11409`, `OD-11409` and `11409` are the same order.

| Number | Definition |
|---|---|
| Order count | Shopify orders with an order date in the range |
| Processed / Not processed | The order is in the warehouse sheet (Website tab) with an Order Process Status or a Logistic Partner |
| POP / PNP | Prepaid processed / Prepaid not processed |
| COD processed / CODNP | COD processed / COD not processed |
| CS action | The **latest** row for the order in Order_confirmation_call: Processed, Cancel (any "cancel"), Under Review, or the text as written |
| Under review, Order processed (CS), Order cancel (CS) | Orders in the range by their latest CS action |
| Call done on order date | Orders in the range that have at least one call |
| Call done on calling date | Call rows with a Calling_Date in the range |
| Logistic partner: orders processed | Warehouse rows processed in the range (by Processed Date), one per order |
| RTO / RTO % | Those orders that appear on the RTO Calls tab with an RTO status ("RTO In Transit", "RTO Delivered"…) |

## Phase 2 (planned, schema ready)

CS works COD orders inside the dashboard. They call the customer and mark the order processed, cancelled or under review. The warehouse then sees the processed orders and marks them packed and shipped. The `orders` table already has `cs_status`, `cs_by`, `cs_at`, `wh_status`, `wh_by`, `wh_at`, `logistic_partner` and `awb`. `order_events` keeps every action, and `staff.role` (`cs`, `warehouse`) controls who can do what. The Shopify sync never overwrites these columns.

## Changing the code

- Dashboard: `web/src`. Run `npm run dev`, then open it with a `#connect=` team link.
- Sync and admin actions: `apps-script/app.js`. Pure helpers are tested in `apps-script/test`.
- Database: add a new file to `supabase/migrations/` (never edit an applied one), and add its name to `supabase/migrations/index.json`.
- Checks: `npm test` and `npm run build`.

## Cloudflare

Cloudflare Workers also serves the app, from the same `main` branch. `wrangler.jsonc` holds the settings and the build command, and the project name in Cloudflare must be the `name` in it.
