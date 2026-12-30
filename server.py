#!/usr/bin/env python3
"""
Warehouse Rack Manager — Zero-dependency Python + SQLite backend.
Matches the 8-row (A-H), 9-floor, 1,062-section (3,186 L/M/R bins) warehouse layout.
"""

from __future__ import annotations

import csv
import io
import json
import mimetypes
import os
import re
import sqlite3
import sys
import threading
import urllib.parse
from datetime import datetime
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

BASE_DIR = Path(__file__).resolve().parent
DATA_DIR = BASE_DIR / "data"
STATIC_DIR = BASE_DIR / "static"
DB_PATH = DATA_DIR / "warehouse.db"

# Exact layout from warehouse CAD floorplan PDF:
#   TOTAL COLUMNS = 8 (Rows A to H)
#   ROWS IN 1ST & 8TH COLUMNS = 16 (blocks: 5 + 5 + 6)
#   ROWS IN 2ND, 3RD, 6TH & 7TH COLUMNS = 15 (blocks: 5 + 5 + 5)
#   ROWS IN 4TH & 5TH COLUMNS = 13 (blocks: 5 + 5 + 3)
#   TOTAL FLOORS = 9
#   TOTAL RACK SECTIONS = 1062
#   POSITIONS PER SECTION = L, M, R => 3186 bins
ROW_SPECS = [
    ("A", 1, 16, "single-left", 4.0, [5, 5, 6], "Column 1 — Left Wall Single Rack"),
    ("B", 2, 15, "double-left", 4.0, [5, 5, 5], "Column 2 — Back-to-Back Pair 1 (Left)"),
    ("C", 3, 15, "double-right", 4.0, [5, 5, 5], "Column 3 — Back-to-Back Pair 1 (Right)"),
    ("D", 4, 13, "double-left", 4.0, [5, 5, 3], "Column 4 — Center Pair 2 (Left)"),
    ("E", 5, 13, "double-right", 4.0, [5, 5, 3], "Column 5 — Center Pair 2 (Right)"),
    ("F", 6, 15, "double-left", 4.0, [5, 5, 5], "Column 6 — Back-to-Back Pair 3 (Left)"),
    ("G", 7, 15, "double-right", 4.0, [5, 5, 5], "Column 7 — Back-to-Back Pair 3 (Right)"),
    ("H", 8, 16, "single-right", 4.0, [5, 5, 6], "Column 8 — Right Wall Single Rack"),
]

FLOORS_PER_BAY = 9
POSITIONS = ("L", "M", "R")

DEFAULT_SETTINGS = {
    "warehouse_name": "Main Warehouse — A to H Racking",
    "mezzanine_start_floor": "6",
    "default_unit": "pcs",
    "numbering_direction": "rtl",  # Right to left (A1-A9 on right, A10-A18 to its left)
}

_db_lock = threading.Lock()


def now_iso() -> str:
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S")


def normalize_code(text: str) -> str:
    return re.sub(r"[^a-z0-9]", "", (text or "").lower())


def format_location_code(row_code: str, serial_no: int, position: str) -> str:
    return f"{row_code} - {row_code}{serial_no} - {position}"


def bay_to_block(bay_no: int, blocks: list[int]) -> int:
    running = 0
    for idx, count in enumerate(blocks, start=1):
        running += count
        if bay_no <= running:
            return idx
    return len(blocks)


def get_conn() -> sqlite3.Connection:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(DB_PATH), timeout=30.0)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA foreign_keys=ON")
    return conn


def init_db() -> None:
    with _db_lock:
        conn = get_conn()
        try:
            conn.executescript(
                """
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
                """
            )

            # Ensure default settings
            for k, v in DEFAULT_SETTINGS.items():
                conn.execute(
                    "INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)", (k, v)
                )

            # Ensure row configs match exact PDF layout
            for row_code, col_idx, bays, rack_type, width_ft, blocks, desc in ROW_SPECS:
                conn.execute(
                    """
                    INSERT OR REPLACE INTO rows_config
                        (row_code, col_index, bays, rack_type, width_ft, blocks_json, description)
                    VALUES (?, ?, ?, ?, ?, ?, ?)
                    """,
                    (row_code, col_idx, bays, rack_type, width_ft, json.dumps(blocks), desc),
                )

            # Seed all 3,186 locations if missing
            existing_count = conn.execute("SELECT COUNT(*) FROM locations").fetchone()[0]
            if existing_count == 0:
                rows_to_insert = []
                for row_code, _col_idx, bays, _rack_type, _width_ft, blocks, _desc in ROW_SPECS:
                    for bay_no in range(1, bays + 1):
                        block_no = bay_to_block(bay_no, blocks)
                        for floor_no in range(1, FLOORS_PER_BAY + 1):
                            serial_no = (bay_no - 1) * FLOORS_PER_BAY + floor_no
                            section_code = f"{row_code}{serial_no}"
                            for pos in POSITIONS:
                                loc_code = format_location_code(row_code, serial_no, pos)
                                rows_to_insert.append(
                                    (
                                        loc_code,
                                        normalize_code(loc_code),
                                        row_code,
                                        serial_no,
                                        section_code,
                                        bay_no,
                                        block_no,
                                        floor_no,
                                        pos,
                                    )
                                )
                conn.executemany(
                    """
                    INSERT INTO locations
                        (location_code, norm_code, row_code, serial_no, section_code,
                         bay_no, block_no, floor_no, position)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    rows_to_insert,
                )
            conn.commit()
        finally:
            conn.close()


def get_settings_dict(conn: sqlite3.Connection) -> dict[str, Any]:
    rows = conn.execute("SELECT key, value FROM settings").fetchall()
    data = dict(DEFAULT_SETTINGS)
    for r in rows:
        data[r["key"]] = r["value"]
    try:
        data["mezzanine_start_floor"] = max(1, min(10, int(data["mezzanine_start_floor"])))
    except ValueError:
        data["mezzanine_start_floor"] = 6
    return data


def get_rows_list(conn: sqlite3.Connection) -> list[dict[str, Any]]:
    rows = conn.execute(
        "SELECT * FROM rows_config ORDER BY col_index ASC"
    ).fetchall()
    result = []
    for r in rows:
        result.append(
            {
                "row_code": r["row_code"],
                "col_index": r["col_index"],
                "bays": r["bays"],
                "sections": r["bays"] * FLOORS_PER_BAY,
                "bins": r["bays"] * FLOORS_PER_BAY * 3,
                "rack_type": r["rack_type"],
                "width_ft": r["width_ft"],
                "blocks": json.loads(r["blocks_json"]),
                "description": r["description"],
            }
        )
    return result


def log_movement(
    conn: sqlite3.Connection,
    *,
    location_id: int | None,
    location_code: str,
    item_id: int | None,
    item_name: str,
    sku: str = "",
    action: str,
    qty_change: float = 0,
    qty_before: float = 0,
    qty_after: float = 0,
    reference: str = "",
    operator: str = "",
    notes: str = "",
) -> None:
    conn.execute(
        """
        INSERT INTO movements
            (location_id, location_code, item_id, item_name, sku, action,
             qty_change, qty_before, qty_after, reference, operator, notes, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            location_id,
            location_code,
            item_id,
            item_name,
            sku or "",
            action,
            float(qty_change),
            float(qty_before),
            float(qty_after),
            reference or "",
            operator or "",
            notes or "",
            now_iso(),
        ),
    )


