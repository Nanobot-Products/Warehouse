/**
 * RackTrack — Warehouse Rack Manager (Cloudflare Workers + D1 + Static Assets)
 *
 * Exact 8-row (A-H), 9-floor, 1,062-section (3,186 L/M/R bins) warehouse layout.
 * Zero external npm dependencies — pure ES module for Cloudflare Workers runtime.
 */

const ROW_SPECS = [
  ["A", 1, 16, "single-left",  4.0, [5, 5, 6], "Column 1 — Left Wall Single Rack"],
  ["B", 2, 15, "double-left",  4.0, [5, 5, 5], "Column 2 — Back-to-Back Pair 1 (Left)"],
  ["C", 3, 15, "double-right", 4.0, [5, 5, 5], "Column 3 — Back-to-Back Pair 1 (Right)"],
  ["D", 4, 13, "double-left",  4.0, [5, 5, 3], "Column 4 — Center Pair 2 (Left)"],
  ["E", 5, 13, "double-right", 4.0, [5, 5, 3], "Column 5 — Center Pair 2 (Right)"],
  ["F", 6, 15, "double-left",  4.0, [5, 5, 5], "Column 6 — Back-to-Back Pair 3 (Left)"],
  ["G", 7, 15, "double-right", 4.0, [5, 5, 5], "Column 7 — Back-to-Back Pair 3 (Right)"],
  ["H", 8, 16, "single-right", 4.0, [5, 5, 6], "Column 8 — Right Wall Single Rack"],
];

const FLOORS_PER_BAY = 9;
const POSITIONS = ["L", "M", "R"];
const EXPECTED_LOCATIONS = 3186;

const DEFAULT_SETTINGS = {
  warehouse_name: "Main Warehouse — A to H Racking",
  mezzanine_start_floor: "6",
  default_unit: "pcs",
  numbering_direction: "rtl",
  fifo_mode: "strict",         // strict | warn | off
  rotation_policy: "fifo",     // fifo | fefo
  currency_symbol: "₹",
  slow_moving_days: "60",
};

let _initialized = false;

// ---------- Utilities ----------

function nowIso() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
}

function todayIso() {
  return nowIso().slice(0, 10);
}

