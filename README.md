# Nanobot Warehouse Rack Manager

A lightweight static warehouse-location register for Nanobot's eight rack rows (A–H).

## Warehouse location format

Each storage position is identified by:

1. **Rack row:** A, B, C, D, E, F, G or H.
2. **Section:** a positive serial number (1, 2, 3 … 18, 19, 20 and onward). The app displays the row letter with the number, for example `A20`.
3. **Position:** `L` (Left), `M` (Middle) or `R` (Right).

Example: `A – A20 – L` means Row A, Section A20, Left position.

The section number is flexible, so you can enter A1, A18, A20 and future sections without changing the app.

## Features

- Add, edit and delete material records.
- Select/filter in the order rack row → section number → L/M/R position.
- Search material name, item code, category and remarks.
- Dashboard counts for records, occupied locations, total quantity and rows used.
- CSV export for Excel and CSV import for bulk entry.
- Responsive desktop, tablet and mobile layout.
- No build tools, package installation, API key or `wrangler` command required.

## Run locally

Open `index.html` in a modern browser.

## Deploy on Cloudflare Pages using GitHub

**Important:** This is a static website. Create a **Cloudflare Pages** project, not a Workers project. Do not use the Worker deploy command `npx wrangler deploy`.

1. Push the contents of this folder to the root of a GitHub repository (for example, `Nanobot-Products/Warehouse`).
2. In Cloudflare, open **Workers & Pages**.
3. Choose **Create application** → **Pages** → **Connect to Git** (wording may appear as “Import an existing Git repository”).
4. Authorize Cloudflare in GitHub and grant access to the repository you are deploying.
5. Select the repository and production branch (normally `main`).
6. Set the build configuration as follows:

   | Cloudflare setting | Value |
   |---|---|
   | Framework preset | None |
   | Build command | Leave empty (no build command) |
   | Build output directory | `.` |
   | Root directory (advanced) | `/` or leave at repository root |

7. Click **Save and Deploy**.

Cloudflare Pages should publish the site at a `*.pages.dev` address.

### If the existing deployment says “npx wrangler deploy”

That configuration is for a Worker deployment, not this static Pages site. Create a Pages project using the steps above. Do not try to fix a repository-cloning error by changing the website's JavaScript or CSS; cloning happens before the build starts.

### If Cloudflare cannot fetch the GitHub repository

- In GitHub, open **Settings → Applications → Installed GitHub Apps**.
- Find **Cloudflare Workers and Pages** and open **Configure**.
- Make sure the exact repository is included in the app's repository access.
- In Cloudflare, reconnect/re-authorize the GitHub account if the repository is still not listed.
- Confirm that the repository exists and the selected branch (for example `main`) is present.

## CSV format

CSV import supports these headings (case-insensitive):

`Material name, Item code, Quantity, Unit, Category, Rack row, Section number, Position, Remarks`

Required fields are material name, quantity, rack row, section number and position. Valid rack rows are A–H; valid positions are L, M and R.

## Data-storage limitation

This starter version stores records in browser local storage. Data is available only in the browser/device where it was entered; it does not synchronize between multiple users or computers. Export regular CSV backups.

For a shared warehouse system across Basni and Boranada, connect the app to a central database and add user authentication before treating it as the official inventory record.