def build_overview(conn: sqlite3.Connection) -> dict[str, Any]:
    settings = get_settings_dict(conn)
    mezz_start = settings["mezzanine_start_floor"]

    total_bins = conn.execute("SELECT COUNT(*) FROM locations").fetchone()[0]
    total_sections = conn.execute(
        "SELECT COUNT(DISTINCT section_code) FROM locations"
    ).fetchone()[0]
    blocked_bins = conn.execute(
        "SELECT COUNT(*) FROM locations WHERE is_blocked = 1"
    ).fetchone()[0]
    occupied_bins = conn.execute(
        "SELECT COUNT(DISTINCT location_id) FROM inventory_items"
    ).fetchone()[0]
    total_item_records = conn.execute(
        "SELECT COUNT(*) FROM inventory_items"
    ).fetchone()[0]
    unique_items = conn.execute(
        "SELECT COUNT(DISTINCT LOWER(TRIM(item_name))) FROM inventory_items"
    ).fetchone()[0]
    total_qty = conn.execute(
        "SELECT COALESCE(SUM(quantity), 0) FROM inventory_items"
    ).fetchone()[0]
    low_stock_count = conn.execute(
        "SELECT COUNT(*) FROM inventory_items WHERE min_stock > 0 AND quantity <= min_stock"
    ).fetchone()[0]

    ground_occupied = conn.execute(
        """
        SELECT COUNT(DISTINCT i.location_id)
        FROM inventory_items i
        JOIN locations l ON l.id = i.location_id
        WHERE l.floor_no < ?
        """,
        (mezz_start,),
    ).fetchone()[0]
    ground_total = conn.execute(
        "SELECT COUNT(*) FROM locations WHERE floor_no < ?", (mezz_start,)
    ).fetchone()[0]
    mezz_occupied = conn.execute(
        """
        SELECT COUNT(DISTINCT i.location_id)
        FROM inventory_items i
        JOIN locations l ON l.id = i.location_id
        WHERE l.floor_no >= ?
        """,
        (mezz_start,),
    ).fetchone()[0]
    mezz_total = conn.execute(
        "SELECT COUNT(*) FROM locations WHERE floor_no >= ?", (mezz_start,)
    ).fetchone()[0]

    rows_stats = []
    for row_cfg in get_rows_list(conn):
        rc = row_cfg["row_code"]
        occ = conn.execute(
            """
            SELECT COUNT(DISTINCT i.location_id)
            FROM inventory_items i
            JOIN locations l ON l.id = i.location_id
            WHERE l.row_code = ?
            """,
            (rc,),
        ).fetchone()[0]
        rec_cnt = conn.execute(
            """
            SELECT COUNT(*)
            FROM inventory_items i
            JOIN locations l ON l.id = i.location_id
            WHERE l.row_code = ?
            """,
            (rc,),
        ).fetchone()[0]
        qty_sum = conn.execute(
            """
            SELECT COALESCE(SUM(i.quantity), 0)
            FROM inventory_items i
            JOIN locations l ON l.id = i.location_id
            WHERE l.row_code = ?
            """,
            (rc,),
        ).fetchone()[0]
        blk = conn.execute(
            "SELECT COUNT(*) FROM locations WHERE row_code = ? AND is_blocked = 1",
            (rc,),
        ).fetchone()[0]
        rows_stats.append(
            {
                **row_cfg,
                "occupied_bins": occ,
                "empty_bins": max(0, row_cfg["bins"] - occ - blk),
                "blocked_bins": blk,
                "item_records": rec_cnt,
                "total_qty": round(qty_sum, 3),
                "occupancy_pct": round((occ / row_cfg["bins"]) * 100, 1) if row_cfg["bins"] else 0,
            }
        )

    categories = [
        {"category": r["category"] or "Uncategorized", "records": r["cnt"], "total_qty": round(r["qty"], 3)}
        for r in conn.execute(
            """
            SELECT COALESCE(NULLIF(TRIM(category), ''), 'Uncategorized') AS category,
                   COUNT(*) AS cnt,
                   COALESCE(SUM(quantity), 0) AS qty
            FROM inventory_items
            GROUP BY 1
            ORDER BY cnt DESC, qty DESC
            LIMIT 12
            """
        ).fetchall()
    ]

    recent_movements = [
        dict(r)
        for r in conn.execute(
            "SELECT * FROM movements ORDER BY id DESC LIMIT 12"
        ).fetchall()
    ]

    return {
        "settings": settings,
        "summary": {
            "total_rows": 8,
            "total_bays": sum(r["bays"] for r in rows_stats),
            "total_sections": total_sections,
            "total_bins": total_bins,
            "occupied_bins": occupied_bins,
            "empty_bins": max(0, total_bins - occupied_bins - blocked_bins),
            "blocked_bins": blocked_bins,
            "total_item_records": total_item_records,
            "unique_items": unique_items,
            "total_qty": round(total_qty, 3),
            "low_stock_count": low_stock_count,
            "occupancy_pct": round((occupied_bins / total_bins) * 100, 1) if total_bins else 0,
            "ground_total": ground_total,
            "ground_occupied": ground_occupied,
            "mezz_total": mezz_total,
            "mezz_occupied": mezz_occupied,
        },
        "rows": rows_stats,
        "categories": categories,
        "recent_movements": recent_movements,
    }


def query_row_rack(conn: sqlite3.Connection, row_code: str) -> dict[str, Any]:
    row_code = row_code.upper()
    row_cfg = conn.execute(
        "SELECT * FROM rows_config WHERE row_code = ?", (row_code,)
    ).fetchone()
    if not row_cfg:
        raise ValueError(f"Unknown row: {row_code}")
    settings = get_settings_dict(conn)

    locs = conn.execute(
        """
        SELECT l.*,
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
                 CASE l.position WHEN 'L' THEN 1 WHEN 'M' THEN 2 ELSE 3 END ASC
        """,
        (row_code,),
    ).fetchall()

    return {
        "row": {
            "row_code": row_cfg["row_code"],
            "col_index": row_cfg["col_index"],
            "bays": row_cfg["bays"],
            "sections": row_cfg["bays"] * FLOORS_PER_BAY,
            "bins": row_cfg["bays"] * FLOORS_PER_BAY * 3,
            "rack_type": row_cfg["rack_type"],
            "width_ft": row_cfg["width_ft"],
            "blocks": json.loads(row_cfg["blocks_json"]),
            "description": row_cfg["description"],
        },
        "floors_per_bay": FLOORS_PER_BAY,
        "mezzanine_start_floor": settings["mezzanine_start_floor"],
        "numbering_direction": settings.get("numbering_direction", "rtl"),
        "locations": [dict(r) for r in locs],
    }


def query_floorplan_heatmap(conn: sqlite3.Connection) -> dict[str, Any]:
    settings = get_settings_dict(conn)
    rows = get_rows_list(conn)
    bay_stats = conn.execute(
        """
        SELECT l.row_code,
               l.bay_no,
               l.block_no,
               MIN(l.serial_no) AS serial_min,
               MAX(l.serial_no) AS serial_max,
               COUNT(DISTINCT l.id) AS total_bins,
               COUNT(DISTINCT i.location_id) AS occupied_bins,
               COUNT(i.id) AS item_records,
               COALESCE(SUM(i.quantity), 0) AS total_qty,
               SUM(CASE WHEN l.is_blocked = 1 THEN 1 ELSE 0 END) AS blocked_bins,
               COUNT(DISTINCT CASE WHEN i.min_stock > 0 AND i.quantity <= i.min_stock THEN i.id END) AS low_stock_count
        FROM locations l
        LEFT JOIN inventory_items i ON i.location_id = l.id
        GROUP BY l.row_code, l.bay_no, l.block_no
        ORDER BY l.row_code ASC, l.bay_no ASC
        """
    ).fetchall()

    # Wait: LEFT JOIN duplicates l.is_blocked when multiple items exist in same bin.
    # Let's compute blocked_bins cleanly in a second quick query.
    blocked_map: dict[tuple[str, int], int] = {}
    for b in conn.execute(
        "SELECT row_code, bay_no, COUNT(*) AS blk FROM locations WHERE is_blocked = 1 GROUP BY row_code, bay_no"
    ).fetchall():
        blocked_map[(b["row_code"], b["bay_no"])] = b["blk"]

    bays_by_row: dict[str, list[dict[str, Any]]] = {r["row_code"]: [] for r in rows}
    for s in bay_stats:
        d = dict(s)
        d["blocked_bins"] = blocked_map.get((d["row_code"], d["bay_no"]), 0)
        d["occupancy_pct"] = (
            round((d["occupied_bins"] / d["total_bins"]) * 100, 1) if d["total_bins"] else 0
        )
        d["total_qty"] = round(d["total_qty"], 3)
        bays_by_row[d["row_code"]].append(d)

    return {
        "settings": settings,
        "rows": rows,
        "bays_by_row": bays_by_row,
        "warehouse": {
            "width_ft": 62.0,
            "length_ft": 210.5,
            "panel_room": {"width_ft": 22.0, "length_ft": 12.0},
            "wall_clearance_ft": 2.0,
            "aisle_ft": 6.5,
            "single_rack_depth_ft": 4.0,
            "double_rack_depth_ft": 8.0,
            "cross_aisle_ft": 6.5,
        },
    }


