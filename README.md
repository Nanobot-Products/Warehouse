# RackTrack — Warehouse Rack Manager

Custom warehouse inventory & rack location management software built directly from your **rack photo** and **CAD floorplan blueprint**.

## Exact Warehouse Layout (Built-In)

- **8 Rows (`A` to `H`)** with **9 vertical floors** per bay:
  - **Row A & H** (outer single racks): **16 bays** each (`5 + 5 + 6` blocks) → **144 sections** each (`A1–A144`, `H1–H144`)
  - **Rows B, C, F & G** (double back-to-back racks): **15 bays** each (`5 + 5 + 5` blocks) → **135 sections** each
  - **Rows D & E** (center double racks): **13 bays** each (`5 + 5 + 3` blocks) → **117 sections** each
  - **Total Bays:** `118`
  - **Total Rack Sections:** `1,062`
  - **Total L / M / R Bin Locations:** `3,186`
- **Numbering Rule (matching your annotated photo):**
  - Bay 1 starts at bottom `A1`, goes up to `A9`
  - Bay 2 starts from the bottom again to the **left side**: `A10` → `A18`
  - Bay 3: `A19` → `A27` (so `A - A20 - L` is Row A, Bay 3, Floor 2, Left position)
  - Each section is divided into **L** (Left), **M** (Middle), **R** (Right)

## Two Ways to Run

### 1. Cloudflare (Cloud — Workers + D1 SQLite + Static Assets)
Access your warehouse from **any PC, tablet, or phone** on Cloudflare's free tier.
See **[DEPLOY_CLOUDFLARE.md](DEPLOY_CLOUDFLARE.md)** for the full step-by-step guide (`wrangler.jsonc`, `src/worker.js`, `migrations/`).

### 2. Local Offline (Windows PC — Python 3 + SQLite)
Only **Python 3** is required (already installed on your PC). No internet connection or extra packages needed.

1. **Double-click** `Start_Warehouse.bat` — the server starts and opens **http://127.0.0.1:8080** in your browser.
2. *(Or from terminal)*:
   ```powershell
   python server.py
   ```
3. To allow other computers/tablets on your warehouse Wi-Fi to access it:
   ```powershell
   $env:HOST="0.0.0.0"; python server.py
   ```

## Key Features

- **Cascading Filter (`Row → Serial No → L / M / R`)** — on both the Dashboard Quick Finder and the **Find & Filter** tab (e.g. `A → A20 → L`).
- **Visual Rack Elevation View (A–H)** — dark steel uprights, orange beams, wire-mesh shelf styling, `6.5'` cross-aisle breaks, Mezzanine deck divider, and Right-to-Left numbering matching your photo. Click any `L`, `M`, or `R` slot to inspect or edit.
- **Top-Down Warehouse Floorplan Map** — exact `62' × 210.5'` layout including the Panel Room, aisles, and 9-floor cross-section with a live occupancy heatmap. Click any bay to jump straight into its rack elevation.
- **Multiple Items per Bin + Full Audit Trail** — Stock In, Stock Out, Move between any two `Row - Serial - L/M/R` slots, Edit, Delete, Block/Unblock slots, low-stock alerts, and full movement history.
- **Offline Printable Barcode Labels** — Code 39 labels (e.g. `A - A20 - L`) ready to print and stick onto the orange beams.
- **Excel/CSV Import & Export + SQLite Backup** — all data lives safely in `data/warehouse.db`. Export full inventory, empty bins, or movement logs as Excel-ready CSV files, or bulk-import existing sheets.
- **Configurable Mezzanine Split** — change which floor begins the Mezzanine level (default: Floors 1–5 Ground, Floors 6–9 Mezzanine) and numbering direction anytime in Settings.
