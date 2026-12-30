/**
 * Front Rack Elevation View — matches the warehouse rack photo:
 * - Dark steel uprights + bright orange horizontal beams + wire-mesh deck
 * - Bottom-to-top numbering: A1 (bottom) .. A9 (top)
 * - Right-to-left progression: Bay 1 on right (A1-A9), Bay 2 to its left (A10-A18), etc.
 * - Cross-aisle breaks (6.5') matching PDF blocks (e.g., 5 | aisle | 5 | aisle | 6/5/3)
 * - Mezzanine floor deck divider between Ground & Mezzanine
 * - L | M | R clickable slots inside every section
 */
window.RackView = {
  render(container, data, opts = {}) {
    const {
      row,
      floors_per_bay,
      mezzanine_start_floor,
      numbering_direction = "rtl",
      locations,
    } = data;

    const {
      blockFilter = "all",
      highlightBay = null,
      highlightSerial = null,
      searchTerm = "",
      onSlotClick = () => {},
    } = opts;

    const q = (searchTerm || "").trim().toLowerCase();
    const qNorm = q.replace(/[^a-z0-9]/g, "");

    // Index locations: bay_no -> floor_no -> position -> loc
    const byBay = new Map();
    for (const loc of locations) {
      if (!byBay.has(loc.bay_no)) byBay.set(loc.bay_no, new Map());
      const floorMap = byBay.get(loc.bay_no);
      if (!floorMap.has(loc.floor_no)) floorMap.set(loc.floor_no, {});
      floorMap.get(loc.floor_no)[loc.position] = loc;
    }

    // Build bay order (RTL matches user's photo: Bay 1 on rightmost, Bay 2 to its left...)
    let bayNos = [];
    for (let b = 1; b <= row.bays; b++) bayNos.push(b);

    // Filter by block if selected
    const blocks = row.blocks || [row.bays];
    const bayToBlock = {};
    let run = 0;
    blocks.forEach((cnt, idx) => {
      for (let i = 1; i <= cnt; i++) {
        bayToBlock[run + i] = idx + 1;
      }
      run += cnt;
    });

    if (blockFilter !== "all") {
      const bf = parseInt(blockFilter, 10);
      bayNos = bayNos.filter((b) => bayToBlock[b] === bf);
    }

    // Visual display order
    const displayBays = numbering_direction === "rtl" ? [...bayNos].reverse() : bayNos;

    const floorsTopDown = [];
    for (let f = floors_per_bay; f >= 1; f--) floorsTopDown.push(f);

    const hasMezz = mezzanine_start_floor > 1 && mezzanine_start_floor <= floors_per_bay;

    // Direction banner
    const banner = document.createElement("div");
    banner.className = "direction-banner";
    const sFirst = `${row.row_code}1`;
    const sLast = `${row.row_code}${row.sections}`;
    if (numbering_direction === "rtl") {
      banner.innerHTML = `
        <span>◀ Higher bays (<strong>${row.row_code}10–${row.row_code}18</strong> ... <strong>${sLast}</strong>)</span>
        <span>Row <strong>${row.row_code}</strong> · ${row.bays} Bays · ${row.sections} Sections · ${row.bins} L/M/R Bins</span>
        <span>Bay 1 starts here (<strong>${sFirst}–${row.row_code}${floors_per_bay}</strong>) ▶</span>
      `;
    } else {
      banner.innerHTML = `
        <span>◀ Bay 1 starts here (<strong>${sFirst}–${row.row_code}${floors_per_bay}</strong>)</span>
        <span>Row <strong>${row.row_code}</strong> · ${row.bays} Bays · ${row.sections} Sections · ${row.bins} L/M/R Bins</span>
        <span>Higher bays (<strong>${sLast}</strong>) ▶</span>
      `;
    }

    const scroll = document.createElement("div");
    scroll.className = "rack-scroll-container";

    const elevation = document.createElement("div");
    elevation.className = "rack-elevation";

    // Floor axis on left
    const axis = document.createElement("div");
    axis.className = "rack-floor-axis";
    for (const f of floorsTopDown) {
      const isMezz = hasMezz && f >= mezzanine_start_floor;
      const lbl = document.createElement("div");
      lbl.className = `floor-axis-label${isMezz ? " mezz" : ""}`;
      lbl.innerHTML = `<span>F${f}</span><span style="font-size:9px;opacity:.7">${isMezz ? "MEZZ" : "GND"}</span>`;
      axis.appendChild(lbl);

      if (hasMezz && f === mezzanine_start_floor) {
        const div = document.createElement("div");
        div.className = "floor-axis-divider";
        div.textContent = "DECK";
        axis.appendChild(div);
      }
    }
    elevation.appendChild(axis);

    // Render bays with 6.5' cross-aisle breaks between blocks
    let prevBlock = null;
    for (const bayNo of displayBays) {
      const blk = bayToBlock[bayNo];
      if (prevBlock !== null && blk !== prevBlock && blockFilter === "all") {
        const gap = document.createElement("div");
        gap.className = "rack-aisle-gap";
        gap.textContent = "AISLE 6.5'";
        gap.title = "6.5 ft Cross-Aisle from Warehouse Floorplan";
        elevation.appendChild(gap);
      }
      prevBlock = blk;

      const serialMin = (bayNo - 1) * floors_per_bay + 1;
      const serialMax = bayNo * floors_per_bay;

      const bayEl = document.createElement("div");
      bayEl.className = "rack-bay";
      bayEl.dataset.bay = bayNo;
      if (highlightBay && Number(highlightBay) === bayNo) {
        bayEl.classList.add("highlighted-bay");
      }

      const header = document.createElement("div");
      header.className = "bay-header";
      header.innerHTML = `Bay ${bayNo} · <span>${row.row_code}${serialMin}–${serialMax}</span>`;
      bayEl.appendChild(header);

      const floorMap = byBay.get(bayNo) || new Map();

      for (const f of floorsTopDown) {
        const posMap = floorMap.get(f) || {};
        const serialNo = (bayNo - 1) * floors_per_bay + f;
        const secCode = `${row.row_code}${serialNo}`;

        const secEl = document.createElement("div");
        secEl.className = "rack-section-level";

        const deck = document.createElement("div");
        deck.className = "section-wire-deck";

        const tag = document.createElement("div");
        tag.className = "section-tag";
        tag.textContent = secCode;
        deck.appendChild(tag);

        const beam = document.createElement("div");
        beam.className = "orange-beam";

        for (const pos of ["L", "M", "R"]) {
          const loc = posMap[pos];
          const slot = document.createElement("button");
          slot.type = "button";
          slot.className = "lmr-slot";

          if (loc) {
            const count = Number(loc.item_count || 0);
            const qty = Number(loc.total_qty || 0);
            const low = Number(loc.low_stock_count || 0);

            if (loc.is_blocked) {
              slot.classList.add("blocked");
            } else if (low > 0) {
              slot.classList.add("low");
            } else if (count > 1) {
              slot.classList.add("multi");
            } else if (count === 1) {
              slot.classList.add("occupied");
            }

            // Highlight search match or selected serial
            let isMatch = false;
            if (highlightSerial && Number(highlightSerial) === serialNo) {
              isMatch = true;
            }
            if (q) {
              const hay = `${loc.location_code} ${loc.section_code} ${loc.item_preview || ""} ${loc.sku_preview || ""}`.toLowerCase();
              if (hay.includes(q) || (qNorm && loc.norm_code.includes(qNorm))) {
                isMatch = true;
              }
            }
            if (isMatch) slot.classList.add("matched");

            const qtyLabel = count > 0 ? `<span class="slot-qty">${fmtNum(qty)}</span>` : "";
            slot.innerHTML = `<span>${pos}</span>${qtyLabel}`;

            const tipLines = [
              loc.location_code,
              `Bay ${loc.bay_no} · Floor ${loc.floor_no} (${loc.floor_no >= mezzanine_start_floor ? "Mezzanine" : "Ground"})`,
            ];
            if (loc.is_blocked) tipLines.push("STATUS: BLOCKED");
            else if (count > 0) {
              tipLines.push(`${count} item(s), Total Qty: ${fmtNum(qty)}`);
              if (loc.item_preview) tipLines.push(loc.item_preview);
            } else {
              tipLines.push("Empty slot — click to add stock");
            }
            slot.title = tipLines.join("\n");

            slot.addEventListener("click", () => onSlotClick(loc.location_code));
          } else {
            slot.textContent = pos;
          }

          deck.appendChild(slot);

          const bl = document.createElement("span");
          bl.className = "beam-label";
          bl.textContent = pos;
          beam.appendChild(bl);
        }

        secEl.appendChild(deck);
        secEl.appendChild(beam);
        bayEl.appendChild(secEl);

        if (hasMezz && f === mezzanine_start_floor) {
          const mezzBar = document.createElement("div");
          mezzBar.className = "mezz-deck-bar";
          mezzBar.innerHTML = `<span class="mezz-deck-label">MEZZANINE DECK</span>`;
          bayEl.appendChild(mezzBar);
        }
      }

      const slab = document.createElement("div");
      slab.className = "rack-floor-slab";
      bayEl.appendChild(slab);

      elevation.appendChild(bayEl);
    }

    scroll.appendChild(elevation);
    container.innerHTML = "";
    container.appendChild(banner);
    container.appendChild(scroll);

    // Auto-scroll to highlighted bay if requested
    if (highlightBay) {
      requestAnimationFrame(() => {
        const target = scroll.querySelector(`[data-bay="${highlightBay}"]`);
        if (target) {
          target.scrollIntoView({ behavior: "smooth", block: "nearest", inline: "center" });
        }
      });
    }
  },
};

function fmtNum(n) {
  const num = Number(n || 0);
  if (Math.abs(num - Math.round(num)) < 1e-6) return String(Math.round(num));
  return num.toFixed(2).replace(/\.?0+$/, "");
}
