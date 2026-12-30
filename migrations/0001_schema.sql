-- RackTrack Warehouse Rack Manager — Cloudflare D1 Schema
-- Matches the 8-row (A-H), 9-floor, 1,062-section (3,186 L/M/R bins) blueprint.

CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS rows_config (
    row_code TEXT PRIMARY KEY,
    col_index INTEGER NOT NULL,
    bays INTEGER NOT NULL,
    rack_type TEXT NOT NULL,
    width_ft REAL NOT NULL,
    blocks_json TEXT NOT NULL,
    description TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS locations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    location_code TEXT UNIQUE NOT NULL,
    norm_code TEXT NOT NULL,
    row_code TEXT NOT NULL,
    serial_no INTEGER NOT NULL,
    section_code TEXT NOT NULL,
    bay_no INTEGER NOT NULL,
    block_no INTEGER NOT NULL,
    floor_no INTEGER NOT NULL,
    position TEXT NOT NULL,
    notes TEXT DEFAULT '',
    is_blocked INTEGER DEFAULT 0,
    FOREIGN KEY (row_code) REFERENCES rows_config(row_code)
);

CREATE INDEX IF NOT EXISTS idx_loc_row ON locations(row_code);
CREATE INDEX IF NOT EXISTS idx_loc_row_serial ON locations(row_code, serial_no);
CREATE INDEX IF NOT EXISTS idx_loc_row_bay ON locations(row_code, bay_no);
CREATE INDEX IF NOT EXISTS idx_loc_norm ON locations(norm_code);
CREATE INDEX IF NOT EXISTS idx_loc_section ON locations(section_code);

CREATE TABLE IF NOT EXISTS inventory_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    location_id INTEGER NOT NULL,
    item_name TEXT NOT NULL,
    sku TEXT DEFAULT '',
    category TEXT DEFAULT '',
    quantity REAL NOT NULL DEFAULT 0,
    unit TEXT DEFAULT 'pcs',
    min_stock REAL DEFAULT 0,
    batch_no TEXT DEFAULT '',
    supplier TEXT DEFAULT '',
    expiry_date TEXT DEFAULT '',
    notes TEXT DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    FOREIGN KEY (location_id) REFERENCES locations(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_items_loc ON inventory_items(location_id);
CREATE INDEX IF NOT EXISTS idx_items_name ON inventory_items(item_name);
CREATE INDEX IF NOT EXISTS idx_items_sku ON inventory_items(sku);
CREATE INDEX IF NOT EXISTS idx_items_category ON inventory_items(category);

CREATE TABLE IF NOT EXISTS movements (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    location_id INTEGER,
    location_code TEXT NOT NULL,
    item_id INTEGER,
    item_name TEXT NOT NULL,
    sku TEXT DEFAULT '',
    action TEXT NOT NULL,
    qty_change REAL DEFAULT 0,
    qty_before REAL DEFAULT 0,
    qty_after REAL DEFAULT 0,
    reference TEXT DEFAULT '',
    operator TEXT DEFAULT '',
    notes TEXT DEFAULT '',
    created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_mov_created ON movements(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_mov_action ON movements(action);
CREATE INDEX IF NOT EXISTS idx_mov_loc ON movements(location_code);

-- Default settings
INSERT OR IGNORE INTO settings (key, value) VALUES
    ('warehouse_name', 'Main Warehouse — A to H Racking'),
    ('mezzanine_start_floor', '6'),
    ('default_unit', 'pcs'),
    ('numbering_direction', 'rtl');

-- Exact CAD blueprint row definitions (total: 118 bays, 1,062 sections, 3,186 bins)
INSERT OR REPLACE INTO rows_config (row_code, col_index, bays, rack_type, width_ft, blocks_json, description) VALUES
    ('A', 1, 16, 'single-left',  4.0, '[5,5,6]', 'Column 1 — Left Wall Single Rack'),
    ('B', 2, 15, 'double-left',  4.0, '[5,5,5]', 'Column 2 — Back-to-Back Pair 1 (Left)'),
    ('C', 3, 15, 'double-right', 4.0, '[5,5,5]', 'Column 3 — Back-to-Back Pair 1 (Right)'),
    ('D', 4, 13, 'double-left',  4.0, '[5,5,3]', 'Column 4 — Center Pair 2 (Left)'),
    ('E', 5, 13, 'double-right', 4.0, '[5,5,3]', 'Column 5 — Center Pair 2 (Right)'),
    ('F', 6, 15, 'double-left',  4.0, '[5,5,5]', 'Column 6 — Back-to-Back Pair 3 (Left)'),
    ('G', 7, 15, 'double-right', 4.0, '[5,5,5]', 'Column 7 — Back-to-Back Pair 3 (Right)'),
    ('H', 8, 16, 'single-right', 4.0, '[5,5,6]', 'Column 8 — Right Wall Single Rack');