function calcAgeDays(dateStr) {
  const s = String(dateStr || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return 0;
  const then = Date.parse(`${s}T00:00:00Z`);
  const today = Date.parse(`${todayIso()}T00:00:00Z`);
  if (!Number.isFinite(then) || !Number.isFinite(today)) return 0;
  return Math.max(0, Math.round((today - then) / 86400000));
}

function dateDaysAgo(days) {
  const d = new Date(Date.now() - days * 86400000);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

function itemGroupKey(name, sku) {
  return `${String(name || "").trim().toLowerCase()}||${String(sku || "").trim().toLowerCase()}`;
}

function effectiveReceivedDate(row) {
  const r = String(row.received_date || "").trim().slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(r)) return r;
  return String(row.created_at || "").slice(0, 10) || todayIso();
}

function fifoCompare(a, b, policy = "fifo") {
  if (policy === "fefo") {
    const ea = String(a.expiry_date || "").trim().slice(0, 10);
    const eb = String(b.expiry_date || "").trim().slice(0, 10);
    const validA = /^\d{4}-\d{2}-\d{2}$/.test(ea);
    const validB = /^\d{4}-\d{2}-\d{2}$/.test(eb);
    if (validA && validB && ea !== eb) return ea < eb ? -1 : 1;
    if (validA !== validB) return validA ? -1 : 1; // Expiring stock picks before non-expiring
  }
  const da = effectiveReceivedDate(a);
  const db = effectiveReceivedDate(b);
  if (da !== db) return da < db ? -1 : 1;
  const ca = String(a.created_at || "");
  const cb = String(b.created_at || "");
  if (ca !== cb) return ca < cb ? -1 : 1;
  return Number(a.id || 0) - Number(b.id || 0);
}

function round2(n) {
  return Math.round(Number(n || 0) * 100) / 100;
}

function agingBucket(ageDays) {
  const d = Number(ageDays || 0);
  if (d <= 30) return "0-30";
  if (d <= 60) return "31-60";
  if (d <= 90) return "61-90";
  return "90+";
}

function sanitizeDateInput(val, fallback = "") {
  const s = String(val || "").trim().slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  return fallback || todayIso();
}

function normalizeCode(text) {
  return String(text || "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

function formatLocationCode(rowCode, serialNo, pos) {
  return `${rowCode} - ${rowCode}${serialNo} - ${pos}`;
}

function bayToBlock(bayNo, blocks) {
  let running = 0;
  for (let i = 0; i < blocks.length; i++) {
    running += blocks[i];
    if (bayNo <= running) return i + 1;
  }
  return blocks.length;
}

function jsonResp(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

function errResp(message, status = 400) {
  return jsonResp({ error: String(message) }, status);
}

function downloadResp(content, filename, contentType) {
  return new Response(content, {
    status: 200,
    headers: {
      "Content-Type": contentType,
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "no-store",
    },
  });
}

function csvEscape(v) {
  const s = String(v ?? "");
  if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

function toCsv(headers, rows) {
  const lines = [headers.map(csvEscape).join(",")];
  for (const r of rows) lines.push(r.map(csvEscape).join(","));
  return "\ufeff" + lines.join("\r\n");
}

function parseCsvRows(csvText) {
  const clean = String(csvText || "").replace(/^\ufeff/, "");
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    const next = clean[i + 1];
    if (inQuotes) {
      if (ch === '"' && next === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\n") {
      row.push(field);
      if (row.some((c) => c.trim() !== "")) rows.push(row);
      row = [];
      field = "";
    } else if (ch !== "\r") {
      field += ch;
    }
  }
  row.push(field);
  if (row.some((c) => c.trim() !== "")) rows.push(row);
  return rows;
}

function round3(n) {
  return Math.round(Number(n || 0) * 1000) / 1000;
}

function sqlStr(s) {
  return `'${String(s).replace(/'/g, "''")}'`;
}

// Constant-time string comparison for Basic Auth
function safeEqual(a, b) {
  const ab = new TextEncoder().encode(String(a));
  const bb = new TextEncoder().encode(String(b));
  if (ab.length !== bb.length) return false;
  let diff = 0;
  for (let i = 0; i < ab.length; i++) diff |= ab[i] ^ bb[i];
  return diff === 0;
}

function checkBasicAuth(request, env) {
  const expectedPass = env.APP_PASSWORD;
  if (!expectedPass) return null; // Auth disabled unless secret is configured
  const expectedUser = env.APP_USERNAME || "admin";

  const header = request.headers.get("Authorization") || "";
  if (header.startsWith("Basic ")) {
    try {
      const decoded = atob(header.slice(6).trim());
      const idx = decoded.indexOf(":");
      if (idx !== -1) {
        const user = decoded.slice(0, idx);
        const pass = decoded.slice(idx + 1);
        if (safeEqual(user, expectedUser) && safeEqual(pass, expectedPass)) {
          return null;
        }
      }
    } catch {
      // fall through to 401
    }
  }
  return new Response("Authentication required", {
    status: 401,
    headers: { "WWW-Authenticate": 'Basic realm="RackTrack Warehouse"' },
  });
}

// ---------- D1 Auto-Init & Auto-Seed ----------

async function ensureInitialized(db) {
  if (_initialized) return;

  // Ensure tables exist even if user deployed without running migrations first
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)`),
    db.prepare(`CREATE TABLE IF NOT EXISTS rows_config (
      row_code TEXT PRIMARY KEY, col_index INTEGER NOT NULL, bays INTEGER NOT NULL,
      rack_type TEXT NOT NULL, width_ft REAL NOT NULL, blocks_json TEXT NOT NULL, description TEXT NOT NULL
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS locations (
      id INTEGER PRIMARY KEY AUTOINCREMENT, location_code TEXT UNIQUE NOT NULL, norm_code TEXT NOT NULL,
      row_code TEXT NOT NULL, serial_no INTEGER NOT NULL, section_code TEXT NOT NULL,
      bay_no INTEGER NOT NULL, block_no INTEGER NOT NULL, floor_no INTEGER NOT NULL,
      position TEXT NOT NULL, notes TEXT DEFAULT '', is_blocked INTEGER DEFAULT 0,
      FOREIGN KEY (row_code) REFERENCES rows_config(row_code)
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS inventory_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT, location_id INTEGER NOT NULL, item_name TEXT NOT NULL,
      sku TEXT DEFAULT '', category TEXT DEFAULT '', quantity REAL NOT NULL DEFAULT 0,
      unit TEXT DEFAULT 'pcs', min_stock REAL DEFAULT 0, batch_no TEXT DEFAULT '',
      supplier TEXT DEFAULT '', expiry_date TEXT DEFAULT '', received_date TEXT DEFAULT '',
      unit_cost REAL DEFAULT 0, notes TEXT DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      FOREIGN KEY (location_id) REFERENCES locations(id) ON DELETE CASCADE
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS movements (
      id INTEGER PRIMARY KEY AUTOINCREMENT, location_id INTEGER, location_code TEXT NOT NULL,
      item_id INTEGER, item_name TEXT NOT NULL, sku TEXT DEFAULT '', action TEXT NOT NULL,
      qty_change REAL DEFAULT 0, qty_before REAL DEFAULT 0, qty_after REAL DEFAULT 0,
      reference TEXT DEFAULT '', operator TEXT DEFAULT '', notes TEXT DEFAULT '', created_at TEXT NOT NULL
    )`),
    db.prepare(`CREATE INDEX IF NOT EXISTS idx_loc_row ON locations(row_code)`),
    db.prepare(`CREATE INDEX IF NOT EXISTS idx_loc_row_serial ON locations(row_code, serial_no)`),
    db.prepare(`CREATE INDEX IF NOT EXISTS idx_loc_row_bay ON locations(row_code, bay_no)`),
    db.prepare(`CREATE INDEX IF NOT EXISTS idx_loc_norm ON locations(norm_code)`),
    db.prepare(`CREATE INDEX IF NOT EXISTS idx_items_loc ON inventory_items(location_id)`),
    db.prepare(`CREATE INDEX IF NOT EXISTS idx_mov_created ON movements(created_at DESC)`),
  ]);

  // Safe FIFO upgrade for existing D1 databases (preserves all existing items)
  const colInfo = await db.prepare("PRAGMA table_info(inventory_items)").all();
  const colNames = new Set((colInfo.results || []).map((c) => c.name));
  if (!colNames.has("received_date")) {
    await db.prepare("ALTER TABLE inventory_items ADD COLUMN received_date TEXT DEFAULT ''").run();
  }
  if (!colNames.has("unit_cost")) {
    await db.prepare("ALTER TABLE inventory_items ADD COLUMN unit_cost REAL DEFAULT 0").run();
  }
  await db.batch([
    db.prepare("UPDATE inventory_items SET received_date = SUBSTR(created_at, 1, 10) WHERE received_date IS NULL OR TRIM(received_date) = ''"),
    db.prepare("UPDATE inventory_items SET unit_cost = 0 WHERE unit_cost IS NULL"),
    db.prepare("CREATE INDEX IF NOT EXISTS idx_items_fifo ON inventory_items(received_date, created_at)"),
  ]);

  // Seed default settings + row configs
  const cfgStmts = Object.entries(DEFAULT_SETTINGS).map(([k, v]) =>
    db.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)").bind(k, v)
  );
  for (const [rc, colIdx, bays, rackType, widthFt, blocks, desc] of ROW_SPECS) {
    cfgStmts.push(
      db.prepare(
        `INSERT OR IGNORE INTO rows_config (row_code, col_index, bays, rack_type, width_ft, blocks_json, description)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      ).bind(rc, colIdx, bays, rackType, widthFt, JSON.stringify(blocks), desc)
    );
  }
  await db.batch(cfgStmts);

  // Check if all 3,186 bins are seeded
  const cntRow = await db.prepare("SELECT COUNT(*) AS cnt FROM locations").first();
  if ((cntRow?.cnt || 0) < EXPECTED_LOCATIONS) {
    const tuples = [];
    for (const [rc, , bays, , , blocks] of ROW_SPECS) {
      for (let bayNo = 1; bayNo <= bays; bayNo++) {
        const blockNo = bayToBlock(bayNo, blocks);
        for (let floorNo = 1; floorNo <= FLOORS_PER_BAY; floorNo++) {
          const serialNo = (bayNo - 1) * FLOORS_PER_BAY + floorNo;
          const sectionCode = `${rc}${serialNo}`;
          for (const pos of POSITIONS) {
            const locCode = formatLocationCode(rc, serialNo, pos);
            tuples.push(
              `(${sqlStr(locCode)},${sqlStr(normalizeCode(locCode))},${sqlStr(rc)},${serialNo},${sqlStr(sectionCode)},${bayNo},${blockNo},${floorNo},${sqlStr(pos)})`
            );
          }
        }
      }
    }
    const seedStmts = [];
    const CHUNK = 100;
    for (let i = 0; i < tuples.length; i += CHUNK) {
      seedStmts.push(
        db.prepare(
          `INSERT OR IGNORE INTO locations
            (location_code, norm_code, row_code, serial_no, section_code, bay_no, block_no, floor_no, position)
           VALUES ${tuples.slice(i, i + CHUNK).join(",")}`
        )
      );
    }
    await db.batch(seedStmts);
  }

  _initialized = true;
}

// ---------- Shared Data Helpers ----------

async function getSettings(db) {
  const { results } = await db.prepare("SELECT key, value FROM settings").all();
  const data = { ...DEFAULT_SETTINGS };
  for (const r of results || []) data[r.key] = r.value;
  const n = parseInt(data.mezzanine_start_floor, 10);
  data.mezzanine_start_floor = Number.isFinite(n) ? Math.max(1, Math.min(10, n)) : 6;
  const sm = parseInt(data.slow_moving_days, 10);
  data.slow_moving_days = Number.isFinite(sm) ? Math.max(1, Math.min(3650, sm)) : 60;
  if (!["strict", "warn", "off"].includes(data.fifo_mode)) data.fifo_mode = "strict";
  if (!["fifo", "fefo"].includes(data.rotation_policy)) data.rotation_policy = "fifo";
  if (!data.currency_symbol) data.currency_symbol = "₹";
  return data;
}

async function getRowsList(db) {
  const { results } = await db.prepare("SELECT * FROM rows_config ORDER BY col_index ASC").all();
  return (results || []).map((r) => ({
    row_code: r.row_code,
    col_index: r.col_index,
    bays: r.bays,
    sections: r.bays * FLOORS_PER_BAY,
    bins: r.bays * FLOORS_PER_BAY * 3,
    rack_type: r.rack_type,
    width_ft: r.width_ft,
    blocks: JSON.parse(r.blocks_json),
    description: r.description,
  }));
}

function movementStmt(db, m) {
  return db.prepare(
    `INSERT INTO movements
      (location_id, location_code, item_id, item_name, sku, action,
       qty_change, qty_before, qty_after, reference, operator, notes, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(
    m.location_id ?? null,
    m.location_code || "",
    m.item_id ?? null,
    m.item_name || "",
    m.sku || "",
    m.action || "ADJUST",
    Number(m.qty_change || 0),
    Number(m.qty_before || 0),
    Number(m.qty_after || 0),
    m.reference || "",
    m.operator || "",
    m.notes || "",
    nowIso()
  );
}

async function resolveLocation(db, body) {
  let loc = null;
  if (body.location_id) {
    loc = await db.prepare("SELECT * FROM locations WHERE id = ?").bind(Number(body.location_id)).first();
  } else {
    const ref = String(body.location_code || "").trim();
    if (!ref) throw new Error("location_id or location_code is required");
    loc = await db
      .prepare("SELECT * FROM locations WHERE norm_code = ? OR UPPER(location_code) = UPPER(?)")
      .bind(normalizeCode(ref), ref)
      .first();
  }
  if (!loc) throw new Error("Target rack location not found");
  return loc;
}

// ---------- Endpoint Handlers ----------

async function handleOverview(db) {
  const settings = await getSettings(db);
  const mezzStart = settings.mezzanine_start_floor;
  const rowsCfg = await getRowsList(db);

  const [
    totalBinsRow,
    totalSecRow,
    blockedRow,
    occRow,
    itemRecRow,
    uniqueRow,
    qtyRow,
    lowRow,
    gOccRow,
    gTotRow,
    mOccRow,
    mTotRow,
    rowAgg,
    rowBlkAgg,
    catAgg,
    movAgg,
    oldestAgg,
  ] = await db.batch([
    db.prepare("SELECT COUNT(*) AS v FROM locations"),
    db.prepare("SELECT COUNT(DISTINCT section_code) AS v FROM locations"),
    db.prepare("SELECT COUNT(*) AS v FROM locations WHERE is_blocked = 1"),
    db.prepare("SELECT COUNT(DISTINCT location_id) AS v FROM inventory_items"),
    db.prepare("SELECT COUNT(*) AS v FROM inventory_items"),
    db.prepare("SELECT COUNT(DISTINCT LOWER(TRIM(item_name))) AS v FROM inventory_items"),
    db.prepare("SELECT COALESCE(SUM(quantity), 0) AS v FROM inventory_items"),
    db.prepare("SELECT COUNT(*) AS v FROM inventory_items WHERE min_stock > 0 AND quantity <= min_stock"),
    db.prepare(`SELECT COUNT(DISTINCT i.location_id) AS v FROM inventory_items i JOIN locations l ON l.id = i.location_id WHERE l.floor_no < ?`).bind(mezzStart),
    db.prepare(`SELECT COUNT(*) AS v FROM locations WHERE floor_no < ?`).bind(mezzStart),
    db.prepare(`SELECT COUNT(DISTINCT i.location_id) AS v FROM inventory_items i JOIN locations l ON l.id = i.location_id WHERE l.floor_no >= ?`).bind(mezzStart),
    db.prepare(`SELECT COUNT(*) AS v FROM locations WHERE floor_no >= ?`).bind(mezzStart),
    db.prepare(`SELECT l.row_code, COUNT(DISTINCT i.location_id) AS occ, COUNT(i.id) AS rec_cnt, COALESCE(SUM(i.quantity), 0) AS qty_sum
                FROM locations l LEFT JOIN inventory_items i ON i.location_id = l.id GROUP BY l.row_code`),
    db.prepare(`SELECT row_code, COUNT(*) AS blk FROM locations WHERE is_blocked = 1 GROUP BY row_code`),
    db.prepare(`SELECT COALESCE(NULLIF(TRIM(category), ''), 'Uncategorized') AS category, COUNT(*) AS records, COALESCE(SUM(quantity), 0) AS total_qty
                FROM inventory_items GROUP BY 1 ORDER BY records DESC, total_qty DESC LIMIT 12`),
    db.prepare(`SELECT * FROM movements ORDER BY id DESC LIMIT 12`),
    db.prepare(`SELECT i.id, i.item_name, i.sku, i.quantity, i.unit, i.batch_no,
                       COALESCE(NULLIF(i.received_date, ''), SUBSTR(i.created_at, 1, 10)) AS received_date,
                       l.location_code
                FROM inventory_items i JOIN locations l ON l.id = i.location_id
                WHERE i.quantity > 0
                ORDER BY COALESCE(NULLIF(i.received_date, ''), SUBSTR(i.created_at, 1, 10)) ASC, i.created_at ASC, i.id ASC
                LIMIT 8`),
  ]);

  const rowMap = new Map();
  for (const r of rowAgg.results || []) rowMap.set(r.row_code, r);
  const blkMap = new Map();
  for (const r of rowBlkAgg.results || []) blkMap.set(r.row_code, r.blk);

  const rowsStats = rowsCfg.map((rc) => {
    const agg = rowMap.get(rc.row_code) || { occ: 0, rec_cnt: 0, qty_sum: 0 };
    const blk = blkMap.get(rc.row_code) || 0;
    return {
      ...rc,
      occupied_bins: agg.occ,
      empty_bins: Math.max(0, rc.bins - agg.occ - blk),
      blocked_bins: blk,
      item_records: agg.rec_cnt,
      total_qty: round3(agg.qty_sum),
      occupancy_pct: rc.bins ? Math.round((agg.occ / rc.bins) * 1000) / 10 : 0,
    };
  });

  const totalBins = totalBinsRow.results[0].v;
  const occupiedBins = occRow.results[0].v;
  const blockedBins = blockedRow.results[0].v;

  return {
    runtime: "cloudflare",
    settings,
    summary: {
      total_rows: 8,
      total_bays: rowsStats.reduce((s, r) => s + r.bays, 0),
      total_sections: totalSecRow.results[0].v,
      total_bins: totalBins,
      occupied_bins: occupiedBins,
      empty_bins: Math.max(0, totalBins - occupiedBins - blockedBins),
      blocked_bins: blockedBins,
      total_item_records: itemRecRow.results[0].v,
      unique_items: uniqueRow.results[0].v,
      total_qty: round3(qtyRow.results[0].v),
      low_stock_count: lowRow.results[0].v,
      occupancy_pct: totalBins ? Math.round((occupiedBins / totalBins) * 1000) / 10 : 0,
      ground_total: gTotRow.results[0].v,
      ground_occupied: gOccRow.results[0].v,
      mezz_total: mTotRow.results[0].v,
      mezz_occupied: mOccRow.results[0].v,
    },
    rows: rowsStats,
    categories: (catAgg.results || []).map((c) => ({ ...c, total_qty: round3(c.total_qty) })),
    recent_movements: movAgg.results || [],
    oldest_batches: (oldestAgg.results || []).map((b) => ({
      ...b,
      age_days: calcAgeDays(b.received_date),
    })),
  };
}

async function handleRowRack(db, rowCode) {
  const rc = rowCode.toUpperCase();
  const rowCfg = await db.prepare("SELECT * FROM rows_config WHERE row_code = ?").bind(rc).first();
  if (!rowCfg) throw new Error(`Unknown row: ${rc}`);
  const settings = await getSettings(db);

  const { results } = await db
    .prepare(
      `SELECT l.*,
              COUNT(i.id) AS item_count,
              COALESCE(SUM(i.quantity), 0) AS total_qty,
              SUM(CASE WHEN i.min_stock > 0 AND i.quantity <= i.min_stock THEN 1 ELSE 0 END) AS low_stock_count,
              GROUP_CONCAT(i.item_name, ' | ') AS item_preview,
              GROUP_CONCAT(COALESCE(NULLIF(i.sku, ''), ''), ' ') AS sku_preview
       FROM locations l
       LEFT JOIN inventory_items i ON i.location_id = l.id
       WHERE l.row_code = ?
       GROUP BY l.id
       ORDER BY l.bay_no ASC, l.floor_no ASC,
                CASE l.position WHEN 'L' THEN 1 WHEN 'M' THEN 2 ELSE 3 END ASC`
    )
    .bind(rc)
    .all();

  return {
    row: {
      row_code: rowCfg.row_code,
      col_index: rowCfg.col_index,
      bays: rowCfg.bays,
      sections: rowCfg.bays * FLOORS_PER_BAY,
      bins: rowCfg.bays * FLOORS_PER_BAY * 3,
      rack_type: rowCfg.rack_type,
      width_ft: rowCfg.width_ft,
      blocks: JSON.parse(rowCfg.blocks_json),
      description: rowCfg.description,
    },
    floors_per_bay: FLOORS_PER_BAY,
    mezzanine_start_floor: settings.mezzanine_start_floor,
    numbering_direction: settings.numbering_direction || "rtl",
    locations: results || [],
  };
}

async function handleRowSerials(db, rowCode) {
  const rc = rowCode.toUpperCase();
  const { results } = await db
    .prepare(
      `SELECT l.serial_no, l.section_code, l.bay_no, l.block_no, l.floor_no,
              COUNT(DISTINCT i.location_id) AS occupied_positions,
              COUNT(i.id) AS item_count,
              COALESCE(SUM(i.quantity), 0) AS total_qty,
              SUM(CASE WHEN l.position = 'L' AND EXISTS (SELECT 1 FROM inventory_items x WHERE x.location_id = l.id) THEN 1 ELSE 0 END) AS has_l,
              SUM(CASE WHEN l.position = 'M' AND EXISTS (SELECT 1 FROM inventory_items x WHERE x.location_id = l.id) THEN 1 ELSE 0 END) AS has_m,
              SUM(CASE WHEN l.position = 'R' AND EXISTS (SELECT 1 FROM inventory_items x WHERE x.location_id = l.id) THEN 1 ELSE 0 END) AS has_r
       FROM locations l
       LEFT JOIN inventory_items i ON i.location_id = l.id
       WHERE l.row_code = ?
       GROUP BY l.serial_no, l.section_code, l.bay_no, l.block_no, l.floor_no
       ORDER BY l.serial_no ASC`
    )
    .bind(rc)
    .all();
  return { serials: results || [] };
}

async function handleFloorplan(db) {
  const settings = await getSettings(db);
  const rows = await getRowsList(db);

  const [bayStats, blkStats] = await db.batch([
    db.prepare(
      `SELECT l.row_code, l.bay_no, l.block_no,
              MIN(l.serial_no) AS serial_min,
              MAX(l.serial_no) AS serial_max,
              COUNT(DISTINCT l.id) AS total_bins,
              COUNT(DISTINCT i.location_id) AS occupied_bins,
              COUNT(i.id) AS item_records,
              COALESCE(SUM(i.quantity), 0) AS total_qty,
              COUNT(DISTINCT CASE WHEN i.min_stock > 0 AND i.quantity <= i.min_stock THEN i.id END) AS low_stock_count
       FROM locations l
       LEFT JOIN inventory_items i ON i.location_id = l.id
       GROUP BY l.row_code, l.bay_no, l.block_no
       ORDER BY l.row_code ASC, l.bay_no ASC`
    ),
    db.prepare("SELECT row_code, bay_no, COUNT(*) AS blk FROM locations WHERE is_blocked = 1 GROUP BY row_code, bay_no"),
  ]);

  const blkMap = new Map();
  for (const b of blkStats.results || []) blkMap.set(`${b.row_code}:${b.bay_no}`, b.blk);

  const baysByRow = {};
  for (const r of rows) baysByRow[r.row_code] = [];
  for (const s of bayStats.results || []) {
    baysByRow[s.row_code].push({
      ...s,
      blocked_bins: blkMap.get(`${s.row_code}:${s.bay_no}`) || 0,
      occupancy_pct: s.total_bins ? Math.round((s.occupied_bins / s.total_bins) * 1000) / 10 : 0,
      total_qty: round3(s.total_qty),
    });
  }

  return {
    settings,
    rows,
    bays_by_row: baysByRow,
    warehouse: {
      width_ft: 62.0,
      length_ft: 210.5,
      panel_room: { width_ft: 22.0, length_ft: 12.0 },
      wall_clearance_ft: 2.0,
      aisle_ft: 6.5,
      single_rack_depth_ft: 4.0,
      double_rack_depth_ft: 8.0,
      cross_aisle_ft: 6.5,
    },
  };
}

async function handleLocationsSearch(db, sp) {
  const settings = await getSettings(db);
  const mezzStart = settings.mezzanine_start_floor;

  const where = [];
  const args = [];

  const rowCode = (sp.get("row") || "").trim().toUpperCase();
  if (rowCode && rowCode !== "ALL") {
    where.push("l.row_code = ?");
    args.push(rowCode);
  }

  const serialRaw = (sp.get("serial") || "").trim().toUpperCase();
  if (serialRaw && serialRaw !== "ALL") {
    const m = serialRaw.match(/^[A-H]?(\d+)$/);
    if (m) {
      where.push("l.serial_no = ?");
      args.push(parseInt(m[1], 10));
    } else {
      where.push("UPPER(l.section_code) = ?");
      args.push(serialRaw);
    }
  }

  const pos = (sp.get("position") || "").trim().toUpperCase();
  if (POSITIONS.includes(pos)) {
    where.push("l.position = ?");
    args.push(pos);
  }

  const floorRaw = (sp.get("floor") || "").trim().toLowerCase();
  if (floorRaw === "ground") {
    where.push("l.floor_no < ?");
    args.push(mezzStart);
  } else if (floorRaw === "mezzanine") {
    where.push("l.floor_no >= ?");
    args.push(mezzStart);
  } else if (/^\d+$/.test(floorRaw)) {
    where.push("l.floor_no = ?");
    args.push(parseInt(floorRaw, 10));
  }

  const bayRaw = (sp.get("bay") || "").trim();
  if (/^\d+$/.test(bayRaw)) {
    where.push("l.bay_no = ?");
    args.push(parseInt(bayRaw, 10));
  }

  const category = (sp.get("category") || "").trim();
  if (category && category !== "ALL") {
    where.push("EXISTS (SELECT 1 FROM inventory_items ci WHERE ci.location_id = l.id AND LOWER(ci.category) = LOWER(?))");
    args.push(category);
  }

  const status = (sp.get("status") || "all").trim().toLowerCase();
  if (status === "occupied") {
    where.push("EXISTS (SELECT 1 FROM inventory_items si WHERE si.location_id = l.id)");
  } else if (status === "empty") {
    where.push("NOT EXISTS (SELECT 1 FROM inventory_items si WHERE si.location_id = l.id) AND l.is_blocked = 0");
  } else if (status === "blocked") {
    where.push("l.is_blocked = 1");
  } else if (status === "low") {
    where.push("EXISTS (SELECT 1 FROM inventory_items si WHERE si.location_id = l.id AND si.min_stock > 0 AND si.quantity <= si.min_stock)");
  }

  const q = (sp.get("q") || "").trim();
  if (q) {
    const qLike = `%${q}%`;
    const qNorm = `%${normalizeCode(q)}%`;
    where.push(`(
      l.location_code LIKE ? OR l.section_code LIKE ? OR l.norm_code LIKE ? OR l.notes LIKE ?
      OR EXISTS (
        SELECT 1 FROM inventory_items qi WHERE qi.location_id = l.id AND (
          qi.item_name LIKE ? OR qi.sku LIKE ? OR qi.category LIKE ?
          OR qi.batch_no LIKE ? OR qi.supplier LIKE ? OR qi.notes LIKE ?
        )
      )
    )`);
    args.push(qLike, qLike, qNorm, qLike, qLike, qLike, qLike, qLike, qLike, qLike);
  }

  const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const page = Math.max(1, parseInt(sp.get("page") || "1", 10) || 1);
  const limit = Math.max(1, Math.min(500, parseInt(sp.get("limit") || "60", 10) || 60));
  const offset = (page - 1) * limit;

  const totalRow = await db.prepare(`SELECT COUNT(*) AS cnt FROM locations l ${whereSql}`).bind(...args).first();
  const total = totalRow?.cnt || 0;

  const { results: locs } = await db
    .prepare(
      `SELECT l.*,
              CASE WHEN l.floor_no >= ? THEN 'Mezzanine' ELSE 'Ground' END AS zone,
              (SELECT COUNT(*) FROM inventory_items i WHERE i.location_id = l.id) AS item_count,
              (SELECT COALESCE(SUM(i.quantity), 0) FROM inventory_items i WHERE i.location_id = l.id) AS total_qty
       FROM locations l
       ${whereSql}
       ORDER BY l.row_code ASC, l.serial_no ASC,
                CASE l.position WHEN 'L' THEN 1 WHEN 'M' THEN 2 ELSE 3 END ASC
       LIMIT ? OFFSET ?`
    )
    .bind(mezzStart, ...args, limit, offset)
    .all();

  const list = locs || [];
  const itemsByLoc = new Map();
  for (const l of list) itemsByLoc.set(l.id, []);

  // Chunk IN(...) queries to respect D1's 100-bound-parameter limit per statement!
  const locIds = list.map((l) => l.id);
  const CHUNK = 80;
  for (let i = 0; i < locIds.length; i += CHUNK) {
    const chunk = locIds.slice(i, i + CHUNK);
    const ph = chunk.map(() => "?").join(",");
    const { results: items } = await db
      .prepare(`SELECT * FROM inventory_items WHERE location_id IN (${ph}) ORDER BY item_name ASC, id ASC`)
      .bind(...chunk)
      .all();
    for (const it of items || []) itemsByLoc.get(it.location_id)?.push(it);
  }

  return {
    total,
    page,
    limit,
    pages: Math.max(1, Math.ceil(total / limit)),
    locations: list.map((l) => ({
      ...l,
      total_qty: round3(l.total_qty),
      items: itemsByLoc.get(l.id) || [],
    })),
  };
}

async function handleLocationDetail(db, locRef) {
  const settings = await getSettings(db);
  const mezzStart = settings.mezzanine_start_floor;

  let loc = null;
  if (/^\d+$/.test(locRef)) {
    loc = await db.prepare("SELECT * FROM locations WHERE id = ?").bind(parseInt(locRef, 10)).first();
  } else {
    loc = await db
      .prepare("SELECT * FROM locations WHERE norm_code = ? OR UPPER(location_code) = UPPER(?)")
      .bind(normalizeCode(locRef), locRef)
      .first();
  }
  if (!loc) throw new Error(`Location not found: ${locRef}`);

  const [itemsRes, sibRes, histRes] = await db.batch([
    db.prepare("SELECT * FROM inventory_items WHERE location_id = ? ORDER BY item_name ASC, id ASC").bind(loc.id),
    db.prepare(
      `SELECT l.id, l.location_code, l.position, l.is_blocked,
              COUNT(i.id) AS item_count, COALESCE(SUM(i.quantity), 0) AS total_qty
       FROM locations l LEFT JOIN inventory_items i ON i.location_id = l.id
       WHERE l.row_code = ? AND l.serial_no = ?
       GROUP BY l.id
       ORDER BY CASE l.position WHEN 'L' THEN 1 WHEN 'M' THEN 2 ELSE 3 END ASC`
    ).bind(loc.row_code, loc.serial_no),
    db.prepare("SELECT * FROM movements WHERE location_id = ? OR location_code = ? ORDER BY id DESC LIMIT 25")
      .bind(loc.id, loc.location_code),
  ]);

  const slotItems = itemsRes.results || [];
  // Enrich each slot item with FIFO rank & warning if an older batch exists elsewhere
  const enrichedItems = [];
  for (const it of slotItems) {
    const recDate = effectiveReceivedDate(it);
    const { results: peers } = await db
      .prepare(
        `SELECT i.id, i.quantity, i.batch_no, i.created_at,
                COALESCE(NULLIF(i.received_date, ''), SUBSTR(i.created_at, 1, 10)) AS received_date,
                l.location_code
         FROM inventory_items i JOIN locations l ON l.id = i.location_id
         WHERE LOWER(TRIM(i.item_name)) = LOWER(TRIM(?))
           AND LOWER(TRIM(COALESCE(i.sku, ''))) = LOWER(TRIM(?))
           AND i.quantity > 0`
      )
      .bind(it.item_name, it.sku || "")
      .all();
    const sorted = (peers || []).sort(fifoCompare);
    const rankIdx = sorted.findIndex((p) => p.id === it.id);
    const oldest = sorted[0] || null;
    const hasOlder = oldest && oldest.id !== it.id && rankIdx > 0;
    enrichedItems.push({
      ...it,
      received_date: recDate,
      age_days: calcAgeDays(recDate),
      fifo_rank: rankIdx >= 0 ? rankIdx + 1 : null,
      fifo_total_batches: sorted.length,
      older_location_code: hasOlder ? oldest.location_code : null,
      older_received_date: hasOlder ? effectiveReceivedDate(oldest) : null,
      older_qty: hasOlder ? oldest.quantity : null,
    });
  }

  return {
    ...loc,
    zone: loc.floor_no >= mezzStart ? "Mezzanine" : "Ground",
    items: enrichedItems,
    siblings: sibRes.results || [],
    history: histRes.results || [],
  };
}

async function handleItemsCatalog(db, sp) {
  const q = (sp.get("q") || "").trim();
  const category = (sp.get("category") || "").trim();
  const lowOnly = ["1", "true", "yes"].includes((sp.get("low_only") || "").toLowerCase());

  const where = [];
  const args = [];
  if (q) {
    const like = `%${q}%`;
    where.push("(i.item_name LIKE ? OR i.sku LIKE ? OR i.category LIKE ? OR l.location_code LIKE ?)");
    args.push(like, like, like, like);
  }
  if (category && category !== "ALL") {
    where.push("LOWER(i.category) = LOWER(?)");
    args.push(category);
  }
  if (lowOnly) where.push("i.min_stock > 0 AND i.quantity <= i.min_stock");

  const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const [itemsRes, catRes] = await db.batch([
    db.prepare(
      `SELECT i.*, l.location_code, l.row_code, l.serial_no, l.section_code, l.bay_no, l.floor_no, l.position
       FROM inventory_items i JOIN locations l ON l.id = i.location_id
       ${whereSql}
       ORDER BY LOWER(i.item_name) ASC, l.row_code ASC, l.serial_no ASC`
    ).bind(...args),
    db.prepare("SELECT DISTINCT TRIM(category) AS category FROM inventory_items WHERE TRIM(category) != '' ORDER BY 1 ASC"),
  ]);

  const grouped = new Map();
  for (const r of itemsRes.results || []) {
    const key = `${r.item_name.trim().toLowerCase()}||${(r.sku || "").trim().toLowerCase()}`;
    if (!grouped.has(key)) {
      grouped.set(key, {
        item_name: r.item_name,
        sku: r.sku || "",
        category: r.category || "",
        unit: r.unit || "pcs",
        total_qty: 0,
        locations_count: 0,
        low_stock: false,
        placements: [],
      });
    }
    const g = grouped.get(key);
    g.total_qty = round3(g.total_qty + Number(r.quantity || 0));
    g.locations_count += 1;
    const isLow = Number(r.min_stock || 0) > 0 && Number(r.quantity) <= Number(r.min_stock);
    if (isLow) g.low_stock = true;
    const recDate = effectiveReceivedDate(r);
    g.placements.push({
      item_id: r.id,
      location_id: r.location_id,
      location_code: r.location_code,
      row_code: r.row_code,
      serial_no: r.serial_no,
      section_code: r.section_code,
      bay_no: r.bay_no,
      floor_no: r.floor_no,
      position: r.position,
      quantity: r.quantity,
      unit: r.unit,
      min_stock: r.min_stock,
      batch_no: r.batch_no,
      supplier: r.supplier,
      received_date: recDate,
      created_at: r.created_at,
      age_days: calcAgeDays(recDate),
      is_low: isLow,
    });
  }

  // Sort every item's placements in strict FIFO order (oldest batch first!)
  for (const g of grouped.values()) {
    g.placements.sort((a, b) => fifoCompare(
      { received_date: a.received_date, created_at: a.created_at, id: a.item_id },
      { received_date: b.received_date, created_at: b.created_at, id: b.item_id }
    ));
    let rank = 1;
    for (const p of g.placements) {
      p.fifo_rank = Number(p.quantity) > 0 ? rank++ : null;
    }
    const oldest = g.placements.find((p) => Number(p.quantity) > 0) || g.placements[0];
    g.oldest_received_date = oldest ? oldest.received_date : "";
    g.oldest_age_days = oldest ? oldest.age_days : 0;
    g.oldest_location_code = oldest ? oldest.location_code : "";
  }

  return {
    items: [...grouped.values()],
    categories: (catRes.results || []).map((c) => c.category),
  };
}

async function handleCreateItem(db, body) {
  const loc = await resolveLocation(db, body);
  const itemName = String(body.item_name || "").trim();
  if (!itemName) throw new Error("Item name is required");
  const qty = Number(body.quantity === "" || body.quantity == null ? 0 : body.quantity);
  if (!Number.isFinite(qty) || qty < 0) throw new Error("Quantity cannot be negative");
  const sku = String(body.sku || "").trim();
  const category = String(body.category || "").trim();
  const unit = String(body.unit || "pcs").trim() || "pcs";
  const minStock = Number(body.min_stock || 0);
  const batchNo = String(body.batch_no || "").trim();
  const supplier = String(body.supplier || "").trim();
  const expiryDate = String(body.expiry_date || "").trim();
  const receivedDate = sanitizeDateInput(body.received_date, todayIso());
  const unitCost = Math.max(0, Number(body.unit_cost || 0) || 0);
  const notes = String(body.notes || "").trim();
  const operator = String(body.operator || "").trim();
  const reference = String(body.reference || "").trim();
  const ts = nowIso();

  const res = await db
    .prepare(
      `INSERT INTO inventory_items
        (location_id, item_name, sku, category, quantity, unit, min_stock,
         batch_no, supplier, expiry_date, received_date, unit_cost, notes, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .bind(loc.id, itemName, sku, category, qty, unit, minStock, batchNo, supplier, expiryDate, receivedDate, unitCost, notes, ts, ts)
    .run();

  const itemId = res.meta?.last_row_id;
  await movementStmt(db, {
    location_id: loc.id,
    location_code: loc.location_code,
    item_id: itemId,
    item_name: itemName,
    sku,
    action: "STOCK_IN",
    qty_change: qty,
    qty_before: 0,
    qty_after: qty,
    reference,
    operator,
    notes: notes || "Added to rack slot",
  }).run();

  const created = await db.prepare("SELECT * FROM inventory_items WHERE id = ?").bind(itemId).first();
  return { ...created, location_code: loc.location_code };
}

async function handleUpdateItem(db, itemId, body) {
  const item = await db
    .prepare("SELECT i.*, l.location_code FROM inventory_items i JOIN locations l ON l.id = i.location_id WHERE i.id = ?")
    .bind(itemId)
    .first();
  if (!item) return null;

  const itemName = String(body.item_name ?? item.item_name).trim();
  if (!itemName) throw new Error("Item name cannot be empty");
  const qty = Number(body.quantity ?? item.quantity);
  if (!Number.isFinite(qty) || qty < 0) throw new Error("Quantity cannot be negative");
  const sku = String(body.sku ?? item.sku).trim();
  const category = String(body.category ?? item.category).trim();
  const unit = String(body.unit ?? item.unit).trim() || "pcs";
  const minStock = Number(body.min_stock ?? item.min_stock);
  const batchNo = String(body.batch_no ?? item.batch_no).trim();
  const supplier = String(body.supplier ?? item.supplier).trim();
  const expiryDate = String(body.expiry_date ?? item.expiry_date).trim();
  const receivedDate = sanitizeDateInput(body.received_date, effectiveReceivedDate(item));
  const unitCost = Math.max(0, Number(body.unit_cost ?? item.unit_cost ?? 0) || 0);
  const notes = String(body.notes ?? item.notes).trim();
  const oldQty = Number(item.quantity);
  const delta = qty - oldQty;

  await db.batch([
    db.prepare(
      `UPDATE inventory_items
       SET item_name=?, sku=?, category=?, quantity=?, unit=?, min_stock=?,
           batch_no=?, supplier=?, expiry_date=?, received_date=?, unit_cost=?, notes=?, updated_at=?
       WHERE id=?`
    ).bind(itemName, sku, category, qty, unit, minStock, batchNo, supplier, expiryDate, receivedDate, unitCost, notes, nowIso(), itemId),
    movementStmt(db, {
      location_id: item.location_id,
      location_code: item.location_code,
      item_id: itemId,
      item_name: itemName,
      sku,
      action: Math.abs(delta) > 1e-9 ? "ADJUST" : "UPDATE",
      qty_change: delta,
      qty_before: oldQty,
      qty_after: qty,
      operator: String(body.operator || "").trim(),
      notes: String(body.log_notes || "Item details updated").trim(),
    }),
  ]);

  const updated = await db.prepare("SELECT * FROM inventory_items WHERE id = ?").bind(itemId).first();
  return { ...updated, location_code: item.location_code };
}

async function handleAdjustItem(db, itemId, body) {
  const item = await db
    .prepare("SELECT i.*, l.location_code FROM inventory_items i JOIN locations l ON l.id = i.location_id WHERE i.id = ?")
    .bind(itemId)
    .first();
  if (!item) return null;

  let action = String(body.action || "ADJUST").toUpperCase();
  const amount = Number(body.amount || 0);
  const oldQty = Number(item.quantity);
  let newQty = oldQty;
  let delta = 0;

  if (action === "STOCK_IN") {
    if (amount <= 0) throw new Error("Stock-in quantity must be greater than 0");
    newQty = oldQty + amount;
    delta = amount;
  } else if (action === "STOCK_OUT") {
    if (amount <= 0) throw new Error("Stock-out quantity must be greater than 0");
    if (amount > oldQty) throw new Error(`Cannot remove ${amount}; only ${oldQty} available`);
    newQty = oldQty - amount;
    delta = -amount;
  } else {
    if (amount < 0) throw new Error("New quantity cannot be negative");
    newQty = amount;
    delta = newQty - oldQty;
    action = "ADJUST";
  }

  const removeIfZero = Boolean(body.remove_if_zero);
  let refText = String(body.reference || "").trim();
  let noteText = String(body.notes || "").trim();

  // Operational FIFO enforcement on manual STOCK_OUT
  if (action === "STOCK_OUT") {
    const settings = await getSettings(db);
    const fifoMode = settings.fifo_mode || "strict";
    const policy = settings.rotation_policy || "fifo";
    if (fifoMode !== "off") {
      const { results: peers } = await db
        .prepare(
          `SELECT i.id, i.quantity, i.batch_no, i.created_at, i.expiry_date,
                  COALESCE(NULLIF(i.received_date, ''), SUBSTR(i.created_at, 1, 10)) AS received_date,
                  l.location_code
           FROM inventory_items i JOIN locations l ON l.id = i.location_id
           WHERE LOWER(TRIM(i.item_name)) = LOWER(TRIM(?))
             AND LOWER(TRIM(COALESCE(i.sku, ''))) = LOWER(TRIM(?))
             AND i.quantity > 0`
        )
        .bind(item.item_name, item.sku || "")
        .all();
      const sorted = (peers || []).sort((a, b) => fifoCompare(a, b, policy));
      const oldest = sorted[0];
      const rankIdx = sorted.findIndex((p) => p.id === item.id);
      if (oldest && rankIdx > 0) {
        const overrideAllowed = Boolean(body.override_fifo);
        const overrideReason = String(body.override_reason || "").trim();
        if (fifoMode === "strict" && (!overrideAllowed || !overrideReason)) {
          return {
            _status: 409,
            error: `FIFO violation: older batch exists at ${oldest.location_code} (${effectiveReceivedDate(oldest)}, ${oldest.quantity} ${item.unit}). Use FIFO Dispatch or provide an override reason.`,
            code: "FIFO_VIOLATION",
            older_location_code: oldest.location_code,
            older_received_date: effectiveReceivedDate(oldest),
            older_expiry_date: oldest.expiry_date || "",
            older_qty: oldest.quantity,
            policy,
          };
        }
        refText = refText ? `[FIFO OVERRIDE] ${refText}` : "[FIFO OVERRIDE]";
        noteText = overrideReason
          ? `Override reason: ${overrideReason} (Skipped ${oldest.location_code})`
          : noteText || `Skipped older batch ${oldest.location_code}`;
      } else {
        refText = refText ? `[FIFO] ${refText}` : "[FIFO]";
      }
    }
  }

  const writeStmt =
    newQty === 0 && removeIfZero
      ? db.prepare("DELETE FROM inventory_items WHERE id = ?").bind(itemId)
      : db.prepare("UPDATE inventory_items SET quantity = ?, updated_at = ? WHERE id = ?").bind(newQty, nowIso(), itemId);

  await db.batch([
    writeStmt,
    movementStmt(db, {
      location_id: item.location_id,
      location_code: item.location_code,
      item_id: itemId,
      item_name: item.item_name,
      sku: item.sku,
      action,
      qty_change: delta,
      qty_before: oldQty,
      qty_after: newQty,
      reference: refText,
      operator: String(body.operator || "").trim(),
      notes: noteText,
    }),
  ]);

  return { ok: true, item_id: itemId, quantity: newQty, removed: newQty === 0 && removeIfZero };
}

async function handleMoveItem(db, body) {
  const itemId = Number(body.item_id || 0);
  const item = await db
    .prepare("SELECT i.*, l.location_code FROM inventory_items i JOIN locations l ON l.id = i.location_id WHERE i.id = ?")
    .bind(itemId)
    .first();
  if (!item) return null;

  const target = await resolveLocation(db, {
    location_id: body.target_location_id,
    location_code: body.target_location_code,
  });
  if (target.id === item.location_id) throw new Error("Source and destination locations are the same");

  const oldQty = Number(item.quantity);
  const moveQty = Number(body.quantity === "" || body.quantity == null ? oldQty : body.quantity);
  if (!Number.isFinite(moveQty) || moveQty <= 0 || moveQty > oldQty) {
    throw new Error(`Move quantity must be between 0 and ${oldQty}`);
  }

  const operator = String(body.operator || "").trim();
  const notes = String(body.notes || "").trim();
  const ts = nowIso();
  const stmts = [];

  if (Math.abs(moveQty - oldQty) < 1e-9) {
    stmts.push(
      db.prepare("UPDATE inventory_items SET location_id = ?, updated_at = ? WHERE id = ?").bind(target.id, ts, itemId)
    );
  } else {
    stmts.push(
      db.prepare("UPDATE inventory_items SET quantity = ?, updated_at = ? WHERE id = ?").bind(oldQty - moveQty, ts, itemId),
      db.prepare(
        `INSERT INTO inventory_items
          (location_id, item_name, sku, category, quantity, unit, min_stock,
           batch_no, supplier, expiry_date, received_date, unit_cost, notes, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(
        target.id, item.item_name, item.sku, item.category, moveQty, item.unit,
        item.min_stock, item.batch_no, item.supplier, item.expiry_date,
        effectiveReceivedDate(item), Number(item.unit_cost || 0), item.notes, item.created_at || ts, ts
      )
    );
  }

  stmts.push(
    movementStmt(db, {
      location_id: item.location_id,
      location_code: item.location_code,
      item_id: itemId,
      item_name: item.item_name,
      sku: item.sku,
      action: "MOVE_OUT",
      qty_change: -moveQty,
      qty_before: oldQty,
      qty_after: oldQty - moveQty,
      reference: `To ${target.location_code}`,
      operator,
      notes,
    }),
    movementStmt(db, {
      location_id: target.id,
      location_code: target.location_code,
      item_id: itemId,
      item_name: item.item_name,
      sku: item.sku,
      action: "MOVE_IN",
      qty_change: moveQty,
      qty_before: 0,
      qty_after: moveQty,
      reference: `From ${item.location_code}`,
      operator,
      notes,
    })
  );

  await db.batch(stmts);
  return { ok: true, from: item.location_code, to: target.location_code, moved_qty: moveQty };
}

async function handleImportCsv(db, body) {
  const csvText = String(body.csv_text || "");
  if (!csvText.trim()) throw new Error("CSV content is empty");
  const rows = parseCsvRows(csvText);
  if (rows.length < 2) throw new Error("CSV must contain a header row and at least one data row");

  const headers = rows[0].map((h) => h.toLowerCase().replace(/[^a-z0-9]/g, ""));
  const col = (...names) => {
    for (const n of names) {
      const idx = headers.indexOf(n.toLowerCase().replace(/[^a-z0-9]/g, ""));
      if (idx !== -1) return idx;
    }
    return -1;
  };

  const cLoc = col("location_code", "location", "bin", "slot");
  const cRow = col("row", "row_code");
  const cSer = col("serial", "serial_no", "section", "section_code");
  const cPos = col("position", "pos", "lmr");
  const cName = col("item_name", "item", "name", "material", "product");
  const cSku = col("sku", "code", "part_no");
  const cCat = col("category", "group", "type");
  const cQty = col("quantity", "qty");
  const cUnit = col("unit", "uom");
  const cMin = col("min_stock", "min", "reorder");
  const cBatch = col("batch_no", "batch", "lot");
  const cSup = col("supplier", "vendor");
  const cExp = col("expiry_date", "expiry");
  const cRec = col("received_date", "received", "inward_date", "inward", "stock_in_date", "date");
  const cCost = col("unit_cost", "cost", "rate", "price");
  const cNotes = col("notes", "remarks", "remark");

  // Preload norm_code -> {id, location_code} map in ONE fast query!
  const { results: allLocs } = await db.prepare("SELECT id, norm_code, location_code FROM locations").all();
  const locMap = new Map();
  for (const l of allLocs || []) locMap.set(l.norm_code, l);

  const operator = String(body.operator || "CSV Import").trim();
  const ts = nowIso();
  const errors = [];
  const stmts = [];
  let imported = 0;

  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    const g = (idx) => (idx >= 0 && idx < r.length ? String(r[idx] || "").trim() : "");
    let locStr = g(cLoc);
    if (!locStr && cRow >= 0 && cSer >= 0 && cPos >= 0) {
      const rv = g(cRow).toUpperCase();
      const sv = g(cSer).replace(/[^0-9]/g, "");
      const pv = g(cPos).toUpperCase();
      if (rv && sv && pv) locStr = `${rv} - ${rv}${sv} - ${pv}`;
    }
    const itemName = g(cName);
    if (!locStr || !itemName) {
      errors.push(`Row ${i + 1}: missing location_code or item_name`);
      continue;
    }
    const loc = locMap.get(normalizeCode(locStr));
    if (!loc) {
      errors.push(`Row ${i + 1}: unknown location '${locStr}'`);
      continue;
    }
    const qty = Number(g(cQty) || 0);
    const minStock = Number(g(cMin) || 0);
    if (!Number.isFinite(qty) || !Number.isFinite(minStock)) {
      errors.push(`Row ${i + 1}: invalid quantity/min_stock`);
      continue;
    }
    const sku = g(cSku);
    const notes = g(cNotes);
    const recDate = sanitizeDateInput(g(cRec), todayIso());
    const unitCost = Math.max(0, Number(g(cCost) || 0) || 0);

    stmts.push(
      db.prepare(
        `INSERT INTO inventory_items
          (location_id, item_name, sku, category, quantity, unit, min_stock,
           batch_no, supplier, expiry_date, received_date, unit_cost, notes, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(loc.id, itemName, sku, g(cCat), qty, g(cUnit) || "pcs", minStock, g(cBatch), g(cSup), g(cExp), recDate, unitCost, notes, ts, ts),
      movementStmt(db, {
        location_id: loc.id,
        location_code: loc.location_code,
        item_id: null,
        item_name: itemName,
        sku,
        action: "IMPORT",
        qty_change: qty,
        qty_before: 0,
        qty_after: qty,
        reference: "CSV-IMPORT",
        operator,
        notes,
      })
    );
    imported++;
  }

  // Execute in chunks to keep D1 batch sizes modest
  const CHUNK = 80;
  for (let i = 0; i < stmts.length; i += CHUNK) {
    await db.batch(stmts.slice(i, i + CHUNK));
  }
  return { imported, errors: errors.slice(0, 50), error_count: errors.length };
}

async function handleSeedSample(db) {
  const cnt = await db.prepare("SELECT COUNT(*) AS v FROM inventory_items").first();
  if ((cnt?.v || 0) > 0) {
    return { inserted: 0, message: "Inventory already has items. Clear data first if you want fresh sample data." };
  }

  const samples = [
    ["A - A1 - L", "Hex Bolt M10×40 (SS)", "FST-M10-40", "Fasteners", 250, "pcs", 50, "B-2612", "Apex Steel"],
    ["A - A1 - M", "Hex Nut M10 (SS)", "FST-NUT-M10", "Fasteners", 400, "pcs", 100, "B-2612", "Apex Steel"],
    ["A - A1 - R", "Spring Washer M10", "FST-WSH-M10", "Fasteners", 35, "pcs", 100, "B-2609", "Apex Steel"],
    ["A - A2 - L", "Ball Bearing 6204-2RS", "BRG-6204", "Bearings", 48, "pcs", 20, "BR-882", "SKF India"],
    ["A - A2 - M", "Ball Bearing 6205-2RS", "BRG-6205", "Bearings", 18, "pcs", 25, "BR-882", "SKF India"],
    ["A - A6 - L", "Hydraulic Hose 1/2\" × 2m", "HYD-H12-2M", "Hydraulics", 14, "pcs", 5, "HY-104", "Parker Supply"],
    ["A - A7 - R", "O-Ring Kit (Metric)", "HYD-ORK-01", "Hydraulics", 9, "box", 4, "HY-108", "Parker Supply"],
    ["A - A20 - L", "MCB 32A Single Pole", "ELC-MCB-32", "Electrical", 64, "pcs", 20, "EL-440", "Schneider"],
    ["A - A20 - M", "MCB 16A Single Pole", "ELC-MCB-16", "Electrical", 82, "pcs", 25, "EL-440", "Schneider"],
    ["A - A20 - R", "DIN Rail 1m Slotted", "ELC-DIN-1M", "Electrical", 40, "pcs", 10, "EL-441", "Schneider"],
    ["A - A55 - M", "LED High-Bay Light 150W", "ELC-LED-150", "Electrical", 16, "pcs", 6, "EL-502", "Philips"],
    ["A - A110 - L", "Carton Tape Brown 48mm", "PKG-TP-48", "Packaging", 120, "roll", 40, "PK-221", "PackRight"],
    ["A - A138 - M", "Stretch Wrap Film 500mm", "PKG-SW-500", "Packaging", 28, "roll", 10, "PK-224", "PackRight"],
    ["B - B1 - L", "PVC Pipe 2\" (3m)", "PLB-PVC-2", "Plumbing", 55, "pcs", 15, "PL-109", "Supreme"],
    ["B - B12 - M", "Gate Valve 2\" Brass", "PLB-GV-2", "Plumbing", 12, "pcs", 6, "PL-115", "Zoloto"],
    ["B - B64 - R", "Safety Helmet Yellow", "SAF-HLM-YL", "Safety PPE", 45, "pcs", 15, "SF-301", "Karam"],
    ["B - B102 - L", "Safety Gloves Nitrile", "SAF-GLV-NT", "Safety PPE", 14, "pair", 30, "SF-305", "Karam"],
    ["C - C4 - M", "Welding Rod E6013 3.15mm", "WLD-6013-3", "Welding", 18, "box", 8, "WL-712", "Esab"],
    ["C - C29 - L", "Cutting Wheel 4\" Metal", "ABR-CW-4", "Abrasives", 220, "pcs", 60, "AB-091", "Norton"],
    ["C - C29 - R", "Grinding Disc 7\"", "ABR-GD-7", "Abrasives", 75, "pcs", 25, "AB-093", "Norton"],
    ["C - C91 - M", "V-Belt A42", "DRV-VBA-42", "Transmission", 26, "pcs", 10, "TR-418", "Fenner"],
    ["D - D3 - L", "Copper Cable 2.5 sqmm (Red)", "ELC-CBL-25R", "Electrical", 12, "coil", 5, "EL-612", "Polycab"],
    ["D - D3 - M", "Copper Cable 2.5 sqmm (Black)", "ELC-CBL-25B", "Electrical", 10, "coil", 5, "EL-612", "Polycab"],
    ["D - D48 - R", "Contactor 40A 3-Phase", "ELC-CNT-40", "Electrical", 7, "pcs", 5, "EL-630", "L&T"],
    ["D - D100 - M", "Cable Tie 300mm Black", "ELC-CT-300", "Electrical", 32, "pack", 10, "EL-640", "3M"],
    ["E - E7 - M", "Hydraulic Oil ISO 46 (20L)", "LUB-HYD-46", "Lubricants", 8, "drum", 4, "LB-202", "Castrol"],
    ["E - E16 - L", "Lithium Grease EP2 (18kg)", "LUB-GR-EP2", "Lubricants", 5, "bucket", 3, "LB-209", "Castrol"],
    ["E - E77 - R", "Industrial Paint Grey 4L", "PNT-GRY-4L", "Paints", 11, "tin", 4, "PN-118", "Asian Paints"],
    ["F - F2 - L", "Hex Bolt M10×40 (SS)", "FST-M10-40", "Fasteners", 180, "pcs", 50, "B-2615", "Apex Steel"],
    ["F - F22 - M", "Anchor Fastener M12×100", "FST-ANC-12", "Fasteners", 95, "pcs", 30, "B-2618", "Hilti"],
    ["F - F84 - L", "Angle Grinder 4\"", "TOL-AG-4", "Power Tools", 6, "pcs", 2, "TL-502", "Bosch"],
    ["F - F85 - M", "Drill Bit Set HSS (1-13mm)", "TOL-DB-HSS", "Power Tools", 8, "set", 4, "TL-505", "Bosch"],
    ["G - G5 - R", "Corrugated Box 18×12×12", "PKG-BX-18", "Packaging", 160, "pcs", 50, "PK-311", "PackRight"],
    ["G - G31 - L", "Bubble Wrap Roll 1m×100m", "PKG-BW-100", "Packaging", 9, "roll", 4, "PK-315", "PackRight"],
    ["G - G118 - M", "Pallet Stretch Hood", "PKG-SH-01", "Packaging", 24, "pcs", 10, "PK-320", "PackRight"],
    ["H - H1 - L", "Steel Angle 40×40×5mm", "RAW-SA-40", "Raw Material", 30, "len", 10, "RM-901", "Tata Steel"],
    ["H - H11 - M", "MS Flat Bar 50×6mm", "RAW-FB-50", "Raw Material", 22, "len", 8, "RM-905", "Tata Steel"],
    ["H - H52 - R", "Rubber Sheet 3mm Neoprene", "RAW-RS-03", "Raw Material", 15, "sheet", 5, "RM-912", "Supreme"],
    ["H - H98 - L", "Air Filter Cartridge AF-200", "FLT-AF-200", "Filters", 14, "pcs", 6, "FL-201", "Donaldson"],
    ["H - H140 - R", "Empty Return Crate (Blue)", "LOG-CRT-BL", "Logistics", 20, "pcs", 5, "LG-101", "Nilkamal"],
  ];

  const { results: allLocs } = await db.prepare("SELECT id, norm_code, location_code FROM locations").all();
  const locMap = new Map();
  for (const l of allLocs || []) locMap.set(l.norm_code, l);

  const ts = nowIso();
  const stmts = [];
  let inserted = 0;

  let idx = 0;
  for (const [locCode, name, sku, cat, qty, unit, minS, batch, supplier] of samples) {
    const loc = locMap.get(normalizeCode(locCode));
    if (!loc) continue;
    // Stagger received_date so FIFO picking order is immediately demonstrable
    const daysAgo = name === "Hex Bolt M10×40 (SS)" && locCode.startsWith("A")
      ? 68
      : name === "Hex Bolt M10×40 (SS)" && locCode.startsWith("F")
        ? 11
        : (samples.length - idx) * 2 + 1;
    const recDate = dateDaysAgo(daysAgo);
    idx++;
    stmts.push(
      db.prepare(
        `INSERT INTO inventory_items
          (location_id, item_name, sku, category, quantity, unit, min_stock,
           batch_no, supplier, expiry_date, received_date, notes, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, 'Sample inventory item', ?, ?)`
      ).bind(loc.id, name, sku, cat, qty, unit, minS, batch, supplier, recDate, ts, ts),
      movementStmt(db, {
        location_id: loc.id,
        location_code: loc.location_code,
        item_id: null,
        item_name: name,
        sku,
        action: "STOCK_IN",
        qty_change: qty,
        qty_before: 0,
        qty_after: qty,
        reference: "DEMO-SEED",
        operator: "System",
        notes: "Loaded sample data",
      })
    );
    inserted++;
  }

  await db.batch(stmts);
  return { inserted, message: `Loaded ${inserted} sample items across rows A–H.` };
}

async function handleFifoItems(db) {
  const settings = await getSettings(db);
  const policy = settings.rotation_policy || "fifo";
  const { results } = await db
    .prepare(
      `SELECT i.*, l.location_code, l.row_code, l.section_code, l.bay_no, l.floor_no, l.position
       FROM inventory_items i JOIN locations l ON l.id = i.location_id
       WHERE i.quantity > 0`
    )
    .all();

  const grouped = new Map();
  for (const r of results || []) {
    const key = itemGroupKey(r.item_name, r.sku);
    const recDate = effectiveReceivedDate(r);
    if (!grouped.has(key)) {
      grouped.set(key, {
        item_key: key,
        item_name: r.item_name,
        sku: r.sku || "",
        category: r.category || "",
        unit: r.unit || "pcs",
        total_qty: 0,
        total_value: 0,
        batch_count: 0,
        batches: [],
      });
    }
    const g = grouped.get(key);
    const qty = Number(r.quantity || 0);
    const cost = Number(r.unit_cost || 0);
    g.total_qty = round3(g.total_qty + qty);
    g.total_value = round2(g.total_value + qty * cost);
    g.batch_count += 1;
    g.batches.push({ ...r, received_date: recDate });
  }

  const items = [];
  for (const g of grouped.values()) {
    g.batches.sort((a, b) => fifoCompare(a, b, policy));
    const oldest = g.batches[0];
    items.push({
      item_key: g.item_key,
      item_name: g.item_name,
      sku: g.sku,
      category: g.category,
      unit: g.unit,
      total_qty: g.total_qty,
      total_value: g.total_value,
      batch_count: g.batch_count,
      oldest_received_date: oldest.received_date,
      oldest_expiry_date: oldest.expiry_date || "",
      oldest_age_days: calcAgeDays(oldest.received_date),
      oldest_location_code: oldest.location_code,
      oldest_batch_no: oldest.batch_no || "",
    });
  }

  items.sort((a, b) => b.oldest_age_days - a.oldest_age_days || a.item_name.localeCompare(b.item_name));
  return { items, rotation_policy: policy, fifo_mode: settings.fifo_mode, currency_symbol: settings.currency_symbol };
}

async function computeFifoPlan(db, itemName, sku, reqQty) {
  const settings = await getSettings(db);
  const policy = settings.rotation_policy || "fifo";
  const { results } = await db
    .prepare(
      `SELECT i.*, l.location_code, l.row_code, l.section_code, l.bay_no, l.floor_no, l.position
       FROM inventory_items i JOIN locations l ON l.id = i.location_id
       WHERE LOWER(TRIM(i.item_name)) = LOWER(TRIM(?))
         AND LOWER(TRIM(COALESCE(i.sku, ''))) = LOWER(TRIM(?))
         AND i.quantity > 0`
    )
    .bind(itemName, sku || "")
    .all();

  const sorted = (results || []).sort((a, b) => fifoCompare(a, b, policy));
  const totalAvailable = round3(sorted.reduce((s, r) => s + Number(r.quantity || 0), 0));
  const totalOnHandValue = round2(sorted.reduce((s, r) => s + Number(r.quantity || 0) * Number(r.unit_cost || 0), 0));
  let remainingToPick = Math.max(0, Number(reqQty || 0));

  const batches = sorted.map((b, idx) => {
    const recDate = effectiveReceivedDate(b);
    const avail = Number(b.quantity || 0);
    const unitCost = Number(b.unit_cost || 0);
    const pick = remainingToPick > 0 ? Math.min(avail, remainingToPick) : 0;
    remainingToPick = round3(Math.max(0, remainingToPick - pick));
    const after = round3(avail - pick);
    return {
      item_id: b.id,
      location_id: b.location_id,
      location_code: b.location_code,
      row_code: b.row_code,
      bay_no: b.bay_no,
      floor_no: b.floor_no,
      position: b.position,
      item_name: b.item_name,
      sku: b.sku || "",
      unit: b.unit || "pcs",
      batch_no: b.batch_no || "",
      supplier: b.supplier || "",
      received_date: recDate,
      expiry_date: b.expiry_date || "",
      age_days: calcAgeDays(recDate),
      unit_cost: round2(unitCost),
      pick_cost: round2(pick * unitCost),
      available_qty: avail,
      pick_qty: round3(pick),
      remaining_after: after,
      empties_bin: pick > 0 && after === 0,
      fifo_rank: idx + 1,
    };
  });

  const picks = batches.filter((x) => x.pick_qty > 0);
  const totalDispatchCost = round2(picks.reduce((s, x) => s + x.pick_cost, 0));

  return {
    item_name: sorted[0]?.item_name || itemName,
    sku: sorted[0]?.sku || sku || "",
    unit: sorted[0]?.unit || "pcs",
    rotation_policy: policy,
    currency_symbol: settings.currency_symbol || "₹",
    requested_qty: round3(reqQty || 0),
    total_available: totalAvailable,
    total_on_hand_value: totalOnHandValue,
    dispatch_cost: totalDispatchCost,
    sufficient: Number(reqQty || 0) <= totalAvailable + 1e-9,
    shortfall: round3(Math.max(0, Number(reqQty || 0) - totalAvailable)),
    remaining_total: round3(Math.max(0, totalAvailable - Number(reqQty || 0))),
    batches,
    picks,
  };
}

async function handleFifoDispatch(db, body) {
  let itemName = String(body.item_name || "").trim();
  let sku = String(body.sku || "").trim();
  if (!itemName && body.item_key) {
    const parts = String(body.item_key).split("||");
    itemName = parts[0] || "";
    sku = parts[1] || "";
  }
  if (!itemName) throw new Error("Item name is required");
  const qty = Number(body.quantity || 0);
  if (!Number.isFinite(qty) || qty <= 0) throw new Error("Dispatch quantity must be greater than 0");

  const plan = await computeFifoPlan(db, itemName, sku, qty);
  if (plan.batches.length === 0) throw new Error("No available stock found for this item");
  if (!plan.sufficient) {
    throw new Error(`Insufficient stock: requested ${qty} ${plan.unit}, only ${plan.total_available} ${plan.unit} available`);
  }

  const removeIfZero = body.remove_if_zero !== false;
  const tag = plan.rotation_policy === "fefo" ? "[FEFO]" : "[FIFO]";
  const rawRef = String(body.reference || "").trim();
  const reference = rawRef ? `${tag} ${rawRef}` : tag;
  const operator = String(body.operator || "").trim();
  const notes = String(body.notes || "").trim();
  const ts = nowIso();
  const stmts = [];

  for (const p of plan.picks) {
    if (p.empties_bin && removeIfZero) {
      stmts.push(db.prepare("DELETE FROM inventory_items WHERE id = ?").bind(p.item_id));
    } else {
      stmts.push(db.prepare("UPDATE inventory_items SET quantity = ?, updated_at = ? WHERE id = ?").bind(p.remaining_after, ts, p.item_id));
    }
    const costNote = p.unit_cost > 0 ? ` · Cost: ${plan.currency_symbol}${p.pick_cost}` : "";
    stmts.push(
      movementStmt(db, {
        location_id: p.location_id,
        location_code: p.location_code,
        item_id: p.item_id,
        item_name: p.item_name,
        sku: p.sku,
        action: "STOCK_OUT",
        qty_change: -p.pick_qty,
        qty_before: p.available_qty,
        qty_after: p.remaining_after,
        reference,
        operator,
        notes: (notes || `${plan.rotation_policy.toUpperCase()} #${p.fifo_rank} (Received ${p.received_date})`) + costNote,
      })
    );
  }

  await db.batch(stmts);
  return {
    ok: true,
    item_name: plan.item_name,
    sku: plan.sku,
    unit: plan.unit,
    rotation_policy: plan.rotation_policy,
    currency_symbol: plan.currency_symbol,
    dispatched_qty: qty,
    dispatch_cost: plan.dispatch_cost,
    remaining_total: plan.remaining_total,
    reference,
    operator,
    dispatched_at: ts,
    picks: plan.picks,
  };
}

async function handleFifoAging(db, bucketFilter = "all") {
  const settings = await getSettings(db);
  const { results } = await db
    .prepare(
      `SELECT i.*, l.location_code, l.row_code, l.bay_no, l.floor_no, l.position
       FROM inventory_items i JOIN locations l ON l.id = i.location_id
       WHERE i.quantity > 0`
    )
    .all();

  const buckets = {
    "0-30": { key: "0-30", label: "0–30 Days (Fresh)", batches: 0, units: 0, value: 0 },
    "31-60": { key: "31-60", label: "31–60 Days", batches: 0, units: 0, value: 0 },
    "61-90": { key: "61-90", label: "61–90 Days (Slow)", batches: 0, units: 0, value: 0 },
    "90+": { key: "90+", label: "90+ Days (Critical)", batches: 0, units: 0, value: 0 },
  };

  let totalValue = 0;
  let totalUnits = 0;
  let expiringSoon = 0;
  const rows = [];

  for (const r of results || []) {
    const recDate = effectiveReceivedDate(r);
    const age = calcAgeDays(recDate);
    const bKey = agingBucket(age);
    const qty = Number(r.quantity || 0);
    const uCost = Number(r.unit_cost || 0);
    const val = round2(qty * uCost);
    buckets[bKey].batches += 1;
    buckets[bKey].units = round3(buckets[bKey].units + qty);
    buckets[bKey].value = round2(buckets[bKey].value + val);
    totalUnits = round3(totalUnits + qty);
    totalValue = round2(totalValue + val);

    let daysToExpiry = null;
    if (r.expiry_date && /^\d{4}-\d{2}-\d{2}$/.test(r.expiry_date)) {
      daysToExpiry = Math.round((Date.parse(`${r.expiry_date}T00:00:00Z`) - Date.parse(`${todayIso()}T00:00:00Z`)) / 86400000);
      if (daysToExpiry <= 30) expiringSoon += 1;
    }

    rows.push({
      item_id: r.id,
      item_name: r.item_name,
      sku: r.sku || "",
      category: r.category || "",
      location_code: r.location_code,
      batch_no: r.batch_no || "",
      supplier: r.supplier || "",
      quantity: qty,
      unit: r.unit || "pcs",
      unit_cost: round2(uCost),
      total_value: val,
      received_date: recDate,
      expiry_date: r.expiry_date || "",
      days_to_expiry: daysToExpiry,
      age_days: age,
      bucket: bKey,
      is_slow_moving: age >= settings.slow_moving_days,
    });
  }

  rows.sort((a, b) => b.age_days - a.age_days || a.item_name.localeCompare(b.item_name));
  const filtered =
    bucketFilter === "slow"
      ? rows.filter((r) => r.is_slow_moving)
      : bucketFilter && bucketFilter !== "all"
        ? rows.filter((r) => r.bucket === bucketFilter)
        : rows;

  return {
    currency_symbol: settings.currency_symbol,
    slow_moving_days: settings.slow_moving_days,
    total_batches: rows.length,
    total_units: totalUnits,
    total_value: totalValue,
    expiring_soon: expiringSoon,
    buckets: Object.values(buckets),
    batches: filtered,
  };
}

async function handleFifoAudit(db) {
  const settings = await getSettings(db);
  const { results } = await db
    .prepare("SELECT * FROM movements WHERE action = 'STOCK_OUT' ORDER BY id DESC LIMIT 300")
    .all();

  const outRows = results || [];
  let compliant = 0;
  let overrides = 0;
  let manual = 0;
  const exceptions = [];
  const fifoDispatches = [];

  for (const m of outRows) {
    const ref = String(m.reference || "");
    if (ref.includes("[FIFO OVERRIDE]")) {
      overrides += 1;
      exceptions.push(m);
    } else if (ref.includes("[FIFO]") || ref.includes("[FEFO]")) {
      compliant += 1;
      fifoDispatches.push(m);
    } else {
      manual += 1;
    }
  }

  const tracked = compliant + overrides;
  const compliancePct = tracked > 0 ? Math.round((compliant / tracked) * 1000) / 10 : 100;

  return {
    fifo_mode: settings.fifo_mode,
    rotation_policy: settings.rotation_policy,
    total_stock_outs: outRows.length,
    compliant_count: compliant,
    override_count: overrides,
    legacy_manual_count: manual,
    compliance_pct: compliancePct,
    exceptions: exceptions.slice(0, 50),
    recent_fifo: fifoDispatches.slice(0, 50),
  };
}

async function handleNextLot(db) {
  const stamp = todayIso().replace(/-/g, "");
  const prefix = `LOT-${stamp}-`;
  const row = await db
    .prepare("SELECT COUNT(*) AS cnt FROM inventory_items WHERE batch_no LIKE ?")
    .bind(`${prefix}%`)
    .first();
  const nextSeq = String((row?.cnt || 0) + 1).padStart(3, "0");
  return { lot_no: `${prefix}${nextSeq}` };
}

async function handleExportBackupJson(db) {
  const [settingsRes, locNotesRes, itemsRes, movRes] = await db.batch([
    db.prepare("SELECT key, value FROM settings"),
    db.prepare("SELECT location_code, notes, is_blocked FROM locations WHERE is_blocked = 1 OR TRIM(notes) != ''"),
    db.prepare(`SELECT i.*, l.location_code FROM inventory_items i JOIN locations l ON l.id = i.location_id ORDER BY i.id ASC`),
    db.prepare("SELECT * FROM movements ORDER BY id ASC"),
  ]);
  const backup = {
    app: "RackTrack Warehouse Rack Manager",
    runtime: "cloudflare-d1",
    exported_at: nowIso(),
    settings: settingsRes.results || [],
    location_flags: locNotesRes.results || [],
    inventory_items: itemsRes.results || [],
    movements: movRes.results || [],
  };
  const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, "");
  return downloadResp(
    JSON.stringify(backup, null, 2),
    `warehouse_backup_${stamp}.json`,
    "application/json; charset=utf-8"
  );
}

// ---------- Main Worker Entry ----------

export default {
  async fetch(request, env) {
    // Optional HTTP Basic Auth (only enforced if APP_PASSWORD secret is configured)
    const authChallenge = checkBasicAuth(request, env);
    if (authChallenge) return authChallenge;

    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method.toUpperCase();

    // Serve static frontend assets via Cloudflare Edge CDN
    if (!path.startsWith("/api/")) {
      return env.ASSETS.fetch(request);
    }

    if (!env.DB) {
      return errResp("D1 database binding 'DB' is missing. Check wrangler.jsonc.", 500);
    }

    try {
      await ensureInitialized(env.DB);
      const db = env.DB;
      const sp = url.searchParams;

      // ---------- GET ----------
      if (method === "GET") {
        if (path === "/api/overview") return jsonResp(await handleOverview(db));
        if (path === "/api/settings") return jsonResp(await getSettings(db));
        if (path === "/api/rows") return jsonResp({ rows: await getRowsList(db) });
        if (path === "/api/floorplan") return jsonResp(await handleFloorplan(db));

        const rackMatch = path.match(/^\/api\/rows\/([A-Za-z])\/rack$/);
        if (rackMatch) return jsonResp(await handleRowRack(db, rackMatch[1]));

        const serMatch = path.match(/^\/api\/rows\/([A-Za-z])\/serials$/);
        if (serMatch) return jsonResp(await handleRowSerials(db, serMatch[1]));

        if (path === "/api/locations") return jsonResp(await handleLocationsSearch(db, sp));
        if (path.startsWith("/api/locations/")) {
          const ref = decodeURIComponent(path.slice("/api/locations/".length));
          return jsonResp(await handleLocationDetail(db, ref));
        }

        if (path === "/api/items") return jsonResp(await handleItemsCatalog(db, sp));
        if (path === "/api/fifo/items") return jsonResp(await handleFifoItems(db));
        if (path === "/api/fifo/aging") return jsonResp(await handleFifoAging(db, sp.get("bucket") || "all"));
        if (path === "/api/fifo/audit") return jsonResp(await handleFifoAudit(db));
        if (path === "/api/fifo/next-lot") return jsonResp(await handleNextLot(db));
        if (path === "/api/fifo/preview") {
          let itemName = (sp.get("item_name") || "").trim();
          let sku = (sp.get("sku") || "").trim();
          if (!itemName && sp.get("item_key")) {
            const parts = sp.get("item_key").split("||");
            itemName = parts[0] || "";
            sku = parts[1] || "";
          }
          const qty = Number(sp.get("qty") || 0);
          if (!itemName) return errResp("item_name or item_key is required", 400);
          return jsonResp(await computeFifoPlan(db, itemName, sku, qty));
        }

        if (path === "/api/movements") {
          const action = (sp.get("action") || "").trim().toUpperCase();
          const q = (sp.get("q") || "").trim();
          const limit = Math.max(1, Math.min(500, parseInt(sp.get("limit") || "100", 10) || 100));
          const where = [];
          const args = [];
          if (action && action !== "ALL") {
            where.push("action = ?");
            args.push(action);
          }
          if (q) {
            const like = `%${q}%`;
            where.push("(location_code LIKE ? OR item_name LIKE ? OR sku LIKE ? OR operator LIKE ? OR reference LIKE ?)");
            args.push(like, like, like, like, like);
          }
          const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
          const { results } = await db
            .prepare(`SELECT * FROM movements ${whereSql} ORDER BY id DESC LIMIT ?`)
            .bind(...args, limit)
            .all();
          return jsonResp({ movements: results || [] });
        }

        if (path === "/api/export/inventory.csv") {
          const settings = await getSettings(db);
          const { results } = await db
            .prepare(
              `SELECT l.location_code, l.row_code, l.section_code, l.bay_no, l.floor_no,
                      CASE WHEN l.floor_no >= ? THEN 'Mezzanine' ELSE 'Ground' END AS zone,
                      l.position, i.item_name, i.sku, i.category, i.quantity, i.unit,
                      i.min_stock, i.batch_no, i.supplier, i.expiry_date,
                      COALESCE(NULLIF(i.received_date, ''), SUBSTR(i.created_at, 1, 10)) AS received_date,
                      i.notes, i.updated_at
               FROM inventory_items i JOIN locations l ON l.id = i.location_id
               ORDER BY l.row_code, l.serial_no,
                        CASE l.position WHEN 'L' THEN 1 WHEN 'M' THEN 2 ELSE 3 END, i.item_name`
            )
            .bind(settings.mezzanine_start_floor)
            .all();
          const headers = [
            "Location Code", "Row", "Section", "Bay", "Floor", "Zone", "Position",
            "Item Name", "SKU", "Category", "Quantity", "Unit", "Min Stock",
            "Batch No", "Supplier", "Expiry Date", "Received Date", "Age (Days)", "Notes", "Updated At",
          ];
          const csv = toCsv(
            headers,
            (results || []).map((r) => [
              r.location_code, r.row_code, r.section_code, r.bay_no, r.floor_no, r.zone,
              r.position, r.item_name, r.sku, r.category, r.quantity, r.unit,
              r.min_stock, r.batch_no, r.supplier, r.expiry_date, r.received_date,
              calcAgeDays(r.received_date), r.notes, r.updated_at,
            ])
          );
          return downloadResp(csv, `warehouse_inventory_${new Date().toISOString().slice(0, 10)}.csv`, "text/csv; charset=utf-8");
        }

        if (path === "/api/export/empty-bins.csv") {
          const settings = await getSettings(db);
          const { results } = await db
            .prepare(
              `SELECT l.location_code, l.row_code, l.section_code, l.bay_no, l.floor_no,
                      CASE WHEN l.floor_no >= ? THEN 'Mezzanine' ELSE 'Ground' END AS zone,
                      l.position, l.notes
               FROM locations l
               WHERE l.is_blocked = 0
                 AND NOT EXISTS (SELECT 1 FROM inventory_items i WHERE i.location_id = l.id)
               ORDER BY l.row_code, l.serial_no,
                        CASE l.position WHEN 'L' THEN 1 WHEN 'M' THEN 2 ELSE 3 END`
            )
            .bind(settings.mezzanine_start_floor)
            .all();
          const csv = toCsv(
            ["Location Code", "Row", "Section", "Bay", "Floor", "Zone", "Position", "Notes"],
            (results || []).map((r) => [r.location_code, r.row_code, r.section_code, r.bay_no, r.floor_no, r.zone, r.position, r.notes])
          );
          return downloadResp(csv, `warehouse_empty_bins_${new Date().toISOString().slice(0, 10)}.csv`, "text/csv; charset=utf-8");
        }

        if (path === "/api/export/movements.csv") {
          const { results } = await db
            .prepare(
              `SELECT created_at, action, location_code, item_name, sku,
                      qty_before, qty_change, qty_after, reference, operator, notes
               FROM movements ORDER BY id DESC`
            )
            .all();
          const csv = toCsv(
            ["Timestamp", "Action", "Location Code", "Item Name", "SKU", "Qty Before", "Qty Change", "Qty After", "Reference", "Operator", "Notes"],
            (results || []).map((r) => [r.created_at, r.action, r.location_code, r.item_name, r.sku, r.qty_before, r.qty_change, r.qty_after, r.reference, r.operator, r.notes])
          );
          return downloadResp(csv, `warehouse_movements_${new Date().toISOString().slice(0, 10)}.csv`, "text/csv; charset=utf-8");
        }

        if (path === "/api/export/aging.csv") {
          const aging = await handleFifoAging(db, "all");
          const csv = toCsv(
            ["Item Name", "SKU", "Category", "Location Code", "Batch No", "Supplier", "Quantity", "Unit", "Unit Cost", "Total Value", "Received Date", "Age (Days)", "Aging Bucket", "Expiry Date", "Slow Moving"],
            aging.batches.map((b) => [
              b.item_name, b.sku, b.category, b.location_code, b.batch_no, b.supplier,
              b.quantity, b.unit, b.unit_cost, b.total_value, b.received_date,
              b.age_days, b.bucket, b.expiry_date, b.is_slow_moving ? "YES" : "NO",
            ])
          );
          return downloadResp(csv, `warehouse_fifo_aging_${todayIso()}.csv`, "text/csv; charset=utf-8");
        }

        if (path === "/api/export/template.csv") {
          const csv = toCsv(
            ["location_code", "item_name", "sku", "category", "quantity", "unit", "min_stock", "batch_no", "supplier", "received_date", "expiry_date", "unit_cost", "notes"],
            [["A - A20 - L", "MCB 32A Single Pole", "ELC-MCB-32", "Electrical", "50", "pcs", "10", "LOT-001", "Schneider", todayIso(), "", "245", "Optional note"]]
          );
          return downloadResp(csv, "warehouse_import_template.csv", "text/csv; charset=utf-8");
        }

        if (path === "/api/export/backup.json" || path === "/api/export/database.db") {
          return await handleExportBackupJson(db);
        }

        return errResp("Endpoint not found", 404);
      }

      // ---------- POST ----------
      if (method === "POST") {
        const body = await request.json().catch(() => ({}));
        if (path === "/api/items") return jsonResp(await handleCreateItem(db, body), 201);
        if (path === "/api/fifo/dispatch") return jsonResp(await handleFifoDispatch(db, body));
        if (path === "/api/items/move") {
          const res = await handleMoveItem(db, body);
          return res ? jsonResp(res) : errResp("Item not found", 404);
        }
        const adjMatch = path.match(/^\/api\/items\/(\d+)\/adjust$/);
        if (adjMatch) {
          const res = await handleAdjustItem(db, parseInt(adjMatch[1], 10), body);
          if (!res) return errResp("Item not found", 404);
          if (res._status) {
            const { _status, ...payload } = res;
            return jsonResp(payload, _status);
          }
          return jsonResp(res);
        }
        if (path === "/api/import/csv") return jsonResp(await handleImportCsv(db, body));
        if (path === "/api/seed-sample") return jsonResp(await handleSeedSample(db));
        if (path === "/api/clear-inventory") {
          if (body.confirm !== "CLEAR") return errResp("Confirmation required (send confirm: 'CLEAR')", 400);
          await db.batch([
            db.prepare("DELETE FROM inventory_items"),
            db.prepare("DELETE FROM movements"),
            db.prepare("UPDATE locations SET is_blocked = 0, notes = ''"),
          ]);
          return jsonResp({ ok: true, message: "All inventory items and logs cleared. Rack layout preserved." });
        }
        return errResp("Endpoint not found", 404);
      }

      // ---------- PUT ----------
      if (method === "PUT") {
        const body = await request.json().catch(() => ({}));
        const itemMatch = path.match(/^\/api\/items\/(\d+)$/);
        if (itemMatch) {
          const res = await handleUpdateItem(db, parseInt(itemMatch[1], 10), body);
          return res ? jsonResp(res) : errResp("Item not found", 404);
        }
        if (path.startsWith("/api/locations/")) {
          const ref = decodeURIComponent(path.slice("/api/locations/".length));
          const loc = await db
            .prepare("SELECT * FROM locations WHERE id = ? OR norm_code = ? OR UPPER(location_code) = UPPER(?)")
            .bind(/^\d+$/.test(ref) ? parseInt(ref, 10) : -1, normalizeCode(ref), ref)
            .first();
          if (!loc) return errResp("Location not found", 404);
          const notes = String(body.notes ?? loc.notes).trim();
          const isBlocked = body.is_blocked === undefined ? loc.is_blocked : body.is_blocked ? 1 : 0;
          await db.prepare("UPDATE locations SET notes = ?, is_blocked = ? WHERE id = ?").bind(notes, isBlocked, loc.id).run();
          return jsonResp(await handleLocationDetail(db, String(loc.id)));
        }
        if (path === "/api/settings") {
          const stmts = [];
          const allowed = ["warehouse_name", "mezzanine_start_floor", "default_unit", "numbering_direction", "fifo_mode", "rotation_policy", "currency_symbol", "slow_moving_days"];
          for (const k of allowed) {
            if (body[k] !== undefined && body[k] !== null) {
              let val = String(body[k]).trim();
              if (k === "mezzanine_start_floor") {
                const n = parseInt(val, 10);
                if (!Number.isFinite(n) || n < 1 || n > 10) throw new Error("Mezzanine start floor must be between 1 and 10");
                val = String(n);
              }
              if (k === "slow_moving_days") {
                const n = parseInt(val, 10);
                if (!Number.isFinite(n) || n < 1 || n > 3650) throw new Error("slow_moving_days must be between 1 and 3650");
                val = String(n);
              }
              if (k === "numbering_direction" && !["rtl", "ltr"].includes(val)) {
                throw new Error("numbering_direction must be 'rtl' or 'ltr'");
              }
              if (k === "fifo_mode" && !["strict", "warn", "off"].includes(val)) {
                throw new Error("fifo_mode must be 'strict', 'warn', or 'off'");
              }
              if (k === "rotation_policy" && !["fifo", "fefo"].includes(val)) {
                throw new Error("rotation_policy must be 'fifo' or 'fefo'");
              }
              stmts.push(db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)").bind(k, val));
            }
          }
          if (stmts.length) await db.batch(stmts);
          return jsonResp(await getSettings(db));
        }
        return errResp("Endpoint not found", 404);
      }

      // ---------- DELETE ----------
      if (method === "DELETE") {
        const itemMatch = path.match(/^\/api\/items\/(\d+)$/);
        if (itemMatch) {
          const itemId = parseInt(itemMatch[1], 10);
          const item = await db
            .prepare("SELECT i.*, l.location_code FROM inventory_items i JOIN locations l ON l.id = i.location_id WHERE i.id = ?")
            .bind(itemId)
            .first();
          if (!item) return errResp("Item not found", 404);
          await db.batch([
            db.prepare("DELETE FROM inventory_items WHERE id = ?").bind(itemId),
            movementStmt(db, {
              location_id: item.location_id,
              location_code: item.location_code,
              item_id: itemId,
              item_name: item.item_name,
              sku: item.sku,
              action: "DELETE",
              qty_change: -Number(item.quantity),
              qty_before: Number(item.quantity),
              qty_after: 0,
              operator: sp.get("operator") || "",
              notes: sp.get("notes") || "Removed from location",
            }),
          ]);
          return jsonResp({ ok: true });
        }
        return errResp("Endpoint not found", 404);
      }

      return errResp("Method not allowed", 405);
    } catch (err) {
      const msg = err?.message || String(err);
      const isUserErr =
        /required|not found|cannot|invalid|same|between|unknown|must be|empty|missing/i.test(msg);
      return errResp(msg, isUserErr ? 400 : 500);
    }
  },
};
