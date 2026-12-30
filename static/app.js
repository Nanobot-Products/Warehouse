/**
 * Warehouse Rack Manager — Frontend Application Controller
 * Zero external dependencies. Works completely offline.
 */
(function () {
  "use strict";

  const STATE = {
    view: "dashboard",
    overview: null,
    rows: [],
    settings: { warehouse_name: "Main Warehouse", mezzanine_start_floor: 6, default_unit: "pcs", numbering_direction: "rtl" },
    serialsCache: {},

    // Lookup / Filter view state (ABCD -> Serial -> LMR)
    lookup: {
      row: "ALL",
      serial: "ALL",
      position: "ALL",
      floor: "all",
      status: "all",
      category: "ALL",
      q: "",
      page: 1,
      limit: 60,
    },

    // Rack elevation view state
    rack: {
      row: "A",
      blockFilter: "all",
      highlightBay: null,
      highlightSerial: null,
      searchTerm: "",
    },

    // Currently open drawer location
    drawerLocationCode: null,
    categories: [],
  };

  // ---------- Helpers ----------
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

  function esc(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function fmt(n) {
    const num = Number(n || 0);
    if (Math.abs(num - Math.round(num)) < 1e-6) return String(Math.round(num));
    return num.toFixed(2).replace(/\.?0+$/, "");
  }

  function toast(msg, type = "ok") {
    const box = $("#toast-container");
    const el = document.createElement("div");
    el.className = `toast ${type === "error" ? "error" : type === "warn" ? "warn" : ""}`;
    el.textContent = msg;
    box.appendChild(el);
    setTimeout(() => {
      el.style.opacity = "0";
      el.style.transition = "opacity 0.25s";
      setTimeout(() => el.remove(), 260);
    }, 3200);
  }

  async function api(url, opts = {}) {
    const res = await fetch(url, {
      headers: { "Content-Type": "application/json", ...(opts.headers || {}) },
      ...opts,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
    return data;
  }

  async function getSerials(rowCode) {
    if (!rowCode || rowCode === "ALL") return [];
    const res = await api(`/api/rows/${encodeURIComponent(rowCode)}/serials`);
    STATE.serialsCache[rowCode] = res.serials || [];
    return STATE.serialsCache[rowCode];
  }

  // ---------- Offline Code 39 Barcode SVG Generator ----------
  const CODE39 = {
    "0":"nnnwwnwnn","1":"wnnwnnnnw","2":"nnwwnnnnw","3":"wnwwnnnnn","4":"nnnwwnnnw",
    "5":"wnnwwnnnn","6":"nnwwwnnnn","7":"nnnwnnwnw","8":"wnnwnnwnn","9":"nnwwnnwnn",
    "A":"wnnnnwnnw","B":"nnwnnwnnw","C":"wnwnnwnnn","D":"nnnnwwnnw","E":"wnnnwwnnn",
    "F":"nnwnwwnnn","G":"nnnnnwwnw","H":"wnnnnwwnn","I":"nnwnnwwnn","J":"nnnnwwwnn",
    "K":"wnnnnnnww","L":"nnwnnnnww","M":"wnwnnnnwn","N":"nnnnwnnww","O":"wnnnwnnwn",
    "P":"nnwnwnnwn","Q":"nnnnnnwww","R":"wnnnnnwwn","S":"nnwnnnwwn","T":"nnnnwnwwn",
    "U":"wwnnnnnnw","V":"nwwnnnnnw","W":"wwwnnnnnn","X":"nwnnwnnnw","Y":"wwnnwnnnn",
    "Z":"nwwnwnnnn","-":"nwnnnnwnw",".":"wwnnnnwnn"," ":"nwwnnnwnn","*":"nwnnwnwnn",
  };

  function makeBarcodeSvg(rawText, height = 42) {
    const clean = `*${rawText.toUpperCase().replace(/[^A-Z0-9\-. ]/g, "")}*`;
    const narrow = 1.6, wide = 3.8, gap = 1.6;
    let x = 4;
    let bars = [];
    for (const ch of clean) {
      const pat = CODE39[ch];
      if (!pat) continue;
      for (let i = 0; i < 9; i++) {
        const w = pat[i] === "w" ? wide : narrow;
        if (i % 2 === 0) bars.push(`<rect x="${x.toFixed(1)}" y="0" width="${w.toFixed(1)}" height="${height}" fill="#000"/>`);
        x += w;
      }
      x += gap;
    }
    const totalW = Math.ceil(x + 4);
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${totalW} ${height}" width="${totalW}" height="${height}">${bars.join("")}</svg>`;
  }

  function printLabelsForLocations(locations) {
    const area = $("#print-area");
    area.classList.remove("print-slip-mode");
    area.innerHTML = locations
      .map(
        (l) => `
      <div class="label-card">
        <div class="lc-row">ROW ${esc(l.row_code)} · ${l.floor_no >= STATE.settings.mezzanine_start_floor ? "MEZZANINE" : "GROUND"} F${l.floor_no}</div>
        <div class="lc-code">${esc(l.location_code)}</div>
        ${makeBarcodeSvg(l.location_code.replace(/\s+/g, ""), 40)}
        <div class="lc-sub">Bay ${l.bay_no} · Section ${esc(l.section_code)} · Pos ${esc(l.position)}</div>
      </div>`
      )
      .join("");
    setTimeout(() => window.print(), 100);
  }

  function ageBadge(days) {
    const d = Number(days || 0);
    if (d <= 0) return `<span class="badge badge-green">Today</span>`;
    if (d < 30) return `<span class="badge badge-blue">${d}d old</span>`;
    if (d < 60) return `<span class="badge badge-amber">${d}d old</span>`;
    return `<span class="badge badge-red">${d}d old</span>`;
  }

  function todayDateStr() {
    const d = new Date();
    const pad = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  }

  function printFifoPickSlip(dispatchResult) {
    const area = $("#print-area");
    const cur = dispatchResult.currency_symbol || STATE.settings.currency_symbol || "₹";
    const modeLabel = (dispatchResult.rotation_policy || "fifo").toUpperCase();
    area.classList.add("print-slip-mode");
    area.innerHTML = `
      <div class="fifo-slip-card">
        <div style="display:flex;justify-content:space-between;align-items:flex-start;border-bottom:2px solid #0f172a;padding-bottom:10px;margin-bottom:12px">
          <div>
            <div style="font-size:11px;font-weight:800;color:#ea580c;letter-spacing:.6px">${modeLabel} PICK SLIP — ${modeLabel === "FEFO" ? "FIRST EXPIRED, FIRST OUT" : "FIRST IN, FIRST OUT"}</div>
            <h2 style="margin:2px 0;font-size:20px">${esc(dispatchResult.item_name)} ${dispatchResult.sku ? `(${esc(dispatchResult.sku)})` : ""}</h2>
            <div style="font-size:12px;color:#475569">
              Dispatched: <strong>${fmt(dispatchResult.dispatched_qty)} ${esc(dispatchResult.unit)}</strong>
              ${dispatchResult.dispatch_cost > 0 ? ` · Value (COGS): <strong>${esc(cur)}${fmt(dispatchResult.dispatch_cost)}</strong>` : ""}
              · Ref: <strong>${esc(dispatchResult.reference)}</strong>
            </div>
          </div>
          <div style="text-align:right;font-size:12px">
            <div><strong>${esc(dispatchResult.dispatched_at)}</strong></div>
            <div>Operator: ${esc(dispatchResult.operator || "—")}</div>
          </div>
        </div>
        <table class="data-table" style="font-size:12px">
          <thead><tr><th>Pick #</th><th>Rack Location &amp; Barcode</th><th>Batch / Received</th><th>Age</th><th>Pick Qty</th><th>Left in Bin</th><th>Done</th></tr></thead>
          <tbody>
            ${dispatchResult.picks.map((p, idx) => `
              <tr>
                <td><strong>#${idx + 1}</strong></td>
                <td>
                  <div style="font-family:monospace;font-weight:900;font-size:13px">${esc(p.location_code)}</div>
                  <div style="margin-top:2px">${makeBarcodeSvg(p.location_code.replace(/\s+/g, ""), 24)}</div>
                </td>
                <td><strong>${esc(p.batch_no || "—")}</strong><div style="font-size:11px;color:#475569">${esc(p.received_date)}${p.expiry_date ? ` · Exp: ${esc(p.expiry_date)}` : ""}</div></td>
                <td>${p.age_days}d</td>
                <td><strong>${fmt(p.pick_qty)} ${esc(p.unit)}</strong>${p.unit_cost > 0 ? `<div style="font-size:10.5px;color:#475569">${esc(cur)}${fmt(p.pick_cost)}</div>` : ""}</td>
                <td>${fmt(p.remaining_after)} ${p.empties_bin ? "<strong>(EMPTY)</strong>" : ""}</td>
                <td style="font-size:18px;text-align:center">☐</td>
              </tr>`).join("")}
          </tbody>
        </table>
      </div>
    `;
    setTimeout(() => window.print(), 100);
  }

  // ---------- Navigation ----------
  const VIEW_TITLES = {
    dashboard: ["Warehouse Dashboard", "8 rows (A–H) · Mezzanine racking · 1,062 sections · 3,186 L/M/R bins"],
    lookup: ["Find & Filter Inventory", "Filter by Row (A–H) → Serial No (e.g. A20) → Position (L / M / R)"],
    rack: ["Visual Rack Elevation (A–H)", "Front rack view matching your warehouse layout — click any L / M / R slot"],
    floorplan: ["Warehouse Floorplan Map", "Exact 62' × 210.5' blueprint with live bay occupancy heatmap"],
    catalog: ["Items Catalog (FIFO Order)", "Consolidated stock totals sorted oldest batch first across all rows"],
    fifo: ["FIFO Stock Dispatch", "First-In, First-Out picker — automatically pulls from oldest received bins first"],
    movements: ["Movement Log", "Audit trail for Stock In, Stock Out, Moves, Adjustments & Imports"],
    tools: ["Labels, Import / Export & Settings", "Print barcode labels, bulk CSV upload, database backup & mezzanine config"],
  };

  async function switchView(viewName, extra = {}) {
    STATE.view = viewName;
    $$(".nav-item").forEach((b) => b.classList.toggle("active", b.dataset.view === viewName));
    $$(".view").forEach((v) => v.classList.toggle("active", v.id === `view-${viewName}`));
    const [title, sub] = VIEW_TITLES[viewName] || ["RackTrack", ""];
    $("#page-title").textContent = title;
    $("#page-subtitle").textContent = sub;
    $("#sidebar").classList.remove("open");

    if (viewName === "dashboard") await renderDashboard();
    else if (viewName === "lookup") await renderLookup(extra);
    else if (viewName === "rack") await renderRackView(extra);
    else if (viewName === "floorplan") await renderFloorplanView();
    else if (viewName === "catalog") await renderCatalog();
    else if (viewName === "fifo") await renderFifoView(extra);
    else if (viewName === "movements") await renderMovements();
    else if (viewName === "tools") await renderTools();
  }

  async function refreshCurrentView() {
    const ov = await api("/api/overview");
    STATE.overview = ov;
    STATE.runtime = ov.runtime || "local";
    STATE.rows = ov.rows;
    STATE.settings = ov.settings;
    STATE.categories = ov.categories.map((c) => c.category).filter((c) => c !== "Uncategorized");
    $("#sidebar-warehouse-sub").textContent = `${STATE.settings.warehouse_name.slice(0, 22)}`;

    if (STATE.view === "dashboard") await renderDashboard();
    else if (STATE.view === "lookup") await loadLookupResults();
    else if (STATE.view === "rack") await loadRackData();
    else if (STATE.view === "floorplan") await renderFloorplanView();
    else if (STATE.view === "catalog") await renderCatalog();
    else if (STATE.view === "fifo") await renderFifoView();
    else if (STATE.view === "movements") await renderMovements();
  }

  // ---------- Action Badge Helper ----------
  function actionBadge(act) {
    const map = {
      STOCK_IN: ["badge-green", "STOCK IN"],
      STOCK_OUT: ["badge-red", "STOCK OUT"],
      MOVE_IN: ["badge-blue", "MOVE IN"],
      MOVE_OUT: ["badge-orange", "MOVE OUT"],
      ADJUST: ["badge-amber", "ADJUST"],
      UPDATE: ["badge-slate", "UPDATE"],
      DELETE: ["badge-red", "DELETE"],
      IMPORT: ["badge-teal", "IMPORT"],
    };
    const [cls, txt] = map[act] || ["badge-slate", act];
    return `<span class="badge ${cls}">${txt}</span>`;
  }

  // ---------- DASHBOARD VIEW ----------
  async function renderDashboard() {
    const container = $("#view-dashboard");
    const ov = STATE.overview || (await api("/api/overview"));
    STATE.overview = ov;
    STATE.rows = ov.rows;
    STATE.settings = ov.settings;
    const s = ov.summary;
    const mezzStart = STATE.settings.mezzanine_start_floor;

    const sampleBanner =
      s.total_item_records === 0
        ? `
      <div class="sample-banner">
        <div>
          <strong>Your warehouse racks (A–H, 3,186 L/M/R bins) are ready!</strong>
          <span>Start adding real stock right away with "+ Add Stock", import a CSV sheet, or load 40 realistic sample items to explore the views first.</span>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <button class="btn btn-dark btn-sm" id="btn-load-sample">Load Sample Data</button>
          <button class="btn btn-primary btn-sm" id="btn-banner-add">+ Add First Item</button>
        </div>
      </div>`
        : "";

    const rowBars = ov.rows
      .map(
        (r) => `
      <div class="row-bar-item" data-open-row="${r.row_code}" title="Click to open Row ${r.row_code} Rack Elevation">
        <div class="row-bar-label"><span class="row-tag">${r.row_code}</span></div>
        <div class="bar-track"><div class="bar-fill" style="width:${Math.max(r.occupancy_pct, r.occupied_bins > 0 ? 3 : 0)}%"></div></div>
        <div class="row-bar-meta">${r.occupied_bins}/${r.bins} bins · ${r.bays} bays</div>
        <div class="row-bar-pct">${r.occupancy_pct}%</div>
      </div>`
      )
      .join("");

    const feedHtml =
      ov.recent_movements.length === 0
        ? `<div class="empty-state" style="padding:20px">No stock movements recorded yet.</div>`
        : ov.recent_movements
            .map(
              (m) => `
        <div class="feed-item">
          <div class="feed-main">
            ${actionBadge(m.action)}
            <strong>${esc(m.item_name)}</strong>
            <div style="margin-top:3px;color:var(--muted)">
              <span class="loc-pill" style="font-size:10.5px;padding:1px 6px" data-open-loc="${esc(m.location_code)}">${esc(m.location_code)}</span>
              · Qty: <strong>${m.qty_change > 0 ? "+" : ""}${fmt(m.qty_change)}</strong> (${fmt(m.qty_before)} → ${fmt(m.qty_after)})
              ${m.operator ? ` · ${esc(m.operator)}` : ""}
            </div>
          </div>
          <div class="feed-time">${esc(m.created_at.slice(5, 16))}</div>
        </div>`
            )
            .join("");

    const rowOptions = ov.rows
      .map((r) => `<option value="${r.row_code}">Row ${r.row_code} (${r.bays} bays · ${r.row_code}1–${r.row_code}${r.sections})</option>`)
      .join("");

    container.innerHTML = `
      ${sampleBanner}

      <!-- Signature Cascading Quick Finder (A -> A20 -> L) -->
      <div class="cascade-panel">
        <div class="cascade-title-row">
          <div class="cascade-title">
            Quick Location Finder
            <span class="cascade-badge">Row → Serial No → L / M / R</span>
          </div>
          <span style="font-size:12px;color:#cbd5e1">Example: <strong>A - A20 - L</strong></span>
        </div>
        <div class="cascade-grid">
          <div class="cascade-step">
            <label>1. Row (A – H)</label>
            <select id="dash-row">${rowOptions}</select>
          </div>
          <div class="cascade-arrow">→</div>
          <div class="cascade-step">
            <label>2. Serial No (e.g. A20)</label>
            <select id="dash-serial"></select>
          </div>
          <div class="cascade-arrow">→</div>
          <div class="cascade-step">
            <label>3. Position (L / M / R)</label>
            <select id="dash-pos">
              <option value="L">L — Left</option>
              <option value="M">M — Middle</option>
              <option value="R">R — Right</option>
            </select>
          </div>
          <div style="display:flex;gap:8px">
            <button class="btn btn-primary" id="dash-open-slot">Open Slot</button>
            <button class="btn btn-outline" id="dash-open-rack" style="background:#1e293b;color:#fff;border-color:#475569">See on Rack</button>
          </div>
        </div>
      </div>

      <!-- KPI Cards -->
      <div class="kpi-grid">
        <div class="kpi-card" style="--kpi-color:var(--steel-900)">
          <div class="kpi-label">Total Storage Bins</div>
          <div class="kpi-value">${s.total_bins.toLocaleString()}</div>
          <div class="kpi-meta">${s.total_sections.toLocaleString()} sections × L/M/R</div>
        </div>
        <div class="kpi-card" style="--kpi-color:var(--teal)">
          <div class="kpi-label">Occupied Bins</div>
          <div class="kpi-value">${s.occupied_bins.toLocaleString()}</div>
          <div class="kpi-meta">${s.occupancy_pct}% warehouse filled</div>
        </div>
        <div class="kpi-card" style="--kpi-color:#64748b">
          <div class="kpi-label">Empty Bins</div>
          <div class="kpi-value">${s.empty_bins.toLocaleString()}</div>
          <div class="kpi-meta">${s.blocked_bins} blocked</div>
        </div>
        <div class="kpi-card" style="--kpi-color:var(--beam)">
          <div class="kpi-label">Total Units Stored</div>
          <div class="kpi-value">${fmt(s.total_qty)}</div>
          <div class="kpi-meta">${s.unique_items} unique item(s) · ${s.total_item_records} entries</div>
        </div>
        <div class="kpi-card" style="--kpi-color:var(--blue)">
          <div class="kpi-label">Ground vs Mezzanine</div>
          <div class="kpi-value" style="font-size:20px">${s.ground_occupied} / ${s.mezz_occupied}</div>
          <div class="kpi-meta">F1–F${mezzStart - 1} (${s.ground_total}) · F${mezzStart}–F9 (${s.mezz_total})</div>
        </div>
        <div class="kpi-card" style="--kpi-color:${s.low_stock_count > 0 ? "var(--red)" : "var(--green)"}">
          <div class="kpi-label">Low Stock Alerts</div>
          <div class="kpi-value">${s.low_stock_count}</div>
          <div class="kpi-meta">${s.low_stock_count > 0 ? "Click to review" : "All stock healthy"}</div>
        </div>
      </div>

      <div class="grid-2">
        <div class="card">
          <div class="card-header">
            <div>
              <h3 class="card-title">Occupancy by Row (A – H)</h3>
              <div class="card-sub">Click any row to open its full rack elevation view</div>
            </div>
            <button class="btn btn-outline btn-sm" id="dash-go-map">Open Floorplan Map</button>
          </div>
          <div class="row-bar-list">${rowBars}</div>
        </div>

        <div class="card">
          <div class="card-header">
            <div>
              <h3 class="card-title">Recent Movements</h3>
              <div class="card-sub">Latest stock in, out &amp; rack transfers</div>
            </div>
            <button class="btn btn-outline btn-sm" id="dash-go-log">Full Log</button>
          </div>
          <div class="feed-list">${feedHtml}</div>
        </div>
      </div>

      <div class="card">
        <div class="card-header">
          <div>
            <h3 class="card-title">Oldest Stock — FIFO Priority Queue</h3>
            <div class="card-sub">Dispatch these oldest batches first (First-In, First-Out)</div>
          </div>
          <button class="btn btn-primary btn-sm" id="dash-go-fifo">Open FIFO Dispatch</button>
        </div>
        ${(ov.oldest_batches || []).length === 0
          ? `<div class="empty-state" style="padding:16px">No stock stored yet.</div>`
          : `<div class="table-wrap"><table class="data-table">
              <thead><tr><th>Priority</th><th>Item</th><th>Location</th><th>Batch</th><th>Received Date</th><th>Age</th><th>Qty</th><th>Action</th></tr></thead>
              <tbody>
                ${(ov.oldest_batches || []).map((b, i) => `
                  <tr>
                    <td><span class="fifo-rank-badge ${i === 0 ? "first" : ""}">FIFO #${i + 1}</span></td>
                    <td><strong>${esc(b.item_name)}</strong>${b.sku ? `<div style="font-size:11px;color:var(--muted)">${esc(b.sku)}</div>` : ""}</td>
                    <td><span class="loc-pill" style="font-size:11px;padding:2px 6px" data-open-loc="${esc(b.location_code)}">${esc(b.location_code)}</span></td>
                    <td>${esc(b.batch_no || "—")}</td>
                    <td style="white-space:nowrap">${esc(b.received_date)}</td>
                    <td>${ageBadge(b.age_days)}</td>
                    <td><strong>${fmt(b.quantity)} ${esc(b.unit)}</strong></td>
                    <td><button class="btn btn-dark btn-xs" data-fifo-item="${esc(b.item_name)}" data-fifo-sku="${esc(b.sku || "")}">− FIFO Out</button></td>
                  </tr>`).join("")}
              </tbody>
            </table></div>`}
      </div>
    `;

    // Bind quick cascade
    const rowSel = $("#dash-row");
    const serSel = $("#dash-serial");
    const posSel = $("#dash-pos");

    async function populateDashSerials() {
      const rc = rowSel.value;
      const serials = await getSerials(rc);
      serSel.innerHTML = serials
        .map((x) => {
          const flags = [x.has_l ? "L" : "", x.has_m ? "M" : "", x.has_r ? "R" : ""].filter(Boolean).join("/");
          const suffix = x.occupied_positions > 0 ? ` · Used (${flags})` : "";
          return `<option value="${x.serial_no}">${x.section_code} (Bay ${x.bay_no} · F${x.floor_no})${suffix}</option>`;
        })
        .join("");
      if (rc === "A" && serials.length >= 20) serSel.value = "20"; // handy default matching user example
    }
    rowSel.addEventListener("change", populateDashSerials);
    await populateDashSerials();

    $("#dash-open-slot").addEventListener("click", () => {
      const code = `${rowSel.value} - ${rowSel.value}${serSel.value} - ${posSel.value}`;
      openSlotDrawer(code);
    });
    $("#dash-open-rack").addEventListener("click", () => {
      const serial = Number(serSel.value);
      const bay = Math.ceil(serial / 9);
      switchView("rack", { row: rowSel.value, highlightBay: bay, highlightSerial: serial });
    });

    $$("[data-open-row]", container).forEach((el) =>
      el.addEventListener("click", () => switchView("rack", { row: el.dataset.openRow }))
    );
    $$("[data-open-loc]", container).forEach((el) =>
      el.addEventListener("click", () => openSlotDrawer(el.dataset.openLoc))
    );
    $("#dash-go-map")?.addEventListener("click", () => switchView("floorplan"));
    $("#dash-go-log")?.addEventListener("click", () => switchView("movements"));
    $("#dash-go-fifo")?.addEventListener("click", () => switchView("fifo"));
    $$("[data-fifo-item]", container).forEach((el) =>
      el.addEventListener("click", () => switchView("fifo", { item_name: el.dataset.fifoItem, sku: el.dataset.fifoSku }))
    );

    $("#btn-load-sample")?.addEventListener("click", async () => {
      try {
        const res = await api("/api/seed-sample", { method: "POST" });
        toast(res.message);
        await refreshCurrentView();
      } catch (e) {
        toast(e.message, "error");
      }
    });
    $("#btn-banner-add")?.addEventListener("click", () => openAddStockModal("A - A1 - L"));
  }

  // ---------- FIND & FILTER (CASCADING A -> A20 -> L) VIEW ----------
  async function renderLookup(extra = {}) {
    if (extra.row) STATE.lookup.row = extra.row;
    if (extra.status) STATE.lookup.status = extra.status;
    if (typeof extra.q === "string") STATE.lookup.q = extra.q;
    if (extra.page) STATE.lookup.page = extra.page;

    const container = $("#view-lookup");
    const mezzStart = STATE.settings.mezzanine_start_floor;
    const rowOpts = `<option value="ALL">All Rows (A–H)</option>` +
      STATE.rows.map((r) => `<option value="${r.row_code}" ${STATE.lookup.row === r.row_code ? "selected" : ""}>Row ${r.row_code} (${r.bays} bays · ${r.row_code}1–${r.row_code}${r.sections})</option>`).join("");

    const catOpts = `<option value="ALL">All Categories</option>` +
      STATE.categories.map((c) => `<option value="${esc(c)}" ${STATE.lookup.category === c ? "selected" : ""}>${esc(c)}</option>`).join("");

    container.innerHTML = `
      <div class="cascade-panel">
        <div class="cascade-title-row">
          <div class="cascade-title">
            Hierarchical Filter
            <span class="cascade-badge">Step 1: Row (A–H) → Step 2: Serial No → Step 3: L / M / R</span>
          </div>
          <button class="btn btn-sm btn-outline" id="lk-reset" style="background:#1e293b;color:#fff;border-color:#475569">Reset All Filters</button>
        </div>
        <div class="cascade-grid">
          <div class="cascade-step">
            <label>1. Row (A – H)</label>
            <select id="lk-row">${rowOpts}</select>
          </div>
          <div class="cascade-arrow">→</div>
          <div class="cascade-step">
            <label>2. Serial No (e.g. A20)</label>
            <select id="lk-serial"><option value="ALL">All Serials</option></select>
          </div>
          <div class="cascade-arrow">→</div>
          <div class="cascade-step">
            <label>3. Position (L / M / R)</label>
            <select id="lk-pos">
              <option value="ALL">All (L, M, R)</option>
              <option value="L">L — Left</option>
              <option value="M">M — Middle</option>
              <option value="R">R — Right</option>
            </select>
          </div>
          <div style="display:flex;gap:8px">
            <button class="btn btn-primary" id="lk-apply">Apply</button>
          </div>
        </div>
      </div>

      <div class="card">
        <div class="filter-bar">
          <div class="field" style="flex:1;min-width:210px">
            <label>Keyword Search (item, SKU, batch, supplier, code)</label>
            <input type="text" id="lk-q" placeholder="e.g. Bolt, ELC-MCB, A20, A-A20-L..." value="${esc(STATE.lookup.q)}" />
          </div>
          <div class="field">
            <label>Floor / Zone</label>
            <select id="lk-floor">
              <option value="all">All Floors (1–9)</option>
              <option value="ground">Ground (F1–F${mezzStart - 1})</option>
              <option value="mezzanine">Mezzanine (F${mezzStart}–F9)</option>
              ${[1,2,3,4,5,6,7,8,9].map((f) => `<option value="${f}">Floor ${f} only</option>`).join("")}
            </select>
          </div>
          <div class="field">
            <label>Slot Status</label>
            <select id="lk-status">
              <option value="all">All Bins</option>
              <option value="occupied">Occupied Only</option>
              <option value="empty">Empty Only</option>
              <option value="low">Low Stock Alert</option>
              <option value="blocked">Blocked</option>
            </select>
          </div>
          <div class="field">
            <label>Category</label>
            <select id="lk-cat">${catOpts}</select>
          </div>
        </div>

        <div id="lk-results"></div>
      </div>
    `;

    $("#lk-pos").value = STATE.lookup.position;
    $("#lk-floor").value = STATE.lookup.floor;
    $("#lk-status").value = STATE.lookup.status;

    async function refreshSerialDropdown() {
      const sel = $("#lk-serial");
      const rc = $("#lk-row").value;
      if (rc === "ALL") {
        sel.innerHTML = `<option value="ALL">Select a Row first (or type serial)</option>`;
        sel.disabled = true;
        return;
      }
      sel.disabled = false;
      const serials = await getSerials(rc);
      sel.innerHTML =
        `<option value="ALL">All ${rc} Serials (${rc}1–${rc}${serials.length})</option>` +
        serials
          .map((x) => {
            const flags = [x.has_l ? "L" : "", x.has_m ? "M" : "", x.has_r ? "R" : ""].filter(Boolean).join("/");
            return `<option value="${x.serial_no}">${x.section_code} · Bay ${x.bay_no} · F${x.floor_no}${x.occupied_positions ? ` (${flags})` : ""}</option>`;
          })
          .join("");
      if (STATE.lookup.serial !== "ALL") sel.value = STATE.lookup.serial;
    }

    await refreshSerialDropdown();

    const triggerSearch = (resetPage = true) => {
      STATE.lookup.row = $("#lk-row").value;
      STATE.lookup.serial = $("#lk-serial").value;
      STATE.lookup.position = $("#lk-pos").value;
      STATE.lookup.floor = $("#lk-floor").value;
      STATE.lookup.status = $("#lk-status").value;
      STATE.lookup.category = $("#lk-cat").value;
      STATE.lookup.q = $("#lk-q").value.trim();
      if (resetPage) STATE.lookup.page = 1;
      loadLookupResults();
    };

    $("#lk-row").addEventListener("change", async () => {
      STATE.lookup.serial = "ALL";
      await refreshSerialDropdown();
      triggerSearch(true);
    });
    $("#lk-serial").addEventListener("change", () => triggerSearch(true));
    $("#lk-pos").addEventListener("change", () => triggerSearch(true));
    $("#lk-floor").addEventListener("change", () => triggerSearch(true));
    $("#lk-status").addEventListener("change", () => triggerSearch(true));
    $("#lk-cat").addEventListener("change", () => triggerSearch(true));
    $("#lk-apply").addEventListener("click", () => triggerSearch(true));
    $("#lk-q").addEventListener("keydown", (e) => {
      if (e.key === "Enter") triggerSearch(true);
    });
    let deb = null;
    $("#lk-q").addEventListener("input", () => {
      clearTimeout(deb);
      deb = setTimeout(() => triggerSearch(true), 240);
    });
    $("#lk-reset").addEventListener("click", async () => {
      STATE.lookup = { row: "ALL", serial: "ALL", position: "ALL", floor: "all", status: "all", category: "ALL", q: "", page: 1, limit: 60 };
      await renderLookup();
    });

    await loadLookupResults();
  }

  async function loadLookupResults() {
    const out = $("#lk-results");
    if (!out) return;
    const p = new URLSearchParams({
      row: STATE.lookup.row,
      serial: STATE.lookup.serial,
      position: STATE.lookup.position,
      floor: STATE.lookup.floor,
      status: STATE.lookup.status,
      category: STATE.lookup.category,
      q: STATE.lookup.q,
      page: STATE.lookup.page,
      limit: STATE.lookup.limit,
    });
    const data = await api(`/api/locations?${p.toString()}`);

    if (data.locations.length === 0) {
      out.innerHTML = `<div class="empty-state"><h3>No matching rack locations</h3><p>Try widening your Row, Serial, or Status filter.</p></div>`;
      return;
    }

    const rowsHtml = data.locations
      .map((loc) => {
        const itemsSummary =
          loc.items.length === 0
            ? loc.is_blocked
              ? `<span class="badge badge-red">BLOCKED</span>`
              : `<span style="color:var(--steel-400)">— Empty slot —</span>`
            : loc.items
                .map((it) => {
                  const isLow = Number(it.min_stock) > 0 && Number(it.quantity) <= Number(it.min_stock);
                  return `<div style="margin-bottom:2px">
                    <strong>${esc(it.item_name)}</strong>
                    ${it.sku ? `<span style="font-size:11px;color:var(--muted)">(${esc(it.sku)})</span>` : ""}
                    <span class="badge ${isLow ? "badge-amber" : "badge-green"}" style="margin-left:4px">${fmt(it.quantity)} ${esc(it.unit)}</span>
                  </div>`;
                })
                .join("");

        return `
          <tr>
            <td>
              <span class="loc-pill" data-open-loc="${esc(loc.location_code)}">${esc(loc.location_code)}</span>
            </td>
            <td style="white-space:nowrap">
              <span class="badge ${loc.zone === "Mezzanine" ? "badge-orange" : "badge-blue"}">${loc.zone}</span>
              <span style="font-size:12px;color:var(--muted);margin-left:4px">Bay ${loc.bay_no} · F${loc.floor_no}</span>
            </td>
            <td>${itemsSummary}</td>
            <td style="font-weight:700;white-space:nowrap">${loc.item_count > 0 ? fmt(loc.total_qty) : "0"}</td>
            <td>
              <div class="row-actions">
                <button class="btn btn-outline btn-xs" data-open-loc="${esc(loc.location_code)}">Inspect</button>
                <button class="btn btn-primary btn-xs" data-add-loc="${esc(loc.location_code)}">+ Add</button>
                <button class="btn btn-outline btn-xs" data-map-loc="${esc(loc.row_code)}:${loc.bay_no}:${loc.serial_no}">Rack</button>
              </div>
            </td>
          </tr>`;
      })
      .join("");

    out.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;font-size:12.5px;color:var(--muted)">
        <span>Showing <strong>${data.locations.length}</strong> of <strong>${data.total.toLocaleString()}</strong> locations</span>
        <span>Page ${data.page} of ${data.pages}</span>
      </div>
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>Location Code</th>
              <th>Zone / Bay / Floor</th>
              <th>Stored Items</th>
              <th>Total Qty</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
        </table>
      </div>
      <div class="pagination">
        <span>Tip: Click any dark location badge to Stock In, Stock Out, Move, or print its barcode label.</span>
        <div class="pagination-btns">
          <button class="btn btn-outline btn-sm" id="pg-prev" ${data.page <= 1 ? "disabled" : ""}>← Prev</button>
          <span style="padding:0 6px;font-weight:700">${data.page} / ${data.pages}</span>
          <button class="btn btn-outline btn-sm" id="pg-next" ${data.page >= data.pages ? "disabled" : ""}>Next →</button>
        </div>
      </div>
    `;

    $$("[data-open-loc]", out).forEach((el) => el.addEventListener("click", () => openSlotDrawer(el.dataset.openLoc)));
    $$("[data-add-loc]", out).forEach((el) => el.addEventListener("click", () => openAddStockModal(el.dataset.addLoc)));
    $$("[data-map-loc]", out).forEach((el) =>
      el.addEventListener("click", () => {
        const [r, b, s] = el.dataset.mapLoc.split(":");
        switchView("rack", { row: r, highlightBay: Number(b), highlightSerial: Number(s) });
      })
    );
    $("#pg-prev")?.addEventListener("click", () => {
      STATE.lookup.page = Math.max(1, STATE.lookup.page - 1);
      loadLookupResults();
    });
    $("#pg-next")?.addEventListener("click", () => {
      STATE.lookup.page = Math.min(data.pages, STATE.lookup.page + 1);
      loadLookupResults();
    });
  }

  // ---------- RACK ELEVATION VIEW ----------
  async function renderRackView(extra = {}) {
    if (extra.row) STATE.rack.row = extra.row;
    if ("highlightBay" in extra) STATE.rack.highlightBay = extra.highlightBay;
    if ("highlightSerial" in extra) STATE.rack.highlightSerial = extra.highlightSerial;
    if (extra.highlightBay) STATE.rack.blockFilter = "all";

    const container = $("#view-rack");
    const tabs = STATE.rows
      .map(
        (r) => `
      <button class="row-tab ${STATE.rack.row === r.row_code ? "active" : ""}" data-row-tab="${r.row_code}">
        <span class="rt-code">Row ${r.row_code}</span>
        <span class="rt-sub">${r.bays}b · ${r.occupied_bins}/${r.bins}</span>
      </button>`
      )
      .join("");

    const activeRow = STATE.rows.find((r) => r.row_code === STATE.rack.row) || STATE.rows[0];
    const blocks = activeRow ? activeRow.blocks : [5, 5, 6];
    let run = 0;
    const blockOpts = blocks
      .map((cnt, i) => {
        const start = run + 1;
        const end = run + cnt;
        run = end;
        return `<option value="${i + 1}" ${STATE.rack.blockFilter === String(i + 1) ? "selected" : ""}>Block ${i + 1}: Bays ${start}–${end}</option>`;
      })
      .join("");

    container.innerHTML = `
      <div class="row-tabs">${tabs}</div>
      <div class="card" style="padding:14px">
        <div class="rack-toolbar">
          <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center">
            <select id="rk-block" style="padding:7px 10px;border-radius:7px;border:1px solid var(--border);font-weight:600">
              <option value="all" ${STATE.rack.blockFilter === "all" ? "selected" : ""}>All Blocks (${activeRow?.bays || 0} Bays)</option>
              ${blockOpts}
            </select>
            <input type="text" id="rk-search" placeholder="Highlight item, SKU, or section (e.g. A20)..." value="${esc(STATE.rack.searchTerm)}"
              style="padding:7px 10px;border-radius:7px;border:1px solid var(--border);min-width:250px" />
            <button class="btn btn-outline btn-sm" id="rk-dir-toggle" title="Toggle Bay 1 Right-to-Left vs Left-to-Right">
              Direction: ${STATE.settings.numbering_direction === "rtl" ? "Right → Left (Photo)" : "Left → Right"}
            </button>
          </div>
          <div class="rack-legend">
            <span><span class="legend-swatch" style="background:rgba(255,255,255,0.8)"></span>Empty</span>
            <span><span class="legend-swatch" style="background:rgba(16,185,129,0.85)"></span>1 Item</span>
            <span><span class="legend-swatch" style="background:rgba(13,148,136,0.92)"></span>Multi Items</span>
            <span><span class="legend-swatch" style="background:rgba(245,158,11,0.92)"></span>Low Stock</span>
            <span><span class="legend-swatch" style="background:#fecaca"></span>Blocked</span>
            <button class="btn btn-dark btn-sm" id="rk-jump-floorplan">Floorplan View</button>
          </div>
        </div>
        <div id="rack-mount"></div>
      </div>
    `;

    $$("[data-row-tab]", container).forEach((b) =>
      b.addEventListener("click", () => {
        STATE.rack.row = b.dataset.rowTab;
        STATE.rack.blockFilter = "all";
        STATE.rack.highlightBay = null;
        STATE.rack.highlightSerial = null;
        renderRackView();
      })
    );
    $("#rk-block").addEventListener("change", (e) => {
      STATE.rack.blockFilter = e.target.value;
      loadRackData();
    });
    let rdeb = null;
    $("#rk-search").addEventListener("input", (e) => {
      STATE.rack.searchTerm = e.target.value;
      clearTimeout(rdeb);
      rdeb = setTimeout(() => loadRackData(), 180);
    });
    $("#rk-dir-toggle").addEventListener("click", async () => {
      const next = STATE.settings.numbering_direction === "rtl" ? "ltr" : "rtl";
      const s = await api("/api/settings", { method: "PUT", body: JSON.stringify({ numbering_direction: next }) });
      STATE.settings = s;
      toast(`Rack direction set to ${next === "rtl" ? "Right → Left (matching photo)" : "Left → Right"}`);
      renderRackView();
    });
    $("#rk-jump-floorplan").addEventListener("click", () => switchView("floorplan"));

    await loadRackData();
  }

  async function loadRackData() {
    const mount = $("#rack-mount");
    if (!mount) return;
    const data = await api(`/api/rows/${encodeURIComponent(STATE.rack.row)}/rack`);
    STATE.lastRackData = data;
    window.RackView.render(mount, data, {
      blockFilter: STATE.rack.blockFilter,
      highlightBay: STATE.rack.highlightBay,
      highlightSerial: STATE.rack.highlightSerial,
      searchTerm: STATE.rack.searchTerm,
      onSlotClick: (locCode) => openSlotDrawer(locCode),
    });
  }

  // ---------- FLOORPLAN VIEW ----------
  async function renderFloorplanView() {
    const container = $("#view-floorplan");
    const data = await api("/api/floorplan");
    window.FloorplanView.render(container, data, (rowCode, bayNo) => {
      switchView("rack", { row: rowCode, highlightBay: bayNo, highlightSerial: null });
    });
  }

  // ---------- ITEMS CATALOG VIEW ----------
  async function renderCatalog() {
    const container = $("#view-catalog");
    container.innerHTML = `
      <div class="card">
        <div class="filter-bar">
          <div class="field" style="flex:1;min-width:220px">
            <label>Search Item or SKU</label>
            <input type="text" id="cat-q" placeholder="Search item name, SKU, location..." />
          </div>
          <div class="field">
            <label>Category</label>
            <select id="cat-filter"><option value="ALL">All Categories</option></select>
          </div>
          <div class="field" style="justify-content:end">
            <label style="display:flex;align-items:center;gap:6px;cursor:pointer;padding-bottom:8px">
              <input type="checkbox" id="cat-low" /> Low Stock Only
            </label>
          </div>
        </div>
        <div id="cat-results"></div>
      </div>
    `;

    async function load() {
      const p = new URLSearchParams({
        q: $("#cat-q").value.trim(),
        category: $("#cat-filter").value,
        low_only: $("#cat-low").checked ? "1" : "0",
      });
      const data = await api(`/api/items?${p.toString()}`);

      const catSel = $("#cat-filter");
      const current = catSel.value;
      catSel.innerHTML =
        `<option value="ALL">All Categories</option>` +
        data.categories.map((c) => `<option value="${esc(c)}">${esc(c)}</option>`).join("");
      catSel.value = data.categories.includes(current) ? current : "ALL";

      const out = $("#cat-results");
      if (data.items.length === 0) {
        out.innerHTML = `<div class="empty-state"><h3>No items found</h3><p>Add stock to any rack location to build your catalog.</p></div>`;
        return;
      }

      const rowsHtml = data.items
        .map((it) => {
          const locs = it.placements
            .map(
              (pl) => `<span class="loc-pill" style="margin:2px 4px 2px 0;font-size:11px;padding:2px 7px;${pl.fifo_rank === 1 ? "border-left-color:#22c55e;background:#0f172a" : pl.is_low ? "border-left-color:#f59e0b;background:#451a03" : ""}"
                data-open-loc="${esc(pl.location_code)}" title="Received ${esc(pl.received_date)} (${pl.age_days}d old) — Click to inspect">
                ${pl.fifo_rank === 1 ? "① " : ""}${esc(pl.location_code)} · ${fmt(pl.quantity)} (${esc(pl.received_date)})
              </span>`
            )
            .join("");
          return `
            <tr>
              <td>
                <strong>${esc(it.item_name)}</strong>
                ${it.low_stock ? `<span class="badge badge-amber" style="margin-left:5px">LOW</span>` : ""}
              </td>
              <td><code>${esc(it.sku || "—")}</code></td>
              <td>${it.category ? `<span class="badge badge-slate">${esc(it.category)}</span>` : "—"}</td>
              <td><strong>${fmt(it.total_qty)} ${esc(it.unit)}</strong></td>
              <td style="white-space:nowrap">${it.oldest_received_date ? `${esc(it.oldest_received_date)} ${ageBadge(it.oldest_age_days)}` : "—"}</td>
              <td>${locs}</td>
              <td><button class="btn btn-dark btn-xs" data-fifo-item="${esc(it.item_name)}" data-fifo-sku="${esc(it.sku || "")}">− FIFO Out</button></td>
            </tr>`;
        })
        .join("");

      out.innerHTML = `
        <div style="font-size:12.5px;color:var(--muted);margin-bottom:8px"><strong>${data.items.length}</strong> unique item(s) · Location pills sorted in <strong>FIFO order</strong> (<strong>①</strong> = oldest batch to pick first)</div>
        <div class="table-wrap">
          <table class="data-table">
            <thead><tr><th>Item Name</th><th>SKU</th><th>Category</th><th>Total Qty</th><th>Oldest Batch</th><th>Locations (FIFO Order)</th><th>Dispatch</th></tr></thead>
            <tbody>${rowsHtml}</tbody>
          </table>
        </div>
      `;
      $$("[data-open-loc]", out).forEach((el) => el.addEventListener("click", () => openSlotDrawer(el.dataset.openLoc)));
      $$("[data-fifo-item]", out).forEach((el) =>
        el.addEventListener("click", () => switchView("fifo", { item_name: el.dataset.fifoItem, sku: el.dataset.fifoSku }))
      );
    }

    let cdeb = null;
    $("#cat-q").addEventListener("input", () => { clearTimeout(cdeb); cdeb = setTimeout(load, 200); });
    $("#cat-filter").addEventListener("change", load);
    $("#cat-low").addEventListener("change", load);
    await load();
  }

  // ---------- FIFO CONTROL CENTER (DISPATCH + AGING + POLICY/AUDIT) ----------
  async function renderFifoView(extra = {}) {
    const container = $("#view-fifo");
    const activeTab = extra.tab || STATE.fifoTab || "dispatch";
    STATE.fifoTab = activeTab;
    const polLabel = (STATE.settings.rotation_policy || "fifo").toUpperCase();
    const modeLabel = (STATE.settings.fifo_mode || "strict").toUpperCase();

    container.innerHTML = `
      <div class="fifo-policy-banner">
        <div>
          Active Policy: <span class="badge badge-orange">${polLabel} (${polLabel === "FEFO" ? "Earliest Expiry First" : "Oldest Received First"})</span>
          &nbsp;Enforcement: <span class="badge ${modeLabel === "STRICT" ? "badge-red" : modeLabel === "WARN" ? "badge-amber" : "badge-slate"}">${modeLabel}</span>
        </div>
        <button class="btn btn-sm btn-outline" id="fifo-goto-settings" style="background:#1e293b;color:#fff;border-color:#475569">⚙ Change Policy</button>
      </div>
      <div class="subtab-bar">
        <button class="subtab-btn ${activeTab === "dispatch" ? "active" : ""}" data-fifo-tab="dispatch">1. Dispatch Pick Queue</button>
        <button class="subtab-btn ${activeTab === "aging" ? "active" : ""}" data-fifo-tab="aging">2. Stock Aging &amp; Valuation</button>
        <button class="subtab-btn ${activeTab === "audit" ? "active" : ""}" data-fifo-tab="audit">3. Compliance &amp; Audit</button>
      </div>
      <div id="fifo-tab-body"></div>
    `;

    $("#fifo-goto-settings").addEventListener("click", () => switchView("tools"));
    $$("[data-fifo-tab]", container).forEach((b) =>
      b.addEventListener("click", () => renderFifoView({ tab: b.dataset.fifoTab }))
    );

    const body = $("#fifo-tab-body");
    if (activeTab === "aging") return await renderFifoAgingTab(body);
    if (activeTab === "audit") return await renderFifoAuditTab(body);
    return await renderFifoDispatchTab(body, extra);
  }

  async function renderFifoDispatchTab(container, extra = {}) {
    const data = await api("/api/fifo/items");
    const items = data.items || [];
    const cur = data.currency_symbol || STATE.settings.currency_symbol || "₹";
    const pol = (data.rotation_policy || "fifo").toUpperCase();

    if (items.length === 0) {
      container.innerHTML = `
        <div class="card">
          <div class="empty-state">
            <h3>No stock available for ${pol} dispatch</h3>
            <p>Add stock to your racks (or load sample data from the Dashboard) to start using ${pol} Dispatch.</p>
            <button class="btn btn-primary" id="fifo-empty-add">+ Add Stock</button>
          </div>
        </div>
      `;
      $("#fifo-empty-add")?.addEventListener("click", () => openAddStockModal("A - A1 - L"));
      return;
    }

    let preselectKey = items[0].item_key;
    if (extra.item_name) {
      const targetKey = `${String(extra.item_name).trim().toLowerCase()}||${String(extra.sku || "").trim().toLowerCase()}`;
      if (items.some((x) => x.item_key === targetKey)) preselectKey = targetKey;
    }

    const opts = items
      .map(
        (x) => `<option value="${esc(x.item_key)}" ${x.item_key === preselectKey ? "selected" : ""}>
          ${esc(x.item_name)}${x.sku ? ` (${esc(x.sku)})` : ""} — Avail: ${fmt(x.total_qty)} ${esc(x.unit)} · ${x.batch_count} bin(s) · Oldest: ${esc(x.oldest_received_date)} (${x.oldest_age_days}d)
        </option>`
      )
      .join("");

    container.innerHTML = `
      <div class="cascade-panel">
        <div class="cascade-title-row">
          <div class="cascade-title">
            ${pol} Stock Dispatch
            <span class="cascade-badge">${pol === "FEFO" ? "First-Expired, First-Out" : "First-In, First-Out"}</span>
          </div>
          <span style="font-size:12px;color:#cbd5e1">Splits picks across bins automatically · Tracks exact batch cost (COGS)</span>
        </div>
        <div class="form-grid" style="grid-template-columns: 2fr 1fr 1.1fr 1fr; gap: 10px; align-items: end">
          <div class="cascade-step">
            <label>1. Select Item to Dispatch</label>
            <select id="fifo-item-sel">${opts}</select>
          </div>
          <div class="cascade-step">
            <label>2. Dispatch Quantity</label>
            <input type="number" id="fifo-qty" step="any" min="0.001" value="10" placeholder="Enter qty..." />
          </div>
          <div class="cascade-step">
            <label>Reference / Challan / Customer</label>
            <input type="text" id="fifo-ref" placeholder="Optional" />
          </div>
          <div class="cascade-step">
            <label>Operator</label>
            <input type="text" id="fifo-op" placeholder="Who picked?" />
          </div>
        </div>
      </div>

      <div id="fifo-plan-box" class="card">
        <div class="empty-state">Calculating ${pol} pick plan…</div>
      </div>

      <div id="fifo-last-receipt" class="hidden" style="margin-top:14px"></div>
    `;

    let lastPlan = null;
    async function loadPlan() {
      const box = $("#fifo-plan-box");
      const key = $("#fifo-item-sel").value;
      const qty = Number($("#fifo-qty").value || 0);
      const selectedItem = items.find((x) => x.item_key === key);
      if (!selectedItem) return;

      const sp = new URLSearchParams({ item_name: selectedItem.item_name, sku: selectedItem.sku, qty: String(Math.max(0, qty)) });
      const plan = await api(`/api/fifo/preview?${sp.toString()}`);
      lastPlan = plan;

      const warnHtml = !plan.sufficient && qty > 0
        ? `<div class="fifo-alert-box" style="border-color:var(--red);background:var(--red-light);color:#7f1d1d">
            <strong>Insufficient stock!</strong> Requested <strong>${fmt(qty)} ${esc(plan.unit)}</strong>, only <strong>${fmt(plan.total_available)} ${esc(plan.unit)}</strong> available (short by ${fmt(plan.shortfall)}).
           </div>`
        : "";

      const rowsHtml = plan.batches
        .map((b) => {
          const isPick = b.pick_qty > 0;
          return `
            <div class="fifo-pick-row ${isPick ? "active-pick" : "untouched"}">
              <div>
                <span class="fifo-rank-badge ${b.fifo_rank === 1 ? "first" : ""}">${pol} #${b.fifo_rank}</span>
                ${b.empties_bin ? `<div style="font-size:10px;font-weight:800;color:var(--red);margin-top:3px">EMPTIES BIN</div>` : ""}
              </div>
              <div>
                <span class="loc-pill" data-open-loc="${esc(b.location_code)}">${esc(b.location_code)}</span>
                <div style="font-size:11px;color:var(--muted);margin-top:3px">Bay ${b.bay_no} · Floor ${b.floor_no}${b.batch_no ? ` · Lot <strong>${esc(b.batch_no)}</strong>` : ""}</div>
              </div>
              <div>
                <div style="font-size:12.5px;font-weight:700">${esc(b.received_date)}</div>
                <div style="margin-top:2px">${ageBadge(b.age_days)}${b.expiry_date ? ` <span class="badge badge-slate">Exp ${esc(b.expiry_date)}</span>` : ""}</div>
              </div>
              <div>
                <div style="font-size:11px;color:var(--muted)">Available${b.unit_cost > 0 ? ` · ${esc(cur)}${fmt(b.unit_cost)}/${esc(b.unit)}` : ""}</div>
                <div style="font-weight:700">${fmt(b.available_qty)} ${esc(b.unit)}</div>
              </div>
              <div style="text-align:right">
                ${isPick
                  ? `<div style="font-size:11px;font-weight:700;color:var(--beam)">PICK NOW</div>
                     <div style="font-size:18px;font-weight:900;color:var(--steel-950)">− ${fmt(b.pick_qty)} ${esc(b.unit)}</div>
                     <div style="font-size:11px;color:var(--muted)">Left: ${fmt(b.remaining_after)}${b.pick_cost > 0 ? ` · ${esc(cur)}${fmt(b.pick_cost)}` : ""}</div>`
                  : `<div style="font-size:12px;color:var(--muted)">Keep in rack</div>`}
              </div>
            </div>`;
        })
        .join("");

      box.innerHTML = `
        <div class="card-header">
          <div>
            <h3 class="card-title">${esc(plan.item_name)} ${plan.sku ? `<code style="font-size:12px;color:var(--muted)">${esc(plan.sku)}</code>` : ""}</h3>
            <div class="card-sub">
              Available: <strong>${fmt(plan.total_available)} ${esc(plan.unit)}</strong> (${plan.batches.length} batch${plan.batches.length === 1 ? "" : "es"})
              · After: <strong>${fmt(plan.remaining_total)} ${esc(plan.unit)}</strong>
              ${plan.dispatch_cost > 0 ? ` · Dispatch COGS: <strong style="color:var(--beam)">${esc(cur)}${fmt(plan.dispatch_cost)}</strong>` : ""}
              ${plan.total_on_hand_value > 0 ? ` · Stock Value: <strong>${esc(cur)}${fmt(plan.total_on_hand_value)}</strong>` : ""}
            </div>
          </div>
          <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
            <label style="font-size:12px;display:flex;align-items:center;gap:5px;color:var(--steel-700)">
              <input type="checkbox" id="fifo-rm-zero" checked /> Remove empty bins
            </label>
            <button class="btn btn-primary" id="fifo-confirm-btn" ${!plan.sufficient || qty <= 0 ? "disabled" : ""}>
              Confirm ${pol} Dispatch (${plan.picks.length} bin${plan.picks.length === 1 ? "" : "s"})
            </button>
          </div>
        </div>
        ${warnHtml}
        <div class="field" style="margin-bottom:10px;max-width:420px">
          <label>Dispatch Notes (optional)</label>
          <input type="text" id="fifo-notes" placeholder="e.g. Sent to Production Line 2" />
        </div>
        ${rowsHtml}
      `;

      $$("[data-open-loc]", box).forEach((el) => el.addEventListener("click", () => openSlotDrawer(el.dataset.openLoc)));
      $("#fifo-confirm-btn")?.addEventListener("click", async () => {
        if (!lastPlan || !lastPlan.sufficient) return;
        try {
          const res = await api("/api/fifo/dispatch", {
            method: "POST",
            body: JSON.stringify({
              item_name: selectedItem.item_name,
              sku: selectedItem.sku,
              quantity: Number($("#fifo-qty").value),
              reference: $("#fifo-ref").value.trim(),
              operator: $("#fifo-op").value.trim(),
              notes: $("#fifo-notes").value.trim(),
              remove_if_zero: $("#fifo-rm-zero").checked,
            }),
          });
          toast(`Dispatched ${fmt(res.dispatched_qty)} ${res.unit} using ${pol} (${res.picks.length} bin(s))`);

          const rec = $("#fifo-last-receipt");
          rec.classList.remove("hidden");
          rec.innerHTML = `
            <div class="card" style="border-left:5px solid var(--green)">
              <div class="card-header">
                <div>
                  <h3 class="card-title" style="color:var(--green)">✓ ${pol} Dispatch Completed</h3>
                  <div class="card-sub">${esc(res.item_name)} · Picked <strong>${fmt(res.dispatched_qty)} ${esc(res.unit)}</strong> across ${res.picks.length} bin(s)${res.dispatch_cost > 0 ? ` · COGS: <strong>${esc(cur)}${fmt(res.dispatch_cost)}</strong>` : ""} · Remaining: <strong>${fmt(res.remaining_total)} ${esc(res.unit)}</strong></div>
                </div>
                <button class="btn btn-dark btn-sm" id="btn-print-fifo-slip">🖨 Print Barcoded Pick Slip</button>
              </div>
              <div style="display:flex;flex-wrap:wrap;gap:6px">
                ${res.picks.map((p, i) => `<span class="badge badge-green">#${i + 1} ${esc(p.location_code)}: −${fmt(p.pick_qty)} ${esc(p.unit)}${p.empties_bin ? " (EMPTY)" : ""}</span>`).join("")}
              </div>
            </div>
          `;
          $("#btn-print-fifo-slip").addEventListener("click", () => printFifoPickSlip(res));

          const ov = await api("/api/overview");
          STATE.overview = ov;
          const refreshed = await api("/api/fifo/items");
          if (refreshed.items.some((x) => x.item_key === key)) await loadPlan();
          else await renderFifoDispatchTab(container);
        } catch (err) {
          toast(err.message, "error");
        }
      });
    }

    let fdeb = null;
    $("#fifo-item-sel").addEventListener("change", () => loadPlan());
    $("#fifo-qty").addEventListener("input", () => { clearTimeout(fdeb); fdeb = setTimeout(loadPlan, 180); });
    await loadPlan();
  }

  async function renderFifoAgingTab(container, selectedBucket = "all") {
    const data = await api(`/api/fifo/aging?bucket=${encodeURIComponent(selectedBucket)}`);
    const cur = data.currency_symbol || "₹";
    const colors = { "0-30": "#16a34a", "31-60": "#2563eb", "61-90": "#d97706", "90+": "#dc2626" };

    const bucketCards = data.buckets
      .map(
        (b) => `
      <div class="aging-bucket-card ${selectedBucket === b.key ? "active" : ""}" data-bk="${b.key}" style="--bk-color:${colors[b.key]}">
        <div class="kpi-label">${esc(b.label)}</div>
        <div class="kpi-value" style="font-size:22px">${b.batches} <span style="font-size:12px;color:var(--muted);font-weight:600">batch${b.batches === 1 ? "" : "es"}</span></div>
        <div class="kpi-meta">${fmt(b.units)} units${b.value > 0 ? ` · <strong>${esc(cur)}${fmt(b.value)}</strong>` : ""}</div>
      </div>`
      )
      .join("");

    const rowsHtml = data.batches.length === 0
      ? `<tr><td colspan="9" style="text-align:center;color:var(--muted);padding:24px">No batches in this aging bucket.</td></tr>`
      : data.batches
          .map(
            (b) => `
        <tr>
          <td><strong>${esc(b.item_name)}</strong>${b.sku ? `<div style="font-size:11px;color:var(--muted)">${esc(b.sku)}</div>` : ""}${b.is_slow_moving ? ` <span class="badge badge-red">SLOW</span>` : ""}</td>
          <td><span class="loc-pill" style="font-size:11px;padding:2px 6px" data-open-loc="${esc(b.location_code)}">${esc(b.location_code)}</span></td>
          <td>${esc(b.batch_no || "—")}</td>
          <td style="white-space:nowrap">${esc(b.received_date)}</td>
          <td>${ageBadge(b.age_days)}</td>
          <td style="white-space:nowrap">${b.expiry_date ? `${esc(b.expiry_date)}${b.days_to_expiry !== null && b.days_to_expiry <= 30 ? ` <span class="badge badge-red">${b.days_to_expiry < 0 ? "EXPIRED" : `${b.days_to_expiry}d left`}</span>` : ""}` : "—"}</td>
          <td><strong>${fmt(b.quantity)} ${esc(b.unit)}</strong></td>
          <td>${b.total_value > 0 ? `<strong>${esc(cur)}${fmt(b.total_value)}</strong><div style="font-size:10.5px;color:var(--muted)">@${esc(cur)}${fmt(b.unit_cost)}</div>` : "—"}</td>
          <td><button class="btn btn-dark btn-xs" data-fifo-item="${esc(b.item_name)}" data-fifo-sku="${esc(b.sku || "")}">− Out</button></td>
        </tr>`
          )
          .join("");

    container.innerHTML = `
      <div class="aging-bucket-grid">${bucketCards}</div>
      <div class="card">
        <div class="card-header">
          <div>
            <h3 class="card-title">Stock Aging &amp; FIFO Valuation Report</h3>
            <div class="card-sub">
              On-Hand: <strong>${fmt(data.total_units)}</strong> units across <strong>${data.total_batches}</strong> batches
              ${data.total_value > 0 ? ` · Total Value: <strong>${esc(cur)}${fmt(data.total_value)}</strong>` : ""}
              ${data.expiring_soon > 0 ? ` · <span class="badge badge-red">${data.expiring_soon} expiring ≤30d</span>` : ""}
            </div>
          </div>
          <div style="display:flex;gap:6px;flex-wrap:wrap">
            <button class="btn btn-sm ${selectedBucket === "all" ? "btn-dark" : "btn-outline"}" data-bk="all">All</button>
            <button class="btn btn-sm ${selectedBucket === "slow" ? "btn-dark" : "btn-outline"}" data-bk="slow">Slow (${data.slow_moving_days}d+)</button>
            <a class="btn btn-outline btn-sm" href="/api/export/aging.csv" download>⬇ Export Aging CSV</a>
          </div>
        </div>
        <div class="table-wrap">
          <table class="data-table">
            <thead><tr><th>Item</th><th>Location</th><th>Batch/Lot</th><th>Received</th><th>Age</th><th>Expiry</th><th>Qty</th><th>FIFO Value</th><th>Action</th></tr></thead>
            <tbody>${rowsHtml}</tbody>
          </table>
        </div>
      </div>
    `;

    $$("[data-bk]", container).forEach((el) => el.addEventListener("click", () => renderFifoAgingTab(container, el.dataset.bk)));
    $$("[data-open-loc]", container).forEach((el) => el.addEventListener("click", () => openSlotDrawer(el.dataset.openLoc)));
    $$("[data-fifo-item]", container).forEach((el) =>
      el.addEventListener("click", () => renderFifoView({ tab: "dispatch", item_name: el.dataset.fifoItem, sku: el.dataset.fifoSku }))
    );
  }

  async function renderFifoAuditTab(container) {
    const data = await api("/api/fifo/audit");
    const renderRows = (list) =>
      list.length === 0
        ? `<tr><td colspan="6" style="text-align:center;color:var(--muted);padding:16px">No records yet.</td></tr>`
        : list
            .map(
              (m) => `
          <tr>
            <td style="white-space:nowrap;font-size:12px">${esc(m.created_at)}</td>
            <td><span class="loc-pill" style="font-size:11px;padding:2px 6px" data-open-loc="${esc(m.location_code)}">${esc(m.location_code)}</span></td>
            <td><strong>${esc(m.item_name)}</strong></td>
            <td style="font-weight:800;color:var(--red)">${fmt(m.qty_change)}</td>
            <td>${esc(m.operator || "—")}</td>
            <td style="font-size:12px">${esc(m.reference || "")} ${m.notes ? `<div style="color:var(--muted)">${esc(m.notes)}</div>` : ""}</td>
          </tr>`
            )
            .join("");

    container.innerHTML = `
      <div class="kpi-grid">
        <div class="kpi-card" style="--kpi-color:${data.compliance_pct >= 90 ? "var(--green)" : "var(--amber)"}">
          <div class="kpi-label">FIFO Compliance Score</div>
          <div class="kpi-value">${data.compliance_pct}%</div>
          <div class="kpi-meta">${data.compliant_count} compliant of ${data.compliant_count + data.override_count} tracked</div>
        </div>
        <div class="kpi-card" style="--kpi-color:var(--teal)">
          <div class="kpi-label">Compliant FIFO/FEFO Picks</div>
          <div class="kpi-value">${data.compliant_count}</div>
          <div class="kpi-meta">Pulled oldest/earliest first</div>
        </div>
        <div class="kpi-card" style="--kpi-color:var(--red)">
          <div class="kpi-label">FIFO Overrides</div>
          <div class="kpi-value">${data.override_count}</div>
          <div class="kpi-meta">Exceptions with reason logged</div>
        </div>
        <div class="kpi-card" style="--kpi-color:var(--steel-700)">
          <div class="kpi-label">Total Stock Outs (Last 300)</div>
          <div class="kpi-value">${data.total_stock_outs}</div>
          <div class="kpi-meta">Policy: ${esc(data.fifo_mode.toUpperCase())} / ${esc(data.rotation_policy.toUpperCase())}</div>
        </div>
      </div>

      <div class="card" style="margin-bottom:14px">
        <div class="card-header">
          <div>
            <h3 class="card-title" style="color:var(--red)">FIFO Override Exceptions (${data.exceptions.length})</h3>
            <div class="card-sub">Every time a newer batch was picked before an older batch</div>
          </div>
        </div>
        <div class="table-wrap"><table class="data-table">
          <thead><tr><th>Date &amp; Time</th><th>Location</th><th>Item</th><th>Qty</th><th>Operator</th><th>Ref &amp; Override Reason</th></tr></thead>
          <tbody>${renderRows(data.exceptions)}</tbody>
        </table></div>
      </div>

      <div class="card">
        <div class="card-header">
          <div>
            <h3 class="card-title" style="color:var(--green)">Recent Compliant FIFO / FEFO Dispatches (${data.recent_fifo.length})</h3>
            <div class="card-sub">Verified oldest-first dispatches</div>
          </div>
        </div>
        <div class="table-wrap"><table class="data-table">
          <thead><tr><th>Date &amp; Time</th><th>Location</th><th>Item</th><th>Qty</th><th>Operator</th><th>Reference &amp; Batch</th></tr></thead>
          <tbody>${renderRows(data.recent_fifo)}</tbody>
        </table></div>
      </div>
    `;
    $$("[data-open-loc]", container).forEach((el) => el.addEventListener("click", () => openSlotDrawer(el.dataset.openLoc)));
  }

  // ---------- MOVEMENT LOG VIEW ----------
  async function renderMovements() {
    const container = $("#view-movements");
    container.innerHTML = `
      <div class="card">
        <div class="filter-bar" style="justify-content:space-between">
          <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:end;flex:1">
            <div class="field" style="min-width:220px;flex:1;max-width:340px">
              <label>Search Log</label>
              <input type="text" id="mov-q" placeholder="Item, SKU, location, operator..." />
            </div>
            <div class="field">
              <label>Action Type</label>
              <select id="mov-act">
                <option value="ALL">All Actions</option>
                <option value="STOCK_IN">STOCK IN</option>
                <option value="STOCK_OUT">STOCK OUT</option>
                <option value="MOVE_IN">MOVE IN</option>
                <option value="MOVE_OUT">MOVE OUT</option>
                <option value="ADJUST">ADJUST</option>
                <option value="IMPORT">IMPORT</option>
                <option value="DELETE">DELETE</option>
              </select>
            </div>
          </div>
          <a class="btn btn-outline btn-sm" href="/api/export/movements.csv" download>⬇ Export Log CSV</a>
        </div>
        <div id="mov-results"></div>
      </div>
    `;

    async function load() {
      const p = new URLSearchParams({ action: $("#mov-act").value, q: $("#mov-q").value.trim(), limit: "250" });
      const data = await api(`/api/movements?${p.toString()}`);
      const out = $("#mov-results");
      if (data.movements.length === 0) {
        out.innerHTML = `<div class="empty-state"><h3>No movements recorded</h3></div>`;
        return;
      }
      out.innerHTML = `
        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr><th>Date &amp; Time</th><th>Action</th><th>Location</th><th>Item</th><th>Qty Change</th><th>Before → After</th><th>Ref / Operator</th><th>Notes</th></tr>
            </thead>
            <tbody>
              ${data.movements
                .map(
                  (m) => `
                <tr>
                  <td style="white-space:nowrap;font-size:12px">${esc(m.created_at)}</td>
                  <td>${actionBadge(m.action)}</td>
                  <td><span class="loc-pill" style="font-size:11px;padding:2px 6px" data-open-loc="${esc(m.location_code)}">${esc(m.location_code)}</span></td>
                  <td><strong>${esc(m.item_name)}</strong>${m.sku ? `<div style="font-size:11px;color:var(--muted)">${esc(m.sku)}</div>` : ""}</td>
                  <td style="font-weight:800;color:${m.qty_change > 0 ? "var(--green)" : m.qty_change < 0 ? "var(--red)" : "var(--steel-600)"}">${m.qty_change > 0 ? "+" : ""}${fmt(m.qty_change)}</td>
                  <td style="white-space:nowrap;font-size:12px">${fmt(m.qty_before)} → ${fmt(m.qty_after)}</td>
                  <td style="font-size:12px">${esc(m.reference || "")}${m.operator ? `<div>${esc(m.operator)}</div>` : ""}</td>
                  <td style="font-size:12px;color:var(--muted)">${esc(m.notes || "")}</td>
                </tr>`
                )
                .join("")}
            </tbody>
          </table>
        </div>
      `;
      $$("[data-open-loc]", out).forEach((el) => el.addEventListener("click", () => openSlotDrawer(el.dataset.openLoc)));
    }

    let mdeb = null;
    $("#mov-q").addEventListener("input", () => { clearTimeout(mdeb); mdeb = setTimeout(load, 200); });
    $("#mov-act").addEventListener("change", load);
    await load();
  }

  // ---------- TOOLS VIEW (LABELS / IMPORT / EXPORT / SETTINGS) ----------
  async function renderTools() {
    const container = $("#view-tools");
    const s = STATE.settings;
    const rowOpts = STATE.rows.map((r) => `<option value="${r.row_code}">Row ${r.row_code} (${r.bays} bays)</option>`).join("");

    container.innerHTML = `
      <div class="grid-even-2" style="margin-bottom:14px">
        <!-- Export & Backup -->
        <div class="card">
          <h3 class="card-title" style="margin-bottom:4px">Export Reports &amp; Backup</h3>
          <div class="card-sub" style="margin-bottom:12px">Excel-ready CSV spreadsheets &amp; full SQLite database backup</div>
          <div style="display:flex;flex-direction:column;gap:8px">
            <a class="btn btn-outline" href="/api/export/inventory.csv" download>⬇ Download Full Inventory (CSV / Excel)</a>
            <a class="btn btn-outline" href="/api/export/empty-bins.csv" download>⬇ Download Empty Bins List (CSV)</a>
            <a class="btn btn-outline" href="/api/export/movements.csv" download>⬇ Download Movement Audit Log (CSV)</a>
            <a class="btn btn-dark" href="${STATE.runtime === "cloudflare" ? "/api/export/backup.json" : "/api/export/database.db"}" download>💾 Backup Full Database (${STATE.runtime === "cloudflare" ? "D1 JSON" : "warehouse.db"})</a>
          </div>
        </div>

        <!-- Bulk CSV Import -->
        <div class="card">
          <h3 class="card-title" style="margin-bottom:4px">Bulk CSV Import</h3>
          <div class="card-sub" style="margin-bottom:10px">Upload your existing stock sheet into rows A–H at once</div>
          <div style="margin-bottom:10px">
            <a class="btn btn-outline btn-sm" href="/api/export/template.csv" download>⬇ Download CSV Template</a>
          </div>
          <div class="field" style="margin-bottom:10px">
            <label>Choose CSV File (columns: location_code, item_name, sku, category, quantity, unit...)</label>
            <input type="file" id="csv-file-input" accept=".csv,text/csv" />
          </div>
          <button class="btn btn-primary" id="btn-import-csv">Import CSV into Warehouse</button>
          <div id="csv-import-result" style="margin-top:10px;font-size:12.5px"></div>
        </div>
      </div>

      <!-- Printable Barcode Labels -->
      <div class="card" style="margin-bottom:14px">
        <div class="card-header">
          <div>
            <h3 class="card-title">Printable Barcode Location Labels</h3>
            <div class="card-sub">Generate offline Code 39 rack labels (e.g. A - A20 - L) to stick onto your orange beams</div>
          </div>
          <button class="btn btn-primary btn-sm" id="btn-print-labels" disabled>🖨 Print Selected Labels</button>
        </div>
        <div class="filter-bar">
          <div class="field">
            <label>Row</label>
            <select id="lbl-row">${rowOpts}</select>
          </div>
          <div class="field">
            <label>From Bay</label>
            <input type="number" id="lbl-bay-from" min="1" max="16" value="1" style="width:90px" />
          </div>
          <div class="field">
            <label>To Bay</label>
            <input type="number" id="lbl-bay-to" min="1" max="16" value="1" style="width:90px" />
          </div>
          <div class="field">
            <label>Position</label>
            <select id="lbl-pos">
              <option value="ALL">All (L, M, R)</option>
              <option value="L">L only</option>
              <option value="M">M only</option>
              <option value="R">R only</option>
            </select>
          </div>
          <button class="btn btn-dark" id="btn-gen-labels">Preview Labels</button>
        </div>
        <div id="lbl-preview" class="label-preview-grid"></div>
      </div>

      <!-- Warehouse Settings -->
      <div class="card">
        <h3 class="card-title" style="margin-bottom:4px">Warehouse Configuration &amp; Data Controls</h3>
        <div class="card-sub" style="margin-bottom:12px">Customize mezzanine split, rack numbering direction, and demo data</div>
        <div class="form-grid" style="max-width:680px">
          <div class="field full">
            <label>Warehouse Name</label>
            <input type="text" id="set-name" value="${esc(s.warehouse_name)}" />
          </div>
          <div class="field">
            <label>Mezzanine Starts at Floor #</label>
            <select id="set-mezz">
              ${[2,3,4,5,6,7,8,9].map((f) => `<option value="${f}" ${Number(s.mezzanine_start_floor) === f ? "selected" : ""}>Floor ${f} (Ground: F1–F${f - 1}, Mezzanine: F${f}–F9)</option>`).join("")}
            </select>
          </div>
          <div class="field">
            <label>Bay Numbering Direction</label>
            <select id="set-dir">
              <option value="rtl" ${s.numbering_direction === "rtl" ? "selected" : ""}>Right → Left (A1–A9 right, A10–A18 left — matches photo)</option>
              <option value="ltr" ${s.numbering_direction === "ltr" ? "selected" : ""}>Left → Right (A1–A9 left, A10–A18 right)</option>
            </select>
          </div>
          <div class="field">
            <label>Default Unit</label>
            <input type="text" id="set-unit" value="${esc(s.default_unit)}" placeholder="pcs, box, kg..." />
          </div>
          <div class="field">
            <label>FIFO Enforcement Policy</label>
            <select id="set-fifo-mode">
              <option value="strict" ${(s.fifo_mode || "strict") === "strict" ? "selected" : ""}>Strict (Block out-of-order picks unless override reason given)</option>
              <option value="warn" ${s.fifo_mode === "warn" ? "selected" : ""}>Warn (Show advisory warning, allow override)</option>
              <option value="off" ${s.fifo_mode === "off" ? "selected" : ""}>Off (Manual free picking)</option>
            </select>
          </div>
          <div class="field">
            <label>Stock Rotation Method</label>
            <select id="set-rotation">
              <option value="fifo" ${(s.rotation_policy || "fifo") === "fifo" ? "selected" : ""}>FIFO — First-In, First-Out (Oldest Received Date)</option>
              <option value="fefo" ${s.rotation_policy === "fefo" ? "selected" : ""}>FEFO — First-Expired, First-Out (Earliest Expiry Date)</option>
            </select>
          </div>
          <div class="field">
            <label>Currency Symbol (Valuation / COGS)</label>
            <input type="text" id="set-currency" value="${esc(s.currency_symbol || "₹")}" maxlength="4" style="width:100px" />
          </div>
          <div class="field">
            <label>Slow-Moving Threshold (days)</label>
            <input type="number" id="set-slow" min="1" max="3650" value="${Number(s.slow_moving_days || 60)}" />
          </div>
          <div class="field full" style="display:flex;justify-content:flex-start;margin-top:4px">
            <button class="btn btn-primary" id="btn-save-settings">Save Settings</button>
          </div>
        </div>

        <hr style="border:none;border-top:1px solid var(--border);margin:18px 0" />
        <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center">
          <button class="btn btn-outline btn-sm" id="btn-tools-sample">Load Sample Data (if empty)</button>
          <button class="btn btn-danger btn-sm" id="btn-tools-clear">Clear All Inventory Entries</button>
          <span style="font-size:12px;color:var(--muted)">Rack layout (A–H, 3,186 bins) is always preserved.</span>
        </div>
      </div>
    `;

    // CSV import handler
    $("#btn-import-csv").addEventListener("click", async () => {
      const file = $("#csv-file-input").files[0];
      if (!file) { toast("Please select a CSV file first", "warn"); return; }
      const text = await file.text();
      try {
        const res = await api("/api/import/csv", { method: "POST", body: JSON.stringify({ csv_text: text }) });
        $("#csv-import-result").innerHTML = `
          <div class="badge badge-green">Imported ${res.imported} item(s)</div>
          ${res.error_count > 0 ? `<div style="color:var(--red);margin-top:6px">Skipped ${res.error_count} row(s):<br/>${res.errors.slice(0, 8).map(esc).join("<br/>")}</div>` : ""}
        `;
        toast(`Imported ${res.imported} items from CSV`);
        await refreshCurrentView();
      } catch (e) {
        toast(e.message, "error");
      }
    });

    // Label generator handler
    let generatedLabels = [];
    $("#btn-gen-labels").addEventListener("click", async () => {
      const rc = $("#lbl-row").value;
      const bFrom = Number($("#lbl-bay-from").value || 1);
      const bTo = Number($("#lbl-bay-to").value || bFrom);
      const posFilter = $("#lbl-pos").value;
      const data = await api(`/api/rows/${encodeURIComponent(rc)}/rack`);
      generatedLabels = data.locations.filter(
        (l) => l.bay_no >= bFrom && l.bay_no <= bTo && (posFilter === "ALL" || l.position === posFilter)
      );
      const preview = $("#lbl-preview");
      preview.innerHTML = generatedLabels
        .slice(0, 36)
        .map(
          (l) => `
        <div class="label-card">
          <div class="lc-row">ROW ${esc(l.row_code)} · F${l.floor_no}</div>
          <div class="lc-code">${esc(l.location_code)}</div>
          ${makeBarcodeSvg(l.location_code.replace(/\s+/g, ""), 34)}
          <div class="lc-sub">Bay ${l.bay_no} · ${esc(l.section_code)}</div>
        </div>`
        )
        .join("");
      if (generatedLabels.length > 36) {
        preview.insertAdjacentHTML("beforeend", `<div style="grid-column:1/-1;text-align:center;font-size:12px;color:var(--muted)">Showing first 36 of ${generatedLabels.length} labels (all ${generatedLabels.length} will print).</div>`);
      }
      $("#btn-print-labels").disabled = generatedLabels.length === 0;
    });
    $("#btn-print-labels").addEventListener("click", () => {
      if (generatedLabels.length) printLabelsForLocations(generatedLabels);
    });

    // Settings save
    $("#btn-save-settings").addEventListener("click", async () => {
      try {
        const updated = await api("/api/settings", {
          method: "PUT",
          body: JSON.stringify({
            warehouse_name: $("#set-name").value.trim(),
            mezzanine_start_floor: Number($("#set-mezz").value),
            numbering_direction: $("#set-dir").value,
            default_unit: $("#set-unit").value.trim() || "pcs",
            fifo_mode: $("#set-fifo-mode").value,
            rotation_policy: $("#set-rotation").value,
            currency_symbol: $("#set-currency").value.trim() || "₹",
            slow_moving_days: Number($("#set-slow").value || 60),
          }),
        });
        STATE.settings = updated;
        toast("Settings saved");
        await refreshCurrentView();
      } catch (e) {
        toast(e.message, "error");
      }
    });

    $("#btn-tools-sample").addEventListener("click", async () => {
      const res = await api("/api/seed-sample", { method: "POST" });
      toast(res.message);
      await refreshCurrentView();
    });
    $("#btn-tools-clear").addEventListener("click", async () => {
      if (!confirm("Are you sure you want to delete ALL inventory items and movement logs? (Rack layout A–H will stay intact.)")) return;
      try {
        const res = await api("/api/clear-inventory", { method: "POST", body: JSON.stringify({ confirm: "CLEAR" }) });
        toast(res.message);
        await refreshCurrentView();
      } catch (e) {
        toast(e.message, "error");
      }
    });
  }

  // ---------- SLOT INSPECTOR DRAWER ----------
  async function openSlotDrawer(locCode) {
    STATE.drawerLocationCode = locCode;
    $("#drawer-backdrop").classList.remove("hidden");
    $("#slot-drawer").classList.remove("hidden");
    $("#drawer-title").textContent = locCode;
    $("#drawer-body").innerHTML = `<div class="empty-state">Loading slot details…</div>`;

    try {
      const loc = await api(`/api/locations/${encodeURIComponent(locCode)}`);
      renderDrawerContent(loc);
    } catch (e) {
      $("#drawer-body").innerHTML = `<div class="empty-state" style="color:var(--red)">${esc(e.message)}</div>`;
    }
  }

  function closeSlotDrawer() {
    STATE.drawerLocationCode = null;
    $("#drawer-backdrop").classList.add("hidden");
    $("#slot-drawer").classList.add("hidden");
  }

  function renderDrawerContent(loc) {
    $("#drawer-title").textContent = loc.location_code;
    $("#drawer-eyebrow").textContent = `ROW ${loc.row_code} · BAY ${loc.bay_no} · FLOOR ${loc.floor_no} (${loc.zone.toUpperCase()})`;

    const siblingsHtml = loc.siblings
      .map(
        (s) => `
      <button class="sibling-btn ${s.position === loc.position ? "active" : ""}" data-sib="${esc(s.location_code)}">
        ${s.position}
        <span class="sb-meta">${s.is_blocked ? "Blocked" : s.item_count > 0 ? `${s.item_count} item · ${fmt(s.total_qty)}` : "Empty"}</span>
      </button>`
      )
      .join("");

    const itemsHtml =
      loc.items.length === 0
        ? `<div class="empty-state" style="padding:20px;border:1.5px dashed var(--border);border-radius:8px;margin-bottom:14px">
            <h3>Slot is Empty</h3>
            <p style="margin:0 0 10px">No material stored at ${esc(loc.location_code)}</p>
            <button class="btn btn-primary btn-sm" id="dr-add-empty">+ Add Stock Here</button>
          </div>`
        : loc.items
            .map((it) => {
              const isLow = Number(it.min_stock) > 0 && Number(it.quantity) <= Number(it.min_stock);
              const fifoBadge = it.fifo_rank === 1 && it.fifo_total_batches > 1
                ? `<span class="badge badge-green" style="margin-left:4px">FIFO #1 · PICK FIRST</span>`
                : it.fifo_rank > 1
                  ? `<span class="badge badge-slate" style="margin-left:4px">FIFO #${it.fifo_rank}</span>`
                  : "";
              const olderWarn = it.older_location_code
                ? `<div class="fifo-alert-box" style="margin:6px 0 8px;padding:7px 9px;font-size:11.5px">
                    ⚠ <strong>Older batch exists:</strong> <span class="loc-pill" style="font-size:10px;padding:1px 5px" data-sib="${esc(it.older_location_code)}">${esc(it.older_location_code)}</span>
                    (received ${esc(it.older_received_date)}, ${fmt(it.older_qty)} ${esc(it.unit)}).
                   </div>`
                : "";
              return `
          <div class="item-card">
            <div class="item-card-top">
              <div>
                <div class="item-card-name">${esc(it.item_name)} ${isLow ? `<span class="badge badge-amber">LOW</span>` : ""}${fifoBadge}</div>
                ${it.sku ? `<div style="font-size:11.5px;color:var(--muted)">SKU: <code>${esc(it.sku)}</code></div>` : ""}
              </div>
              <div class="item-card-qty">${fmt(it.quantity)} ${esc(it.unit)}</div>
            </div>
            <div class="item-card-meta">
              ${it.received_date ? `<span>Received: <strong>${esc(it.received_date)}</strong> ${ageBadge(it.age_days)}</span>` : ""}
              ${it.category ? `<span>Category: <strong>${esc(it.category)}</strong></span>` : ""}
              ${it.batch_no ? `<span>Batch: <strong>${esc(it.batch_no)}</strong></span>` : ""}
              ${it.supplier ? `<span>Supplier: <strong>${esc(it.supplier)}</strong></span>` : ""}
              ${it.min_stock > 0 ? `<span>Min: <strong>${fmt(it.min_stock)}</strong></span>` : ""}
              ${it.notes ? `<span>Note: ${esc(it.notes)}</span>` : ""}
            </div>
            ${olderWarn}
            <div class="item-card-actions">
              <button class="btn btn-success btn-xs" data-in="${it.id}">+ In</button>
              <button class="btn btn-outline btn-xs" data-out="${it.id}">− Out</button>
              <button class="btn btn-outline btn-xs" data-move="${it.id}">⇄ Move</button>
              <button class="btn btn-outline btn-xs" data-edit="${it.id}">✎ Edit</button>
              <button class="btn btn-danger btn-xs" data-del="${it.id}">Delete</button>
            </div>
          </div>`;
            })
            .join("");

    const historyHtml =
      loc.history.length === 0
        ? `<div style="font-size:12px;color:var(--muted)">No activity yet for this slot.</div>`
        : loc.history
            .slice(0, 8)
            .map(
              (h) => `
          <div style="display:flex;justify-content:space-between;gap:8px;padding:6px 0;border-bottom:1px solid #f1f5f9;font-size:12px">
            <div>${actionBadge(h.action)} <strong>${esc(h.item_name)}</strong> (${h.qty_change > 0 ? "+" : ""}${fmt(h.qty_change)})</div>
            <div style="color:var(--muted);white-space:nowrap">${esc(h.created_at.slice(5, 16))}</div>
          </div>`
            )
            .join("");

    $("#drawer-body").innerHTML = `
      <div class="drawer-meta-grid">
        <div class="meta-box"><div class="mb-k">Section</div><div class="mb-v">${esc(loc.section_code)}</div></div>
        <div class="meta-box"><div class="mb-k">Bay / Block</div><div class="mb-v">${loc.bay_no} / B${loc.block_no}</div></div>
        <div class="meta-box"><div class="mb-k">Floor</div><div class="mb-v">F${loc.floor_no} ${loc.zone === "Mezzanine" ? "Mezz" : "Gnd"}</div></div>
      </div>

      <div style="font-size:11px;font-weight:700;color:var(--muted);text-transform:uppercase;margin-bottom:5px">Switch Position in ${esc(loc.section_code)}</div>
      <div class="sibling-switcher">${siblingsHtml}</div>

      <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:16px">
        <button class="btn btn-primary btn-sm" id="dr-add">+ Add Stock</button>
        <button class="btn btn-outline btn-sm" id="dr-print">🖨 Print Label</button>
        <button class="btn btn-outline btn-sm" id="dr-jump-rack">See on Rack</button>
        <button class="btn btn-outline btn-sm" id="dr-toggle-block">${loc.is_blocked ? "Unblock Slot" : "Block Slot"}</button>
      </div>

      <div style="font-size:12px;font-weight:700;color:var(--steel-800);margin-bottom:8px">Stored Materials (${loc.items.length})</div>
      ${itemsHtml}

      <div style="margin-top:16px">
        <div class="field" style="margin-bottom:8px">
          <label>Location Note (e.g. "Heavy items only", "Fragile")</label>
          <div style="display:flex;gap:6px">
            <input type="text" id="dr-loc-note" value="${esc(loc.notes || "")}" style="flex:1" placeholder="Optional rack note..." />
            <button class="btn btn-outline btn-sm" id="dr-save-note">Save</button>
          </div>
        </div>
      </div>

      <div style="margin-top:16px">
        <div style="font-size:12px;font-weight:700;color:var(--steel-800);margin-bottom:6px">Recent Slot History</div>
        ${historyHtml}
      </div>
    `;

    $$("[data-sib]", $("#drawer-body")).forEach((b) =>
      b.addEventListener("click", () => openSlotDrawer(b.dataset.sib))
    );
    $("#dr-add").addEventListener("click", () => openAddStockModal(loc.location_code));
    $("#dr-add-empty")?.addEventListener("click", () => openAddStockModal(loc.location_code));
    $("#dr-print").addEventListener("click", () => printLabelsForLocations([loc]));
    $("#dr-jump-rack").addEventListener("click", () => {
      closeSlotDrawer();
      switchView("rack", { row: loc.row_code, highlightBay: loc.bay_no, highlightSerial: loc.serial_no });
    });
    $("#dr-toggle-block").addEventListener("click", async () => {
      await api(`/api/locations/${loc.id}`, {
        method: "PUT",
        body: JSON.stringify({ is_blocked: !loc.is_blocked }),
      });
      toast(loc.is_blocked ? "Slot unblocked" : "Slot marked as blocked");
      await openSlotDrawer(loc.location_code);
      await refreshCurrentView();
    });
    $("#dr-save-note").addEventListener("click", async () => {
      await api(`/api/locations/${loc.id}`, {
        method: "PUT",
        body: JSON.stringify({ notes: $("#dr-loc-note").value }),
      });
      toast("Location note saved");
    });

    const itemMap = Object.fromEntries(loc.items.map((x) => [x.id, x]));
    $$("[data-in]", $("#drawer-body")).forEach((b) => b.addEventListener("click", () => openAdjustModal(itemMap[b.dataset.in], "STOCK_IN", loc)));
    $$("[data-out]", $("#drawer-body")).forEach((b) => b.addEventListener("click", () => openAdjustModal(itemMap[b.dataset.out], "STOCK_OUT", loc)));
    $$("[data-move]", $("#drawer-body")).forEach((b) => b.addEventListener("click", () => openMoveModal(itemMap[b.dataset.move], loc)));
    $$("[data-edit]", $("#drawer-body")).forEach((b) => b.addEventListener("click", () => openEditItemModal(itemMap[b.dataset.edit], loc)));
    $$("[data-del]", $("#drawer-body")).forEach((b) =>
      b.addEventListener("click", async () => {
        const it = itemMap[b.dataset.del];
        if (!confirm(`Remove "${it.item_name}" (${fmt(it.quantity)} ${it.unit}) from ${loc.location_code}?`)) return;
        await api(`/api/items/${it.id}`, { method: "DELETE" });
        toast(`Removed ${it.item_name}`);
        await openSlotDrawer(loc.location_code);
        await refreshCurrentView();
      })
    );
  }

  // ---------- MODALS ----------
  function showModal(title, bodyHtml) {
    $("#modal-title").textContent = title;
    $("#modal-body").innerHTML = bodyHtml;
    $("#modal-backdrop").classList.remove("hidden");
  }
  function closeModal() {
    $("#modal-backdrop").classList.add("hidden");
    $("#modal-body").innerHTML = "";
  }

  async function buildCascadeLocationSelectors(prefix, prefillCode = "A - A1 - L") {
    const parts = prefillCode.split("-").map((x) => x.trim());
    const initRow = parts[0] || "A";
    const initSerial = (parts[1] || "1").replace(/[^0-9]/g, "") || "1";
    const initPos = parts[2] || "L";

    const rowOpts = STATE.rows.map((r) => `<option value="${r.row_code}" ${r.row_code === initRow ? "selected" : ""}>Row ${r.row_code}</option>`).join("");
    const serials = await getSerials(initRow);
    const serOpts = serials.map((s) => `<option value="${s.serial_no}" ${String(s.serial_no) === String(initSerial) ? "selected" : ""}>${s.section_code} (B${s.bay_no}·F${s.floor_no})</option>`).join("");

    const html = `
      <div style="display:grid;grid-template-columns:1fr 1.4fr 0.85fr;gap:8px">
        <div class="field">
          <label>Row (A–H)</label>
          <select id="${prefix}-row">${rowOpts}</select>
        </div>
        <div class="field">
          <label>Serial No</label>
          <select id="${prefix}-serial">${serOpts}</select>
        </div>
        <div class="field">
          <label>Pos (L/M/R)</label>
          <select id="${prefix}-pos">
            <option value="L" ${initPos === "L" ? "selected" : ""}>L</option>
            <option value="M" ${initPos === "M" ? "selected" : ""}>M</option>
            <option value="R" ${initPos === "R" ? "selected" : ""}>R</option>
          </select>
        </div>
      </div>
    `;
    const bind = () => {
      const rSel = $(`#${prefix}-row`);
      const sSel = $(`#${prefix}-serial`);
      rSel.addEventListener("change", async () => {
        const list = await getSerials(rSel.value);
        sSel.innerHTML = list.map((s) => `<option value="${s.serial_no}">${s.section_code} (B${s.bay_no}·F${s.floor_no})</option>`).join("");
      });
    };
    const getCode = () => {
      const r = $(`#${prefix}-row`).value;
      const s = $(`#${prefix}-serial`).value;
      const p = $(`#${prefix}-pos`).value;
      return `${r} - ${r}${s} - ${p}`;
    };
    return { html, bind, getCode };
  }

  async function openAddStockModal(prefillCode = "A - A1 - L") {
    const picker = await buildCascadeLocationSelectors("add", prefillCode);
    showModal(
      "Add Stock / Place Material",
      `
      <form id="form-add-stock">
        <div style="background:var(--steel-50);border:1px solid var(--border);border-radius:8px;padding:10px;margin-bottom:12px">
          <div style="font-size:11px;font-weight:700;color:var(--beam);text-transform:uppercase;margin-bottom:6px">Rack Location (Row → Serial → L/M/R)</div>
          ${picker.html}
        </div>
        <div class="form-grid">
          <div class="field full">
            <label>Item / Material Name *</label>
            <input type="text" id="add-name" required placeholder="e.g. Hex Bolt M10×40 (SS)" autofocus />
          </div>
          <div class="field">
            <label>SKU / Part Code</label>
            <input type="text" id="add-sku" placeholder="e.g. FST-M10-40" />
          </div>
          <div class="field">
            <label>Category</label>
            <input type="text" id="add-cat" placeholder="e.g. Electrical, Fasteners..." list="cat-datalist" />
            <datalist id="cat-datalist">${STATE.categories.map((c) => `<option value="${esc(c)}">`).join("")}</datalist>
          </div>
          <div class="field">
            <label>Quantity *</label>
            <input type="number" step="any" min="0" id="add-qty" value="1" required />
          </div>
          <div class="field">
            <label>Unit</label>
            <input type="text" id="add-unit" value="${esc(STATE.settings.default_unit || "pcs")}" />
          </div>
          <div class="field">
            <label>Min Stock Alert (0 = off)</label>
            <input type="number" step="any" min="0" id="add-min" value="0" />
          </div>
          <div class="field">
            <label>Batch / Lot No</label>
            <div style="display:flex;gap:5px">
              <input type="text" id="add-batch" placeholder="Optional" style="flex:1" />
              <button type="button" class="btn btn-outline btn-sm" id="add-auto-lot" title="Generate unique lot ID">Auto</button>
            </div>
          </div>
          <div class="field">
            <label>Received Date (FIFO)</label>
            <input type="date" id="add-received" value="${todayDateStr()}" />
          </div>
          <div class="field">
            <label>Expiry Date (FEFO, optional)</label>
            <input type="date" id="add-expiry" />
          </div>
          <div class="field">
            <label>Unit Cost (${esc(STATE.settings.currency_symbol || "₹")}, optional)</label>
            <input type="number" step="any" min="0" id="add-cost" value="0" placeholder="0" />
          </div>
          <div class="field">
            <label>Supplier / Vendor</label>
            <input type="text" id="add-supplier" placeholder="Optional" />
          </div>
          <div class="field">
            <label>Operator / Entered By</label>
            <input type="text" id="add-operator" placeholder="Optional" />
          </div>
          <div class="field full">
            <label>Notes / Remarks</label>
            <textarea id="add-notes" rows="2" placeholder="Optional remarks"></textarea>
          </div>
        </div>
        <div class="modal-footer">
          <button type="button" class="btn btn-outline" id="m-cancel">Cancel</button>
          <button type="submit" class="btn btn-primary">Save to Rack</button>
        </div>
      </form>
      `
    );
    picker.bind();
    $("#m-cancel").addEventListener("click", closeModal);
    $("#add-auto-lot").addEventListener("click", async () => {
      try {
        const res = await api("/api/fifo/next-lot");
        $("#add-batch").value = res.lot_no;
      } catch (e) { toast(e.message, "error"); }
    });
    $("#form-add-stock").addEventListener("submit", async (e) => {
      e.preventDefault();
      const locCode = picker.getCode();
      try {
        await api("/api/items", {
          method: "POST",
          body: JSON.stringify({
            location_code: locCode,
            item_name: $("#add-name").value.trim(),
            sku: $("#add-sku").value.trim(),
            category: $("#add-cat").value.trim(),
            quantity: Number($("#add-qty").value),
            unit: $("#add-unit").value.trim() || "pcs",
            min_stock: Number($("#add-min").value || 0),
            batch_no: $("#add-batch").value.trim(),
            received_date: $("#add-received").value,
            expiry_date: $("#add-expiry").value,
            unit_cost: Number($("#add-cost").value || 0),
            supplier: $("#add-supplier").value.trim(),
            operator: $("#add-operator").value.trim(),
            notes: $("#add-notes").value.trim(),
          }),
        });
        toast(`Saved to ${locCode}`);
        closeModal();
        if (STATE.drawerLocationCode) await openSlotDrawer(STATE.drawerLocationCode);
        await refreshCurrentView();
      } catch (err) {
        toast(err.message, "error");
      }
    });
  }

  function openAdjustModal(item, action, loc) {
    const isIn = action === "STOCK_IN";
    const fifoMode = STATE.settings.fifo_mode || "strict";
    const isViolation = !isIn && Boolean(item.older_location_code) && fifoMode !== "off";
    const isStrictLock = isViolation && fifoMode === "strict";
    const fifoWarn = isViolation
      ? `<div class="fifo-alert-box" style="${isStrictLock ? "border-color:var(--red);background:var(--red-light);color:#7f1d1d" : ""}">
          <strong>${isStrictLock ? "🔒 STRICT FIFO BLOCK:" : "⚠ FIFO Warning:"} Older stock exists!</strong><br/>
          Location <strong>${esc(item.older_location_code)}</strong> was received on <strong>${esc(item.older_received_date)}</strong> (${fmt(item.older_qty)} ${esc(item.unit)} available).
          For FIFO compliance, pick from there first.
          <div style="margin-top:8px;display:flex;gap:8px;flex-wrap:wrap;align-items:center">
            <button type="button" class="btn btn-dark btn-xs" id="adj-switch-fifo">Switch to FIFO Dispatch →</button>
          </div>
          <div style="margin-top:9px;padding-top:8px;border-top:1px dashed rgba(154,52,18,0.35)">
            <label style="display:flex;align-items:center;gap:6px;font-weight:700;cursor:pointer">
              <input type="checkbox" id="adj-override-chk" /> Override FIFO &amp; pick this newer batch anyway
            </label>
            <input type="text" id="adj-override-reason" placeholder="Required reason (e.g. Older lot damaged / customer requested batch)..." style="width:100%;margin-top:6px;padding:6px 8px;border-radius:6px;border:1px solid #cbd5e1;font-size:12px" disabled />
          </div>
        </div>`
      : "";
    showModal(
      isIn ? `Stock In — ${item.item_name}` : `Stock Out — ${item.item_name}`,
      `
      <form id="form-adj">
        ${fifoWarn}
        <div style="margin-bottom:12px;font-size:13px;color:var(--steel-700)">
          Location: <strong>${esc(loc.location_code)}</strong> · Current Qty: <strong>${fmt(item.quantity)} ${esc(item.unit)}</strong>
          ${item.received_date ? ` · Received: <strong>${esc(item.received_date)}</strong>` : ""}
        </div>
        <div class="form-grid">
          <div class="field">
            <label>${isIn ? "Quantity to Add *" : "Quantity to Remove *"}</label>
            <input type="number" step="any" min="0.001" ${!isIn ? `max="${item.quantity}"` : ""} id="adj-amt" value="1" required autofocus />
          </div>
          <div class="field">
            <label>Reference / Challan / PO</label>
            <input type="text" id="adj-ref" placeholder="Optional" />
          </div>
          <div class="field full">
            <label>Operator / Person</label>
            <input type="text" id="adj-op" placeholder="Who handled this?" />
          </div>
          <div class="field full">
            <label>Notes</label>
            <input type="text" id="adj-notes" placeholder="Optional reason" />
          </div>
          ${!isIn ? `<div class="field full"><label style="display:flex;align-items:center;gap:6px"><input type="checkbox" id="adj-rm" checked /> Remove entry if quantity reaches 0</label></div>` : ""}
        </div>
        <div class="modal-footer">
          <button type="button" class="btn btn-outline" id="m-cancel">Cancel</button>
          <button type="submit" class="btn ${isIn ? "btn-success" : "btn-primary"}">${isIn ? "Confirm Stock In" : "Confirm Stock Out"}</button>
        </div>
      </form>
      `
    );
    $("#m-cancel").addEventListener("click", closeModal);
    $("#adj-switch-fifo")?.addEventListener("click", () => {
      closeModal();
      closeSlotDrawer();
      switchView("fifo", { tab: "dispatch", item_name: item.item_name, sku: item.sku || "" });
    });
    const ovChk = $("#adj-override-chk");
    const ovReason = $("#adj-override-reason");
    const adjSubmitBtn = $("#form-adj button[type='submit']");
    if (isStrictLock && adjSubmitBtn) adjSubmitBtn.disabled = true;
    ovChk?.addEventListener("change", () => {
      if (ovReason) ovReason.disabled = !ovChk.checked;
      if (isStrictLock && adjSubmitBtn) adjSubmitBtn.disabled = !(ovChk.checked && ovReason.value.trim().length > 0);
    });
    ovReason?.addEventListener("input", () => {
      if (isStrictLock && adjSubmitBtn) adjSubmitBtn.disabled = !(ovChk.checked && ovReason.value.trim().length > 0);
    });
    $("#form-adj").addEventListener("submit", async (e) => {
      e.preventDefault();
      try {
        await api(`/api/items/${item.id}/adjust`, {
          method: "POST",
          body: JSON.stringify({
            action,
            amount: Number($("#adj-amt").value),
            reference: $("#adj-ref").value.trim(),
            operator: $("#adj-op").value.trim(),
            notes: $("#adj-notes").value.trim(),
            remove_if_zero: !isIn && $("#adj-rm")?.checked,
            override_fifo: Boolean(ovChk?.checked),
            override_reason: ovReason ? ovReason.value.trim() : "",
          }),
        });
        toast(`${isIn ? "Added" : "Removed"} ${$("#adj-amt").value} ${item.unit}`);
        closeModal();
        await openSlotDrawer(loc.location_code);
        await refreshCurrentView();
      } catch (err) {
        toast(err.message, "error");
      }
    });
  }

  async function openMoveModal(item, loc) {
    const picker = await buildCascadeLocationSelectors("mv", loc.location_code);
    showModal(
      `Move Item — ${item.item_name}`,
      `
      <form id="form-move">
        <div style="margin-bottom:12px;font-size:13px">
          From: <span class="loc-pill">${esc(loc.location_code)}</span> · Available: <strong>${fmt(item.quantity)} ${esc(item.unit)}</strong>
        </div>
        <div style="background:var(--steel-50);border:1px solid var(--border);border-radius:8px;padding:10px;margin-bottom:12px">
          <div style="font-size:11px;font-weight:700;color:var(--beam);text-transform:uppercase;margin-bottom:6px">Destination Location</div>
          ${picker.html}
        </div>
        <div class="form-grid">
          <div class="field">
            <label>Quantity to Move *</label>
            <input type="number" step="any" min="0.001" max="${item.quantity}" id="mv-qty" value="${item.quantity}" required />
          </div>
          <div class="field">
            <label>Operator</label>
            <input type="text" id="mv-op" placeholder="Optional" />
          </div>
          <div class="field full">
            <label>Notes</label>
            <input type="text" id="mv-notes" placeholder="Reason for transfer" />
          </div>
        </div>
        <div class="modal-footer">
          <button type="button" class="btn btn-outline" id="m-cancel">Cancel</button>
          <button type="submit" class="btn btn-primary">Move Stock</button>
        </div>
      </form>
      `
    );
    picker.bind();
    $("#m-cancel").addEventListener("click", closeModal);
    $("#form-move").addEventListener("submit", async (e) => {
      e.preventDefault();
      const target = picker.getCode();
      try {
        await api("/api/items/move", {
          method: "POST",
          body: JSON.stringify({
            item_id: item.id,
            target_location_code: target,
            quantity: Number($("#mv-qty").value),
            operator: $("#mv-op").value.trim(),
            notes: $("#mv-notes").value.trim(),
          }),
        });
        toast(`Moved to ${target}`);
        closeModal();
        await openSlotDrawer(target);
        await refreshCurrentView();
      } catch (err) {
        toast(err.message, "error");
      }
    });
  }

  function openEditItemModal(item, loc) {
    showModal(
      `Edit Item — ${loc.location_code}`,
      `
      <form id="form-edit">
        <div class="form-grid">
          <div class="field full">
            <label>Item Name *</label>
            <input type="text" id="ed-name" value="${esc(item.item_name)}" required />
          </div>
          <div class="field">
            <label>SKU</label>
            <input type="text" id="ed-sku" value="${esc(item.sku)}" />
          </div>
          <div class="field">
            <label>Category</label>
            <input type="text" id="ed-cat" value="${esc(item.category)}" />
          </div>
          <div class="field">
            <label>Quantity</label>
            <input type="number" step="any" min="0" id="ed-qty" value="${item.quantity}" required />
          </div>
          <div class="field">
            <label>Unit</label>
            <input type="text" id="ed-unit" value="${esc(item.unit)}" />
          </div>
          <div class="field">
            <label>Min Stock Alert</label>
            <input type="number" step="any" min="0" id="ed-min" value="${item.min_stock}" />
          </div>
          <div class="field">
            <label>Batch No</label>
            <input type="text" id="ed-batch" value="${esc(item.batch_no)}" />
          </div>
          <div class="field">
            <label>Received Date (for FIFO)</label>
            <input type="date" id="ed-received" value="${esc(item.received_date || todayDateStr())}" />
          </div>
          <div class="field">
            <label>Expiry Date (FEFO)</label>
            <input type="date" id="ed-expiry" value="${esc(item.expiry_date || "")}" />
          </div>
          <div class="field">
            <label>Unit Cost (${esc(STATE.settings.currency_symbol || "₹")})</label>
            <input type="number" step="any" min="0" id="ed-cost" value="${Number(item.unit_cost || 0)}" />
          </div>
          <div class="field">
            <label>Supplier</label>
            <input type="text" id="ed-supplier" value="${esc(item.supplier)}" />
          </div>
          <div class="field full">
            <label>Notes</label>
            <textarea id="ed-notes" rows="2">${esc(item.notes)}</textarea>
          </div>
        </div>
        <div class="modal-footer">
          <button type="button" class="btn btn-outline" id="m-cancel">Cancel</button>
          <button type="submit" class="btn btn-primary">Save Changes</button>
        </div>
      </form>
      `
    );
    $("#m-cancel").addEventListener("click", closeModal);
    $("#form-edit").addEventListener("submit", async (e) => {
      e.preventDefault();
      try {
        await api(`/api/items/${item.id}`, {
          method: "PUT",
          body: JSON.stringify({
            item_name: $("#ed-name").value.trim(),
            sku: $("#ed-sku").value.trim(),
            category: $("#ed-cat").value.trim(),
            quantity: Number($("#ed-qty").value),
            unit: $("#ed-unit").value.trim() || "pcs",
            min_stock: Number($("#ed-min").value || 0),
            batch_no: $("#ed-batch").value.trim(),
            received_date: $("#ed-received").value,
            expiry_date: $("#ed-expiry").value,
            unit_cost: Number($("#ed-cost").value || 0),
            supplier: $("#ed-supplier").value.trim(),
            notes: $("#ed-notes").value.trim(),
          }),
        });
        toast("Item updated");
        closeModal();
        await openSlotDrawer(loc.location_code);
        await refreshCurrentView();
      } catch (err) {
        toast(err.message, "error");
      }
    });
  }

  // ---------- Global Events & Boot ----------
  function bindGlobalEvents() {
    $$(".nav-item").forEach((b) =>
      b.addEventListener("click", () => switchView(b.dataset.view))
    );
    $("#menu-btn").addEventListener("click", () => $("#sidebar").classList.toggle("open"));
    $("#btn-quick-add").addEventListener("click", () =>
      openAddStockModal(STATE.drawerLocationCode || `${STATE.rack.row} - ${STATE.rack.row}1 - L`)
    );
    $("#btn-quick-fifo")?.addEventListener("click", () => switchView("fifo"));
    $("#drawer-close").addEventListener("click", closeSlotDrawer);
    $("#drawer-backdrop").addEventListener("click", closeSlotDrawer);
    $("#modal-close").addEventListener("click", closeModal);
    $("#modal-backdrop").addEventListener("click", (e) => {
      if (e.target.id === "modal-backdrop") closeModal();
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        if (!$("#modal-backdrop").classList.contains("hidden")) closeModal();
        else if (!$("#slot-drawer").classList.contains("hidden")) closeSlotDrawer();
      }
    });

    const gs = $("#global-search");
    const gsClear = $("#global-search-clear");
    gs.addEventListener("input", () => {
      gsClear.classList.toggle("hidden", !gs.value);
    });
    gsClear.addEventListener("click", () => {
      gs.value = "";
      gsClear.classList.add("hidden");
      if (STATE.view === "lookup") {
        STATE.lookup.q = "";
        renderLookup();
      }
    });
    gs.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        const val = gs.value.trim();
        if (!val) return;
        // Direct jump if exact bin code typed (like A-A20-L, A - A20 - L, or A20L)
        const mFull = val.match(/^([a-h])\s*-?\s*([a-h])?(\d{1,3})\s*-?\s*([lmr])$/i);
        if (mFull) {
          const r = (mFull[2] || mFull[1]).toUpperCase();
          const num = parseInt(mFull[3], 10);
          const pos = mFull[4].toUpperCase();
          openSlotDrawer(`${r} - ${r}${num} - ${pos}`);
        } else {
          switchView("lookup", { row: "ALL", serial: "ALL", position: "ALL", status: "all", q: val, page: 1 });
        }
      }
    });
  }

  async function init() {
    bindGlobalEvents();
    try {
      const ov = await api("/api/overview");
      STATE.overview = ov;
      STATE.runtime = ov.runtime || "local";
      STATE.rows = ov.rows;
      STATE.settings = ov.settings;
      STATE.categories = ov.categories.map((c) => c.category).filter((c) => c !== "Uncategorized");
      $("#sidebar-warehouse-sub").textContent = `${STATE.settings.warehouse_name.slice(0, 22)}`;
      await renderDashboard();
    } catch (err) {
      $("#view-dashboard").innerHTML = `<div class="card" style="color:var(--red)">Failed to connect to backend: ${esc(err.message)}</div>`;
    }
  }

  init();
})();