def query_locations_search(conn: sqlite3.Connection, params: dict[str, str]) -> dict[str, Any]:
    settings = get_settings_dict(conn)
    mezz_start = settings["mezzanine_start_floor"]

    where: list[str] = []
    args: list[Any] = []

    row_code = (params.get("row") or "").strip().upper()
    if row_code and row_code != "ALL":
        where.append("l.row_code = ?")
        args.append(row_code)

    serial_raw = (params.get("serial") or "").strip().upper()
    if serial_raw and serial_raw != "ALL":
        m = re.match(r"^[A-H]?(\d+)$", serial_raw)
        if m:
            where.append("l.serial_no = ?")
            args.append(int(m.group(1)))
        else:
            where.append("UPPER(l.section_code) = ?")
            args.append(serial_raw)

    pos = (params.get("position") or "").strip().upper()
    if pos in POSITIONS:
        where.append("l.position = ?")
        args.append(pos)

    floor_raw = (params.get("floor") or "").strip().lower()
    if floor_raw == "ground":
        where.append("l.floor_no < ?")
        args.append(mezz_start)
    elif floor_raw == "mezzanine":
        where.append("l.floor_no >= ?")
        args.append(mezz_start)
    elif floor_raw.isdigit():
        where.append("l.floor_no = ?")
        args.append(int(floor_raw))

    bay_raw = (params.get("bay") or "").strip()
    if bay_raw.isdigit():
        where.append("l.bay_no = ?")
        args.append(int(bay_raw))

    category = (params.get("category") or "").strip()
    if category and category != "ALL":
        where.append(
            "EXISTS (SELECT 1 FROM inventory_items ci WHERE ci.location_id = l.id AND LOWER(ci.category) = LOWER(?))"
        )
        args.append(category)

    status = (params.get("status") or "all").strip().lower()
    if status == "occupied":
        where.append("EXISTS (SELECT 1 FROM inventory_items si WHERE si.location_id = l.id)")
    elif status == "empty":
        where.append("NOT EXISTS (SELECT 1 FROM inventory_items si WHERE si.location_id = l.id) AND l.is_blocked = 0")
    elif status == "blocked":
        where.append("l.is_blocked = 1")
    elif status == "low":
        where.append(
            "EXISTS (SELECT 1 FROM inventory_items si WHERE si.location_id = l.id AND si.min_stock > 0 AND si.quantity <= si.min_stock)"
        )

    q = (params.get("q") or "").strip()
    if q:
        q_like = f"%{q}%"
        q_norm = f"%{normalize_code(q)}%"
        where.append(
            """(
                l.location_code LIKE ?
                OR l.section_code LIKE ?
                OR l.norm_code LIKE ?
                OR l.notes LIKE ?
                OR EXISTS (
                    SELECT 1 FROM inventory_items qi
                    WHERE qi.location_id = l.id
                      AND (
                        qi.item_name LIKE ?
                        OR qi.sku LIKE ?
                        OR qi.category LIKE ?
                        OR qi.batch_no LIKE ?
                        OR qi.supplier LIKE ?
                        OR qi.notes LIKE ?
                      )
                )
            )"""
        )
        args.extend([q_like, q_like, q_norm, q_like, q_like, q_like, q_like, q_like, q_like, q_like])

    where_sql = f"WHERE {' AND '.join(where)}" if where else ""

    try:
        page = max(1, int(params.get("page") or 1))
    except ValueError:
        page = 1
    try:
        limit = max(1, min(500, int(params.get("limit") or 60)))
    except ValueError:
        limit = 60
    offset = (page - 1) * limit

    total = conn.execute(
        f"SELECT COUNT(*) FROM locations l {where_sql}", args
    ).fetchone()[0]

    rows = conn.execute(
        f"""
        SELECT l.*,
               CASE WHEN l.floor_no >= ? THEN 'Mezzanine' ELSE 'Ground' END AS zone,
               (SELECT COUNT(*) FROM inventory_items i WHERE i.location_id = l.id) AS item_count,
               (SELECT COALESCE(SUM(i.quantity), 0) FROM inventory_items i WHERE i.location_id = l.id) AS total_qty
        FROM locations l
        {where_sql}
        ORDER BY l.row_code ASC, l.serial_no ASC,
                 CASE l.position WHEN 'L' THEN 1 WHEN 'M' THEN 2 ELSE 3 END ASC
        LIMIT ? OFFSET ?
        """,
        [mezz_start, *args, limit, offset],
    ).fetchall()

    loc_ids = [r["id"] for r in rows]
    items_by_loc: dict[int, list[dict[str, Any]]] = {lid: [] for lid in loc_ids}
    if loc_ids:
        placeholders = ",".join("?" for _ in loc_ids)
        items = conn.execute(
            f"SELECT * FROM inventory_items WHERE location_id IN ({placeholders}) ORDER BY item_name ASC, id ASC",
            loc_ids,
        ).fetchall()
        for it in items:
            items_by_loc[it["location_id"]].append(dict(it))

    results = []
    for r in rows:
        d = dict(r)
        d["items"] = items_by_loc.get(r["id"], [])
        d["total_qty"] = round(d["total_qty"], 3)
        results.append(d)

    return {
        "total": total,
        "page": page,
        "limit": limit,
        "pages": max(1, (total + limit - 1) // limit),
        "locations": results,
    }


def query_serials_for_row(conn: sqlite3.Connection, row_code: str) -> list[dict[str, Any]]:
    row_code = row_code.upper()
    rows = conn.execute(
        """
        SELECT l.serial_no,
               l.section_code,
               l.bay_no,
               l.block_no,
               l.floor_no,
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
        ORDER BY l.serial_no ASC
        """,
        (row_code,),
    ).fetchall()
    return [dict(r) for r in rows]


def get_location_detail(conn: sqlite3.Connection, loc_ref: str) -> dict[str, Any]:
    settings = get_settings_dict(conn)
    mezz_start = settings["mezzanine_start_floor"]
    if loc_ref.isdigit():
        loc = conn.execute("SELECT * FROM locations WHERE id = ?", (int(loc_ref),)).fetchone()
    else:
        loc = conn.execute(
            "SELECT * FROM locations WHERE norm_code = ? OR UPPER(location_code) = UPPER(?)",
            (normalize_code(loc_ref), loc_ref),
        ).fetchone()
    if not loc:
        raise ValueError(f"Location not found: {loc_ref}")
    items = [
        dict(r)
        for r in conn.execute(
            "SELECT * FROM inventory_items WHERE location_id = ? ORDER BY item_name ASC, id ASC",
            (loc["id"],),
        ).fetchall()
    ]
    siblings = [
        dict(r)
        for r in conn.execute(
            """
            SELECT l.id, l.location_code, l.position, l.is_blocked,
                   COUNT(i.id) AS item_count,
                   COALESCE(SUM(i.quantity), 0) AS total_qty
            FROM locations l
            LEFT JOIN inventory_items i ON i.location_id = l.id
            WHERE l.row_code = ? AND l.serial_no = ?
            GROUP BY l.id
            ORDER BY CASE l.position WHEN 'L' THEN 1 WHEN 'M' THEN 2 ELSE 3 END ASC
            """,
            (loc["row_code"], loc["serial_no"]),
        ).fetchall()
    ]
    history = [
        dict(r)
        for r in conn.execute(
            "SELECT * FROM movements WHERE location_id = ? OR location_code = ? ORDER BY id DESC LIMIT 25",
            (loc["id"], loc["location_code"]),
        ).fetchall()
    ]
    d = dict(loc)
    d["zone"] = "Mezzanine" if loc["floor_no"] >= mezz_start else "Ground"
    d["items"] = items
    d["siblings"] = siblings
    d["history"] = history
    return d


def query_items_catalog(conn: sqlite3.Connection, params: dict[str, str]) -> dict[str, Any]:
    q = (params.get("q") or "").strip()
    category = (params.get("category") or "").strip()
    low_only = (params.get("low_only") or "").lower() in ("1", "true", "yes")

    where = []
    args: list[Any] = []
    if q:
        like = f"%{q}%"
        where.append("(i.item_name LIKE ? OR i.sku LIKE ? OR i.category LIKE ? OR l.location_code LIKE ?)")
        args.extend([like, like, like, like])
    if category and category != "ALL":
        where.append("LOWER(i.category) = LOWER(?)")
        args.append(category)
    if low_only:
        where.append("i.min_stock > 0 AND i.quantity <= i.min_stock")

    where_sql = f"WHERE {' AND '.join(where)}" if where else ""
    rows = conn.execute(
        f"""
        SELECT i.*,
               l.location_code, l.row_code, l.serial_no, l.section_code,
               l.bay_no, l.floor_no, l.position
        FROM inventory_items i
        JOIN locations l ON l.id = i.location_id
        {where_sql}
        ORDER BY LOWER(i.item_name) ASC, l.row_code ASC, l.serial_no ASC
        """,
        args,
    ).fetchall()

    grouped: dict[str, dict[str, Any]] = {}
    for r in rows:
        key = f"{r['item_name'].strip().lower()}||{r['sku'].strip().lower()}"
        if key not in grouped:
            grouped[key] = {
                "item_name": r["item_name"],
                "sku": r["sku"],
                "category": r["category"],
                "unit": r["unit"],
                "total_qty": 0.0,
                "locations_count": 0,
                "low_stock": False,
                "placements": [],
            }
        g = grouped[key]
        g["total_qty"] = round(g["total_qty"] + float(r["quantity"]), 3)
        g["locations_count"] += 1
        is_low = float(r["min_stock"] or 0) > 0 and float(r["quantity"]) <= float(r["min_stock"])
        if is_low:
            g["low_stock"] = True
        g["placements"].append(
            {
                "item_id": r["id"],
                "location_id": r["location_id"],
                "location_code": r["location_code"],
                "row_code": r["row_code"],
                "serial_no": r["serial_no"],
                "section_code": r["section_code"],
                "bay_no": r["bay_no"],
                "floor_no": r["floor_no"],
                "position": r["position"],
                "quantity": r["quantity"],
                "unit": r["unit"],
                "min_stock": r["min_stock"],
                "batch_no": r["batch_no"],
                "supplier": r["supplier"],
                "is_low": is_low,
            }
        )

    categories = [
        r["category"]
        for r in conn.execute(
            "SELECT DISTINCT TRIM(category) AS category FROM inventory_items WHERE TRIM(category) != '' ORDER BY 1 ASC"
        ).fetchall()
    ]
    return {"items": list(grouped.values()), "categories": categories}


def seed_sample_data(conn: sqlite3.Connection) -> dict[str, Any]:
    """Inserts realistic warehouse demo items spread across rows A-H."""
    existing = conn.execute("SELECT COUNT(*) FROM inventory_items").fetchone()[0]
    if existing > 0:
        return {"inserted": 0, "message": "Inventory already has items. Clear data first if you want fresh sample data."}

    samples = [
        ("A - A1 - L", "Hex Bolt M10×40 (SS)", "FST-M10-40", "Fasteners", 250, "pcs", 50, "B-2612", "Apex Steel"),
        ("A - A1 - M", "Hex Nut M10 (SS)", "FST-NUT-M10", "Fasteners", 400, "pcs", 100, "B-2612", "Apex Steel"),
        ("A - A1 - R", "Spring Washer M10", "FST-WSH-M10", "Fasteners", 35, "pcs", 100, "B-2609", "Apex Steel"),
        ("A - A2 - L", "Ball Bearing 6204-2RS", "BRG-6204", "Bearings", 48, "pcs", 20, "BR-882", "SKF India"),
        ("A - A2 - M", "Ball Bearing 6205-2RS", "BRG-6205", "Bearings", 18, "pcs", 25, "BR-882", "SKF India"),
        ("A - A6 - L", "Hydraulic Hose 1/2\" × 2m", "HYD-H12-2M", "Hydraulics", 14, "pcs", 5, "HY-104", "Parker Supply"),
        ("A - A7 - R", "O-Ring Kit (Metric)", "HYD-ORK-01", "Hydraulics", 9, "box", 4, "HY-108", "Parker Supply"),
        ("A - A20 - L", "MCB 32A Single Pole", "ELC-MCB-32", "Electrical", 64, "pcs", 20, "EL-440", "Schneider"),
        ("A - A20 - M", "MCB 16A Single Pole", "ELC-MCB-16", "Electrical", 82, "pcs", 25, "EL-440", "Schneider"),
        ("A - A20 - R", "DIN Rail 1m Slotted", "ELC-DIN-1M", "Electrical", 40, "pcs", 10, "EL-441", "Schneider"),
        ("A - A55 - M", "LED High-Bay Light 150W", "ELC-LED-150", "Electrical", 16, "pcs", 6, "EL-502", "Philips"),
        ("A - A110 - L", "Carton Tape Brown 48mm", "PKG-TP-48", "Packaging", 120, "roll", 40, "PK-221", "PackRight"),
        ("A - A138 - M", "Stretch Wrap Film 500mm", "PKG-SW-500", "Packaging", 28, "roll", 10, "PK-224", "PackRight"),
        ("B - B1 - L", "PVC Pipe 2\" (3m)", "PLB-PVC-2", "Plumbing", 55, "pcs", 15, "PL-109", "Supreme"),
        ("B - B12 - M", "Gate Valve 2\" Brass", "PLB-GV-2", "Plumbing", 12, "pcs", 6, "PL-115", "Zoloto"),
        ("B - B64 - R", "Safety Helmet Yellow", "SAF-HLM-YL", "Safety PPE", 45, "pcs", 15, "SF-301", "Karam"),
        ("B - B102 - L", "Safety Gloves Nitrile", "SAF-GLV-NT", "Safety PPE", 14, "pair", 30, "SF-305", "Karam"),
        ("C - C4 - M", "Welding Rod E6013 3.15mm", "WLD-6013-3", "Welding", 18, "box", 8, "WL-712", "Esab"),
        ("C - C29 - L", "Cutting Wheel 4\" Metal", "ABR-CW-4", "Abrasives", 220, "pcs", 60, "AB-091", "Norton"),
        ("C - C29 - R", "Grinding Disc 7\"", "ABR-GD-7", "Abrasives", 75, "pcs", 25, "AB-093", "Norton"),
        ("C - C91 - M", "V-Belt A42", "DRV-VBA-42", "Transmission", 26, "pcs", 10, "TR-418", "Fenner"),
        ("D - D3 - L", "Copper Cable 2.5 sqmm (Red)", "ELC-CBL-25R", "Electrical", 12, "coil", 5, "EL-612", "Polycab"),
        ("D - D3 - M", "Copper Cable 2.5 sqmm (Black)", "ELC-CBL-25B", "Electrical", 10, "coil", 5, "EL-612", "Polycab"),
        ("D - D48 - R", "Contactor 40A 3-Phase", "ELC-CNT-40", "Electrical", 7, "pcs", 5, "EL-630", "L&T"),
        ("D - D100 - M", "Cable Tie 300mm Black", "ELC-CT-300", "Electrical", 32, "pack", 10, "EL-640", "3M"),
        ("E - E7 - M", "Hydraulic Oil ISO 46 (20L)", "LUB-HYD-46", "Lubricants", 8, "drum", 4, "LB-202", "Castrol"),
        ("E - E16 - L", "Lithium Grease EP2 (18kg)", "LUB-GR-EP2", "Lubricants", 5, "bucket", 3, "LB-209", "Castrol"),
        ("E - E77 - R", "Industrial Paint Grey 4L", "PNT-GRY-4L", "Paints", 11, "tin", 4, "PN-118", "Asian Paints"),
        ("F - F2 - L", "Hex Bolt M10×40 (SS)", "FST-M10-40", "Fasteners", 180, "pcs", 50, "B-2615", "Apex Steel"),
        ("F - F22 - M", "Anchor Fastener M12×100", "FST-ANC-12", "Fasteners", 95, "pcs", 30, "B-2618", "Hilti"),
        ("F - F84 - L", "Angle Grinder 4\"", "TOL-AG-4", "Power Tools", 6, "pcs", 2, "TL-502", "Bosch"),
        ("F - F85 - M", "Drill Bit Set HSS (1-13mm)", "TOL-DB-HSS", "Power Tools", 8, "set", 4, "TL-505", "Bosch"),
        ("G - G5 - R", "Corrugated Box 18×12×12", "PKG-BX-18", "Packaging", 160, "pcs", 50, "PK-311", "PackRight"),
        ("G - G31 - L", "Bubble Wrap Roll 1m×100m", "PKG-BW-100", "Packaging", 9, "roll", 4, "PK-315", "PackRight"),
        ("G - G118 - M", "Pallet Stretch Hood", "PKG-SH-01", "Packaging", 24, "pcs", 10, "PK-320", "PackRight"),
        ("H - H1 - L", "Steel Angle 40×40×5mm", "RAW-SA-40", "Raw Material", 30, "len", 10, "RM-901", "Tata Steel"),
        ("H - H11 - M", "MS Flat Bar 50×6mm", "RAW-FB-50", "Raw Material", 22, "len", 8, "RM-905", "Tata Steel"),
        ("H - H52 - R", "Rubber Sheet 3mm Neoprene", "RAW-RS-03", "Raw Material", 15, "sheet", 5, "RM-912", "Supreme"),
        ("H - H98 - L", "Air Filter Cartridge AF-200", "FLT-AF-200", "Filters", 14, "pcs", 6, "FL-201", "Donaldson"),
        ("H - H140 - R", "Empty Return Crate (Blue)", "LOG-CRT-BL", "Logistics", 20, "pcs", 5, "LG-101", "Nilkamal"),
    ]

    ts = now_iso()
    inserted = 0
    for loc_code, name, sku, cat, qty, unit, min_s, batch, supplier in samples:
        loc = conn.execute(
            "SELECT id, location_code FROM locations WHERE norm_code = ?",
            (normalize_code(loc_code),),
        ).fetchone()
        if not loc:
            continue
        cur = conn.execute(
            """
            INSERT INTO inventory_items
                (location_id, item_name, sku, category, quantity, unit, min_stock,
                 batch_no, supplier, expiry_date, notes, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '', 'Sample inventory item', ?, ?)
            """,
            (loc["id"], name, sku, cat, qty, unit, min_s, batch, supplier, ts, ts),
        )
        log_movement(
            conn,
            location_id=loc["id"],
            location_code=loc["location_code"],
            item_id=cur.lastrowid,
            item_name=name,
            sku=sku,
            action="STOCK_IN",
            qty_change=qty,
            qty_before=0,
            qty_after=qty,
            reference="DEMO-SEED",
            operator="System",
            notes="Loaded sample data",
        )
        inserted += 1
    conn.commit()
    return {"inserted": inserted, "message": f"Loaded {inserted} sample items across rows A–H."}


class WarehouseHandler(BaseHTTPRequestHandler):
    server_version = "WarehouseRackManager/1.0"

    def log_message(self, format: str, *args: Any) -> None:  # noqa: A002
        # Keep console clean; only log errors
        if args and str(args[1]).startswith(("4", "5")):
            super().log_message(format, *args)

    def send_json(self, payload: Any, status: int = 200) -> None:
        raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(raw)

    def send_error_json(self, message: str, status: int = 400) -> None:
        self.send_json({"error": message}, status=status)

    def read_json_body(self) -> dict[str, Any]:
        length = int(self.headers.get("Content-Length") or 0)
        if length <= 0:
            return {}
        raw = self.rfile.read(length)
        return json.loads(raw.decode("utf-8"))

    def send_download(self, content: bytes, filename: str, content_type: str) -> None:
        self.send_response(200)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Disposition", f'attachment; filename="{filename}"')
        self.send_header("Content-Length", str(len(content)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(content)

    def serve_static(self, rel_path: str) -> None:
        if rel_path in ("", "/"):
            rel_path = "/index.html"
        safe_path = (STATIC_DIR / rel_path.lstrip("/")).resolve()
        if not str(safe_path).startswith(str(STATIC_DIR.resolve())) or not safe_path.is_file():
            self.send_error(HTTPStatus.NOT_FOUND, "File not found")
            return
        ctype, _ = mimetypes.guess_type(str(safe_path))
        if not ctype:
            ctype = "application/octet-stream"
        if ctype.startswith(("text/", "application/javascript")):
            ctype = f"{ctype}; charset=utf-8"
        data = safe_path.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self) -> None:  # noqa: N802
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        params = {k: v[0] for k, v in urllib.parse.parse_qs(parsed.query).items()}

        if not path.startswith("/api/"):
            self.serve_static(path)
            return

        try:
            with _db_lock:
                conn = get_conn()
                try:
                    if path == "/api/overview":
                        self.send_json(build_overview(conn))
                        return
                    if path == "/api/settings":
                        self.send_json(get_settings_dict(conn))
                        return
                    if path == "/api/rows":
                        self.send_json({"rows": get_rows_list(conn)})
                        return
                    if path == "/api/floorplan":
                        self.send_json(query_floorplan_heatmap(conn))
                        return
                    if path.startswith("/api/rows/") and path.endswith("/rack"):
                        row_code = path.split("/")[3]
                        self.send_json(query_row_rack(conn, row_code))
                        return
                    if path.startswith("/api/rows/") and path.endswith("/serials"):
                        row_code = path.split("/")[3]
                        self.send_json({"serials": query_serials_for_row(conn, row_code)})
                        return
                    if path == "/api/locations":
                        self.send_json(query_locations_search(conn, params))
                        return
                    if path.startswith("/api/locations/"):
                        loc_ref = urllib.parse.unquote(path[len("/api/locations/"):])
                        self.send_json(get_location_detail(conn, loc_ref))
                        return
                    if path == "/api/items":
                        self.send_json(query_items_catalog(conn, params))
                        return
                    if path == "/api/movements":
                        action = (params.get("action") or "").strip().upper()
                        q = (params.get("q") or "").strip()
                        limit = max(1, min(500, int(params.get("limit") or 100)))
                        where, args = [], []
                        if action and action != "ALL":
                            where.append("action = ?")
                            args.append(action)
                        if q:
                            like = f"%{q}%"
                            where.append("(location_code LIKE ? OR item_name LIKE ? OR sku LIKE ? OR operator LIKE ? OR reference LIKE ?)")
                            args.extend([like, like, like, like, like])
                        where_sql = f"WHERE {' AND '.join(where)}" if where else ""
                        rows = conn.execute(
                            f"SELECT * FROM movements {where_sql} ORDER BY id DESC LIMIT ?",
                            [*args, limit],
                        ).fetchall()
                        self.send_json({"movements": [dict(r) for r in rows]})
                        return
                    if path == "/api/export/inventory.csv":
                        self._export_inventory_csv(conn)
                        return
                    if path == "/api/export/empty-bins.csv":
                        self._export_empty_csv(conn)
                        return
                    if path == "/api/export/movements.csv":
                        self._export_movements_csv(conn)
                        return
                    if path == "/api/export/template.csv":
                        buf = io.StringIO()
                        w = csv.writer(buf)
                        w.writerow(["location_code", "item_name", "sku", "category", "quantity", "unit", "min_stock", "batch_no", "supplier", "notes"])
                        w.writerow(["A - A20 - L", "MCB 32A Single Pole", "ELC-MCB-32", "Electrical", "50", "pcs", "10", "B-001", "Schneider", "Optional note"])
                        self.send_download(
                            ("\ufeff" + buf.getvalue()).encode("utf-8"),
                            "warehouse_import_template.csv",
                            "text/csv; charset=utf-8",
                        )
                        return
                    if path == "/api/export/database.db":
                        # Force checkpoint so single .db file has all latest commits
                        conn.execute("PRAGMA wal_checkpoint(FULL)")
                        data = DB_PATH.read_bytes()
                        stamp = datetime.now().strftime("%Y%m%d_%H%M%S")
                        self.send_download(
                            data,
                            f"warehouse_backup_{stamp}.db",
                            "application/octet-stream",
                        )
                        return
                    self.send_error_json("Endpoint not found", 404)
                finally:
                    conn.close()
        except ValueError as exc:
            self.send_error_json(str(exc), 400)
        except Exception as exc:  # noqa: BLE001
            self.send_error_json(f"Server error: {exc}", 500)

    def _export_inventory_csv(self, conn: sqlite3.Connection) -> None:
        settings = get_settings_dict(conn)
        mezz_start = settings["mezzanine_start_floor"]
        rows = conn.execute(
            """
            SELECT l.location_code, l.row_code, l.section_code, l.bay_no, l.floor_no,
                   CASE WHEN l.floor_no >= ? THEN 'Mezzanine' ELSE 'Ground' END AS zone,
                   l.position, i.item_name, i.sku, i.category, i.quantity, i.unit,
                   i.min_stock, i.batch_no, i.supplier, i.expiry_date, i.notes, i.updated_at
            FROM inventory_items i
            JOIN locations l ON l.id = i.location_id
            ORDER BY l.row_code, l.serial_no,
                     CASE l.position WHEN 'L' THEN 1 WHEN 'M' THEN 2 ELSE 3 END, i.item_name
            """,
            (mezz_start,),
        ).fetchall()
        buf = io.StringIO()
        w = csv.writer(buf)
        w.writerow([
            "Location Code", "Row", "Section", "Bay", "Floor", "Zone", "Position",
            "Item Name", "SKU", "Category", "Quantity", "Unit", "Min Stock",
            "Batch No", "Supplier", "Expiry Date", "Notes", "Updated At",
        ])
        for r in rows:
            w.writerow(list(r))
        stamp = datetime.now().strftime("%Y%m%d")
        self.send_download(
            ("\ufeff" + buf.getvalue()).encode("utf-8"),
            f"warehouse_inventory_{stamp}.csv",
            "text/csv; charset=utf-8",
        )

    def _export_empty_csv(self, conn: sqlite3.Connection) -> None:
        settings = get_settings_dict(conn)
        mezz_start = settings["mezzanine_start_floor"]
        rows = conn.execute(
            """
            SELECT l.location_code, l.row_code, l.section_code, l.bay_no, l.floor_no,
                   CASE WHEN l.floor_no >= ? THEN 'Mezzanine' ELSE 'Ground' END AS zone,
                   l.position, l.notes
            FROM locations l
            WHERE l.is_blocked = 0
              AND NOT EXISTS (SELECT 1 FROM inventory_items i WHERE i.location_id = l.id)
            ORDER BY l.row_code, l.serial_no,
                     CASE l.position WHEN 'L' THEN 1 WHEN 'M' THEN 2 ELSE 3 END
            """,
            (mezz_start,),
        ).fetchall()
        buf = io.StringIO()
        w = csv.writer(buf)
        w.writerow(["Location Code", "Row", "Section", "Bay", "Floor", "Zone", "Position", "Notes"])
        for r in rows:
            w.writerow(list(r))
        stamp = datetime.now().strftime("%Y%m%d")
        self.send_download(
            ("\ufeff" + buf.getvalue()).encode("utf-8"),
            f"warehouse_empty_bins_{stamp}.csv",
            "text/csv; charset=utf-8",
        )

    def _export_movements_csv(self, conn: sqlite3.Connection) -> None:
        rows = conn.execute(
            """
            SELECT created_at, action, location_code, item_name, sku,
                   qty_before, qty_change, qty_after, reference, operator, notes
            FROM movements
            ORDER BY id DESC
            """
        ).fetchall()
        buf = io.StringIO()
        w = csv.writer(buf)
        w.writerow([
            "Timestamp", "Action", "Location Code", "Item Name", "SKU",
            "Qty Before", "Qty Change", "Qty After", "Reference", "Operator", "Notes",
        ])
        for r in rows:
            w.writerow(list(r))
        stamp = datetime.now().strftime("%Y%m%d")
        self.send_download(
            ("\ufeff" + buf.getvalue()).encode("utf-8"),
            f"warehouse_movements_{stamp}.csv",
            "text/csv; charset=utf-8",
        )

    def do_POST(self) -> None:  # noqa: N802
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path

        try:
            body = self.read_json_body()
            with _db_lock:
                conn = get_conn()
                try:
                    if path == "/api/items":
                        self._create_item(conn, body)
                        return
                    if path == "/api/items/move":
                        self._move_item(conn, body)
                        return
                    if path == "/api/import/csv":
                        self._import_csv(conn, body)
                        return
                    if path == "/api/seed-sample":
                        result = seed_sample_data(conn)
                        self.send_json(result)
                        return
                    if path == "/api/clear-inventory":
                        if body.get("confirm") != "CLEAR":
                            self.send_error_json("Confirmation required (send confirm: 'CLEAR')", 400)
                            return
                        conn.execute("DELETE FROM inventory_items")
                        conn.execute("DELETE FROM movements")
                        conn.execute("UPDATE locations SET is_blocked = 0, notes = ''")
                        conn.commit()
                        self.send_json({"ok": True, "message": "All inventory items and logs cleared. Rack layout preserved."})
                        return
                    if re.match(r"^/api/items/\d+/adjust$", path):
                        item_id = int(path.split("/")[3])
                        self._adjust_item(conn, item_id, body)
                        return
                    self.send_error_json("Endpoint not found", 404)
                finally:
                    conn.close()
        except ValueError as exc:
            self.send_error_json(str(exc), 400)
        except Exception as exc:  # noqa: BLE001
            self.send_error_json(f"Server error: {exc}", 500)

    def do_PUT(self) -> None:  # noqa: N802
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        try:
            body = self.read_json_body()
            with _db_lock:
                conn = get_conn()
                try:
                    if re.match(r"^/api/items/\d+$", path):
                        item_id = int(path.split("/")[3])
                        self._update_item(conn, item_id, body)
                        return
                    if path.startswith("/api/locations/"):
                        loc_ref = urllib.parse.unquote(path[len("/api/locations/"):])
                        self._update_location(conn, loc_ref, body)
                        return
                    if path == "/api/settings":
                        for k in ("warehouse_name", "mezzanine_start_floor", "default_unit", "numbering_direction"):
                            if k in body and body[k] is not None:
                                val = str(body[k]).strip()
                                if k == "mezzanine_start_floor":
                                    n = int(val)
                                    if n < 1 or n > 10:
                                        raise ValueError("Mezzanine start floor must be between 1 and 10")
                                    val = str(n)
                                if k == "numbering_direction" and val not in ("rtl", "ltr"):
                                    raise ValueError("numbering_direction must be 'rtl' or 'ltr'")
                                conn.execute(
                                    "INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)",
                                    (k, val),
                                )
                        conn.commit()
                        self.send_json(get_settings_dict(conn))
                        return
                    self.send_error_json("Endpoint not found", 404)
                finally:
                    conn.close()
        except ValueError as exc:
            self.send_error_json(str(exc), 400)
        except Exception as exc:  # noqa: BLE001
            self.send_error_json(f"Server error: {exc}", 500)

    def do_DELETE(self) -> None:  # noqa: N802
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        params = {k: v[0] for k, v in urllib.parse.parse_qs(parsed.query).items()}
        try:
            with _db_lock:
                conn = get_conn()
                try:
                    if re.match(r"^/api/items/\d+$", path):
                        item_id = int(path.split("/")[3])
                        item = conn.execute(
                            """
                            SELECT i.*, l.location_code
                            FROM inventory_items i
                            JOIN locations l ON l.id = i.location_id
                            WHERE i.id = ?
                            """,
                            (item_id,),
                        ).fetchone()
                        if not item:
                            self.send_error_json("Item not found", 404)
                            return
                        conn.execute("DELETE FROM inventory_items WHERE id = ?", (item_id,))
                        log_movement(
                            conn,
                            location_id=item["location_id"],
                            location_code=item["location_code"],
                            item_id=item_id,
                            item_name=item["item_name"],
                            sku=item["sku"],
                            action="DELETE",
                            qty_change=-float(item["quantity"]),
                            qty_before=float(item["quantity"]),
                            qty_after=0,
                            operator=params.get("operator", ""),
                            notes=params.get("notes", "Removed from location"),
                        )
                        conn.commit()
                        self.send_json({"ok": True})
                        return
                    self.send_error_json("Endpoint not found", 404)
                finally:
                    conn.close()
        except Exception as exc:  # noqa: BLE001
            self.send_error_json(f"Server error: {exc}", 500)

    def _resolve_location(self, conn: sqlite3.Connection, body: dict[str, Any]) -> sqlite3.Row:
        if body.get("location_id"):
            loc = conn.execute("SELECT * FROM locations WHERE id = ?", (int(body["location_id"]),)).fetchone()
        else:
            ref = str(body.get("location_code") or "").strip()
            if not ref:
                raise ValueError("location_id or location_code is required")
            loc = conn.execute(
                "SELECT * FROM locations WHERE norm_code = ? OR UPPER(location_code) = UPPER(?)",
                (normalize_code(ref), ref),
            ).fetchone()
        if not loc:
            raise ValueError("Target rack location not found")
        return loc

    def _create_item(self, conn: sqlite3.Connection, body: dict[str, Any]) -> None:
        loc = self._resolve_location(conn, body)
        item_name = str(body.get("item_name") or "").strip()
        if not item_name:
            raise ValueError("Item name is required")
        qty = float(body.get("quantity") if body.get("quantity") not in (None, "") else 0)
        if qty < 0:
            raise ValueError("Quantity cannot be negative")
        sku = str(body.get("sku") or "").strip()
        category = str(body.get("category") or "").strip()
        unit = str(body.get("unit") or "pcs").strip() or "pcs"
        min_stock = float(body.get("min_stock") if body.get("min_stock") not in (None, "") else 0)
        batch_no = str(body.get("batch_no") or "").strip()
        supplier = str(body.get("supplier") or "").strip()
        expiry_date = str(body.get("expiry_date") or "").strip()
        notes = str(body.get("notes") or "").strip()
        operator = str(body.get("operator") or "").strip()
        reference = str(body.get("reference") or "").strip()

        ts = now_iso()
        cur = conn.execute(
            """
            INSERT INTO inventory_items
                (location_id, item_name, sku, category, quantity, unit, min_stock,
                 batch_no, supplier, expiry_date, notes, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (loc["id"], item_name, sku, category, qty, unit, min_stock, batch_no, supplier, expiry_date, notes, ts, ts),
        )
        item_id = cur.lastrowid
        log_movement(
            conn,
            location_id=loc["id"],
            location_code=loc["location_code"],
            item_id=item_id,
            item_name=item_name,
            sku=sku,
            action="STOCK_IN",
            qty_change=qty,
            qty_before=0,
            qty_after=qty,
            reference=reference,
            operator=operator,
            notes=notes or "Added to rack slot",
        )
        conn.commit()
        created = dict(conn.execute("SELECT * FROM inventory_items WHERE id = ?", (item_id,)).fetchone())
        created["location_code"] = loc["location_code"]
        self.send_json(created, 201)

    def _update_item(self, conn: sqlite3.Connection, item_id: int, body: dict[str, Any]) -> None:
        item = conn.execute(
            "SELECT i.*, l.location_code FROM inventory_items i JOIN locations l ON l.id = i.location_id WHERE i.id = ?",
            (item_id,),
        ).fetchone()
        if not item:
            self.send_error_json("Item not found", 404)
            return

        item_name = str(body.get("item_name", item["item_name"])).strip()
        if not item_name:
            raise ValueError("Item name cannot be empty")
        qty = float(body.get("quantity", item["quantity"]))
        if qty < 0:
            raise ValueError("Quantity cannot be negative")
        sku = str(body.get("sku", item["sku"])).strip()
        category = str(body.get("category", item["category"])).strip()
        unit = str(body.get("unit", item["unit"])).strip() or "pcs"
        min_stock = float(body.get("min_stock", item["min_stock"]))
        batch_no = str(body.get("batch_no", item["batch_no"])).strip()
        supplier = str(body.get("supplier", item["supplier"])).strip()
        expiry_date = str(body.get("expiry_date", item["expiry_date"])).strip()
        notes = str(body.get("notes", item["notes"])).strip()

        ts = now_iso()
        conn.execute(
            """
            UPDATE inventory_items
            SET item_name = ?, sku = ?, category = ?, quantity = ?, unit = ?,
                min_stock = ?, batch_no = ?, supplier = ?, expiry_date = ?, notes = ?, updated_at = ?
            WHERE id = ?
            """,
            (item_name, sku, category, qty, unit, min_stock, batch_no, supplier, expiry_date, notes, ts, item_id),
        )
        old_qty = float(item["quantity"])
        delta = qty - old_qty
        log_movement(
            conn,
            location_id=item["location_id"],
            location_code=item["location_code"],
            item_id=item_id,
            item_name=item_name,
            sku=sku,
            action="ADJUST" if abs(delta) > 1e-9 else "UPDATE",
            qty_change=delta,
            qty_before=old_qty,
            qty_after=qty,
            operator=str(body.get("operator") or "").strip(),
            notes=str(body.get("log_notes") or "Item details updated").strip(),
        )
        conn.commit()
        updated = dict(conn.execute("SELECT * FROM inventory_items WHERE id = ?", (item_id,)).fetchone())
        updated["location_code"] = item["location_code"]
        self.send_json(updated)

    def _adjust_item(self, conn: sqlite3.Connection, item_id: int, body: dict[str, Any]) -> None:
        item = conn.execute(
            "SELECT i.*, l.location_code FROM inventory_items i JOIN locations l ON l.id = i.location_id WHERE i.id = ?",
            (item_id,),
        ).fetchone()
        if not item:
            self.send_error_json("Item not found", 404)
            return

        action = str(body.get("action") or "ADJUST").upper()
        amount = float(body.get("amount") or 0)
        old_qty = float(item["quantity"])

        if action == "STOCK_IN":
            if amount <= 0:
                raise ValueError("Stock-in quantity must be greater than 0")
            new_qty = old_qty + amount
            delta = amount
        elif action == "STOCK_OUT":
            if amount <= 0:
                raise ValueError("Stock-out quantity must be greater than 0")
            if amount > old_qty:
                raise ValueError(f"Cannot remove {amount}; only {old_qty} available")
            new_qty = old_qty - amount
            delta = -amount
        else:
            if amount < 0:
                raise ValueError("New quantity cannot be negative")
            new_qty = amount
            delta = new_qty - old_qty
            action = "ADJUST"

        remove_if_zero = bool(body.get("remove_if_zero", False))
        if new_qty == 0 and remove_if_zero:
            conn.execute("DELETE FROM inventory_items WHERE id = ?", (item_id,))
        else:
            conn.execute(
                "UPDATE inventory_items SET quantity = ?, updated_at = ? WHERE id = ?",
                (new_qty, now_iso(), item_id),
            )

        log_movement(
            conn,
            location_id=item["location_id"],
            location_code=item["location_code"],
            item_id=item_id,
            item_name=item["item_name"],
            sku=item["sku"],
            action=action,
            qty_change=delta,
            qty_before=old_qty,
            qty_after=new_qty,
            reference=str(body.get("reference") or "").strip(),
            operator=str(body.get("operator") or "").strip(),
            notes=str(body.get("notes") or "").strip(),
        )
        conn.commit()
        self.send_json({"ok": True, "item_id": item_id, "quantity": new_qty, "removed": new_qty == 0 and remove_if_zero})

    def _move_item(self, conn: sqlite3.Connection, body: dict[str, Any]) -> None:
        item_id = int(body.get("item_id") or 0)
        item = conn.execute(
            "SELECT i.*, l.location_code FROM inventory_items i JOIN locations l ON l.id = i.location_id WHERE i.id = ?",
            (item_id,),
        ).fetchone()
        if not item:
            self.send_error_json("Item not found", 404)
            return

        target_loc = self._resolve_location(conn, {
            "location_id": body.get("target_location_id"),
            "location_code": body.get("target_location_code"),
        })
        if target_loc["id"] == item["location_id"]:
            raise ValueError("Source and destination locations are the same")

        old_qty = float(item["quantity"])
        move_qty = float(body.get("quantity") if body.get("quantity") not in (None, "") else old_qty)
        if move_qty <= 0 or move_qty > old_qty:
            raise ValueError(f"Move quantity must be between 0 and {old_qty}")

        operator = str(body.get("operator") or "").strip()
        notes = str(body.get("notes") or "").strip()
        ts = now_iso()

        if abs(move_qty - old_qty) < 1e-9:
            conn.execute(
                "UPDATE inventory_items SET location_id = ?, updated_at = ? WHERE id = ?",
                (target_loc["id"], ts, item_id),
            )
            dest_item_id = item_id
        else:
            conn.execute(
                "UPDATE inventory_items SET quantity = ?, updated_at = ? WHERE id = ?",
                (old_qty - move_qty, ts, item_id),
            )
            cur = conn.execute(
                """
                INSERT INTO inventory_items
                    (location_id, item_name, sku, category, quantity, unit, min_stock,
                     batch_no, supplier, expiry_date, notes, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    target_loc["id"], item["item_name"], item["sku"], item["category"],
                    move_qty, item["unit"], item["min_stock"], item["batch_no"],
                    item["supplier"], item["expiry_date"], item["notes"], ts, ts,
                ),
            )
            dest_item_id = cur.lastrowid

        log_movement(
            conn,
            location_id=item["location_id"],
            location_code=item["location_code"],
            item_id=item_id,
            item_name=item["item_name"],
            sku=item["sku"],
            action="MOVE_OUT",
            qty_change=-move_qty,
            qty_before=old_qty,
            qty_after=old_qty - move_qty,
            reference=f"To {target_loc['location_code']}",
            operator=operator,
            notes=notes,
        )
        log_movement(
            conn,
            location_id=target_loc["id"],
            location_code=target_loc["location_code"],
            item_id=dest_item_id,
            item_name=item["item_name"],
            sku=item["sku"],
            action="MOVE_IN",
            qty_change=move_qty,
            qty_before=0,
            qty_after=move_qty,
            reference=f"From {item['location_code']}",
            operator=operator,
            notes=notes,
        )
        conn.commit()
        self.send_json({
            "ok": True,
            "from": item["location_code"],
            "to": target_loc["location_code"],
            "moved_qty": move_qty,
        })

    def _update_location(self, conn: sqlite3.Connection, loc_ref: str, body: dict[str, Any]) -> None:
        loc = conn.execute(
            "SELECT * FROM locations WHERE id = ? OR norm_code = ? OR UPPER(location_code) = UPPER(?)",
            (int(loc_ref) if loc_ref.isdigit() else -1, normalize_code(loc_ref), loc_ref),
        ).fetchone()
        if not loc:
            self.send_error_json("Location not found", 404)
            return
        notes = str(body.get("notes", loc["notes"])).strip()
        is_blocked = 1 if body.get("is_blocked", loc["is_blocked"]) else 0
        conn.execute(
            "UPDATE locations SET notes = ?, is_blocked = ? WHERE id = ?",
            (notes, is_blocked, loc["id"]),
        )
        conn.commit()
        self.send_json(get_location_detail(conn, str(loc["id"])))

    def _import_csv(self, conn: sqlite3.Connection, body: dict[str, Any]) -> None:
        csv_text = str(body.get("csv_text") or "").lstrip("\ufeff")
        if not csv_text.strip():
            raise ValueError("CSV content is empty")
        operator = str(body.get("operator") or "CSV Import").strip()
        reader = csv.DictReader(io.StringIO(csv_text))
        if not reader.fieldnames:
            raise ValueError("CSV header row missing")

        # Flexible header normalization
        def get_field(row: dict[str, str], *keys: str) -> str:
            low_map = {re.sub(r"[^a-z0-9]", "", k.lower()): (v or "").strip() for k, v in row.items() if k}
            for k in keys:
                nk = re.sub(r"[^a-z0-9]", "", k.lower())
                if nk in low_map:
                    return low_map[nk]
            return ""

        imported = 0
        errors: list[str] = []
        ts = now_iso()

        for line_no, raw_row in enumerate(reader, start=2):
            loc_str = get_field(raw_row, "location_code", "location", "bin", "slot")
            if not loc_str:
                # Allow separate row / serial / position columns
                r = get_field(raw_row, "row", "row_code")
                s = get_field(raw_row, "serial", "serial_no", "section", "section_code")
                p = get_field(raw_row, "position", "pos", "lmr")
                if r and s and p:
                    s_digits = re.sub(r"[^0-9]", "", s)
                    loc_str = f"{r.upper()} - {r.upper()}{s_digits} - {p.upper()}"
            item_name = get_field(raw_row, "item_name", "item", "name", "material", "product")
            if not loc_str or not item_name:
                errors.append(f"Row {line_no}: missing location_code or item_name")
                continue

            loc = conn.execute(
                "SELECT id, location_code FROM locations WHERE norm_code = ?",
                (normalize_code(loc_str),),
            ).fetchone()
            if not loc:
                errors.append(f"Row {line_no}: unknown location '{loc_str}'")
                continue

            try:
                qty = float(get_field(raw_row, "quantity", "qty") or 0)
                min_stock = float(get_field(raw_row, "min_stock", "min", "reorder") or 0)
            except ValueError:
                errors.append(f"Row {line_no}: invalid number in quantity/min_stock")
                continue

            sku = get_field(raw_row, "sku", "code", "part_no")
            category = get_field(raw_row, "category", "group", "type")
            unit = get_field(raw_row, "unit", "uom") or "pcs"
            batch_no = get_field(raw_row, "batch_no", "batch", "lot")
            supplier = get_field(raw_row, "supplier", "vendor")
            expiry_date = get_field(raw_row, "expiry_date", "expiry")
            notes = get_field(raw_row, "notes", "remarks", "remark")

            cur = conn.execute(
                """
                INSERT INTO inventory_items
                    (location_id, item_name, sku, category, quantity, unit, min_stock,
                     batch_no, supplier, expiry_date, notes, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (loc["id"], item_name, sku, category, qty, unit, min_stock, batch_no, supplier, expiry_date, notes, ts, ts),
            )
            log_movement(
                conn,
                location_id=loc["id"],
                location_code=loc["location_code"],
                item_id=cur.lastrowid,
                item_name=item_name,
                sku=sku,
                action="IMPORT",
                qty_change=qty,
                qty_before=0,
                qty_after=qty,
                reference="CSV-IMPORT",
                operator=operator,
                notes=notes,
            )
            imported += 1

        conn.commit()
        self.send_json({"imported": imported, "errors": errors[:50], "error_count": len(errors)})


def main() -> None:
    port = int(os.environ.get("PORT", "8080"))
    host = os.environ.get("HOST", "127.0.0.1")
    init_db()

    server = ThreadingHTTPServer((host, port), WarehouseHandler)
    print(f"Warehouse Rack Manager running at http://{host}:{port}")
    print(f"Database file: {DB_PATH}")
    print("Press Ctrl+C to stop.")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down...")
        server.server_close()


if __name__ == "__main__":
    main()
