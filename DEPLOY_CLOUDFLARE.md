# Deploying RackTrack on Cloudflare (Workers + D1 + Static Assets)

This project is pre-configured for **Cloudflare Workers** with:
- **Workers Static Assets** (`./static`) — serves the UI from Cloudflare's edge CDN worldwide (free, instant).
- **Cloudflare D1 (Serverless SQLite)** (`DB` binding) — stores all **3,186 rack bins**, items, settings, and movement logs permanently.
- **Zero npm dependencies** in the Worker (`src/worker.js`) — tiny bundle, cold starts in milliseconds.

---

## Option 0: Deploy via GitHub → Cloudflare Dashboard (No Node.js Needed on Your PC!)

### Step 1 — Upload the project to GitHub
1. Create a **new Private repository** on GitHub (e.g. `racktrack-warehouse`).
   *(Keep it **Private** since it holds your warehouse structure/app.)*
2. Upload the project files from `C:\Users\vikas\.gemini\antigravity\scratch\warehouse-rack-manager`:
   - `wrangler.jsonc`
   - `package.json`
   - `.gitignore`
   - `src/` (`worker.js`)
   - `static/` (`index.html`, `styles.css`, `app.js`, `rack_view.js`, `floorplan.js`)
   - `migrations/` (`0001_schema.sql`, `0002_seed_locations.sql`)
   - `README.md`, `DEPLOY_CLOUDFLARE.md`
   *(Skip `data/` and `__pycache__/` if uploading manually — `.gitignore` skips them automatically with Git.)*

### Step 2 — Create your D1 Database in Cloudflare Dashboard
1. Log in to **https://dash.cloudflare.com/**
2. Go to **Storage & Databases → D1 SQL Database → Create**
3. Name it **`racktrack-warehouse-db`** → click **Create**
4. Copy the **Database ID** shown on the overview page
5. In your GitHub repo, open `wrangler.jsonc` and replace `REPLACE_WITH_YOUR_D1_DATABASE_ID` with your actual Database ID, then **Commit changes**.
   *(You don't even have to run SQL migrations manually — the Worker automatically creates all tables and seeds all 3,186 bins on its very first request! Or, if you want to seed immediately, paste `0001_schema.sql` then `0002_seed_locations.sql` in the D1 Console tab.)*

### Step 3 — Connect GitHub Repo to Cloudflare Workers
1. In Cloudflare Dashboard, go to **Compute (Workers) → Workers & Pages → Create**
2. Choose **Import a repository** → select your GitHub repo `racktrack-warehouse`
3. Keep the defaults:
   - **Build command:** *(leave empty)*
   - **Deploy command:** `npx wrangler deploy`
4. Click **Save and Deploy** — Cloudflare builds and gives you a live URL:
   `https://racktrack-warehouse.<your-subdomain>.workers.dev`
5. Every time you push updates to GitHub, Cloudflare automatically redeploys!

### Step 4 — (Recommended) Protect Your App
In Cloudflare Dashboard → your Worker → **Settings → Variables and Secrets → Add Secret**:
- `APP_USERNAME` (e.g. `admin`)
- `APP_PASSWORD` (strong password)

*(For full Google/Email OTP login protecting the HTML page as well, enable **Zero Trust → Access → Applications** on your Worker domain — free up to 50 users.)*

---

## Option 1: Deploy via Wrangler CLI (Recommended — ~3 minutes)

### Prerequisite
Install **Node.js LTS** (from https://nodejs.org/) if you haven't already.

### Step 1 — Log in to Cloudflare
Open PowerShell inside this project folder (`C:\Users\vikas\.gemini\antigravity\scratch\warehouse-rack-manager`) and run:
```powershell
npm install
npx wrangler login
```

### Step 2 — Create your D1 SQLite Database
```powershell
npx wrangler d1 create racktrack-warehouse-db
```
Copy the `database_id` printed in the terminal and paste it into `wrangler.jsonc`:
```jsonc
"database_id": "YOUR_ACTUAL_DATABASE_ID"
```

### Step 3 — Apply Schema & Seed All 3,186 Bins
```powershell
npm run db:migrate:remote
```
*(Even if you skip this step, the Worker automatically creates tables and seeds all 3,186 bins on its very first API request.)*

### Step 4 — (Recommended) Protect Your Warehouse App
Pick **one** of these two options so only your team can view/edit stock:

- **Option A — Simple Password (built in):**
  ```powershell
  npx wrangler secret put APP_USERNAME   # e.g. admin
  npx wrangler secret put APP_PASSWORD   # choose a strong password
  ```
- **Option B — Cloudflare Zero Trust Access (Free up to 50 users):**
  In the Cloudflare Dashboard → **Zero Trust → Access → Applications**, protect your `*.workers.dev` or custom domain with Google or email one-time PIN login.

### Step 5 — Deploy Live!
```powershell
npm run deploy
```
Wrangler will print your live URL, e.g.:
```
https://racktrack-warehouse.<your-subdomain>.workers.dev
```
Open it from any warehouse PC, tablet, or phone!

---

## Option 2: Test Locally on Cloudflare Miniflare Runtime
```powershell
npm run db:migrate:local
npm run dev
```
Then open `http://localhost:8787`.

---

## Backups & Data Management
- **In-app backups:** Go to **Labels / Import / Settings → Backup Full Database (D1 JSON)** to download everything (`settings`, `location_flags`, `inventory_items`, `movements`).
- **Full SQL dump from CLI:**
  ```powershell
  npm run db:backup
  ```
- **CSV / Excel:** Download full inventory, empty bins, or movement logs anytime directly from the app.

---

## Free-Tier Notes
Cloudflare's free plan comfortably handles a typical warehouse team (100,000 Worker requests/day, unlimited Static Asset CDN requests via `run_worker_first: ["/api/*"]`, and 5 GB D1 storage with 5 million reads/day).
