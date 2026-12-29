# Ads Manager Dashboard

A lightweight, password-protected analytics dashboard built for **Cloudflare Pages + Pages Functions** that unifies:

1. **Meta Marketing API** — auto-discovers all campaigns with spend, impressions, reach, link clicks, CTR, CPC, CPM, Meta-reported purchases, daily trends, and ad-set/ad drill-downs.
2. **Payment Gateway Orders (Cashfree PG API)** — reads real paid orders and abandoned checkouts via `/pg/recon` + `/pg/orders/{order_id}`, calculates **Net Profit** and **True ROAS** (`Real Revenue / Ad Spend`), and derives privacy-safe device/source badges from `order_tags`.

> **Public Repo Safety:** This repository contains **zero** hardcoded tokens, account IDs, emails, passwords, or store-specific data. All secrets and identifiers are configured exclusively as Cloudflare Pages environment variables.

## Architecture

```
├── index.html                  # Single-page UI (login gate, KPIs, charts, tables)
├── styles.css                  # Swiss-editorial dark/light responsive theme
├── app.js                      # State, auth, IST date filters, SVG charts, tables
├── _headers                    # Security headers & no-store on /api/*
├── robots.txt                  # Disallow all crawlers
└── functions/
    ├── _middleware.js          # Signed HttpOnly session gate for all /api/* routes
    └── api/
        ├── auth.js             # GET (status) / POST (login) / DELETE (logout)
        ├── overview.js         # Combined Meta + Cashfree KPIs, trends & attribution
        ├── campaigns.js        # Live Meta campaigns + optional ad-set/ad drill-down
        └── orders.js           # Cashfree /pg/recon + enriched order_tags
```

## Cloudflare Pages Environment Variables

Configure these under **Cloudflare Dashboard → Pages → Your Project → Settings → Variables and Secrets → Production** (and Preview if needed):

| Variable | Type | Required | Description |
|---|---|---|---|
| `DASHBOARD_PASSWORD` | Secret | Yes | Password required to unlock the dashboard and `/api/*` endpoints |
| `SESSION_SECRET` | Secret | Yes | Random 32+ character string used to HMAC-SHA256 sign session cookies |
| `META_ADS_TOKEN` | Secret | Yes | Meta Marketing API System User token with `ads_read` permission |
| `META_AD_ACCOUNT_ID` | Text | Yes | Meta Ad Account ID (format: `act_1234567890`) |
| `CASHFREE_APP_ID` | Text | Yes | Cashfree PG App ID |
| `CASHFREE_SECRET_KEY` | Secret | Yes | Cashfree PG Secret Key |
| `CASHFREE_ENV` | Text | No | `production` (default) or `sandbox` |
| `META_API_VERSION` | Text | No | Graph API version (default: `v21.0`) |
| `CASHFREE_API_VERSION` | Text | No | Cashfree API version (default: `2026-01-01`) |
| `DASHBOARD_TITLE` | Text | No | Display title shown in the UI (default: `Ads Manager Dashboard`) |
| `PRODUCT_MAP_JSON` | Text | No | Optional JSON map of product IDs to friendly display names, e.g. `{"prod-a":"Starter Pack"}` |
| `CURRENCY_SYMBOL` | Text | No | Display currency symbol (default: `₹`) |

## Deploying on Cloudflare Pages

1. Create a new **Cloudflare Pages** project connected to this repository.
2. Leave the **Build command** empty and set **Build output directory** to `/`.
3. Add the environment variables above (marking secrets as **Encrypted / Secret**).
4. Deploy. All API calls run server-side inside Cloudflare Pages Functions after verifying the signed `HttpOnly`, `Secure`, `SameSite=Strict` session cookie.

## Local Development

Create a `.dev.vars` file (already gitignored) with the variables above and run:

```bash
npx wrangler pages dev .
```

## Features

- **IST (`+05:30`) date boundaries:** `Today`, `Yesterday`, `7D`, `30D`, and `Custom` range.
- **Zero-dependency charts:** crisp inline SVG dual Revenue vs. Ad Spend chart, cumulative profit curve, product breakdown bars, and device/source split.
- **Reality Check banner:** compares real Cashfree paid orders against Meta-reported purchases.
- **Campaign drill-down:** click any campaign row to inspect ad sets and ads.
- **Privacy-first orders view:** never displays raw buyer IP addresses, emails, phone numbers, or full `_fbc` click tokens — only derived badges (e.g. `Meta Ad`, `iPhone (iOS)`, `Instagram In-App`).
