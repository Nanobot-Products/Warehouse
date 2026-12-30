/**
 * Exact Top-Down Warehouse Floorplan SVG + 9-Floor Cross-Section
 * Reproduces the exact CAD blueprint dimensions from the PDF:
 *   Width: 62.0 ft | Length: 210.5 ft
 *   Clearances: 2.0 ft | Single racks (A, H): 4.0 ft | Double pairs (B+C, D+E, F+G): 8.0 ft
 *   Aisles: 6.5 ft | Cross-aisles: 6.5 ft | Panel room: 22.0 x 12.0 ft (bottom-left)
 */
window.FloorplanView = {
  heatColor(pct, blockedBins, totalBins) {
    if (blockedBins > 0 && blockedBins === totalBins) return "#fca5a5";
    if (pct <= 0) return "#f1f5f9";
    if (pct < 20) return "#bbf7d0";
    if (pct < 45) return "#34d399";
    if (pct < 75) return "#fb923c";
    return "#ea580c";
  },

  render(container, data, onBayClick = () => {}) {
    const { rows, bays_by_row, settings } = data;
    const mezzStart = settings.mezzanine_start_floor || 6;

    // SVG coordinate system in feet (scaled cleanly)
    const scale = 3.6;
    const padL = 42, padR = 42, padT = 34, padB = 34;
    const whW = 62.0;
    const whL = 210.5;
    const svgW = padL + whW * scale + padR;
    const svgH = padT + whL * scale + padB;

    // X positions (feet from left wall) matching PDF: 2.0 | 4.0 | 6.5 | 8.0 | 6.5 | 8.0 | 6.5 | 8.0 | 6.5 | 4.0 | 2.0 = 62.0
    const rowX = {
      A: 2.0,
      B: 12.5,
      C: 16.5,
      D: 27.0,
      E: 31.0,
      F: 41.5,
      G: 45.5,
      H: 56.0,
    };

    // Vertical layout (bottom-up from above panel room: panel room 12ft + corridor gap)
    // Blocks in feet: bottom 5 bays, 6.5 aisle, middle 5 bays, 6.5 aisle, top 6/5/3 bays
    const bayLenFt = 10.6;
    const crossAisleFt = 6.5;
    const startBottomFt = 18.0; // space above Panel Room (12 ft)

    function bayYTopPx(bayNo, blocks) {
      // bayNo 1..bays from bottom toward top
      let runningFt = startBottomFt;
      let acc = 0;
      for (let i = 0; i < blocks.length; i++) {
        const cnt = blocks[i];
        if (bayNo <= acc + cnt) {
          const idxInBlock = bayNo - acc - 1;
          runningFt += idxInBlock * bayLenFt;
          break;
        }
        runningFt += cnt * bayLenFt + crossAisleFt;
        acc += cnt;
      }
      const bottomY = whL - runningFt;
      return padT + (bottomY - bayLenFt) * scale;
    }

    let svgParts = [];

    // Outer background & dimensions
    svgParts.push(`<rect x="${padL}" y="${padT}" width="${whW * scale}" height="${whL * scale}" fill="#ffffff" stroke="#0f172a" stroke-width="2.2" />`);

    // Top width dimension label
    svgParts.push(`
      <line x1="${padL}" y1="16" x2="${padL + whW * scale}" y2="16" stroke="#64748b" stroke-width="1"/>
      <text x="${padL + (whW * scale) / 2}" y="12" text-anchor="middle" font-size="11" font-weight="700" fill="#334155">62.0 ft</text>
      <text x="16" y="${padT + (whL * scale) / 2}" text-anchor="middle" font-size="11" font-weight="700" fill="#334155" transform="rotate(-90 16 ${padT + (whL * scale) / 2})">210.5 ft</text>
    `);

    // Subtle aisle shading labels
    const aisles = [
      { x: 6.0, w: 6.5, label: "AISLE 6.5'" },
      { x: 20.5, w: 6.5, label: "AISLE 6.5'" },
      { x: 35.0, w: 6.5, label: "AISLE 6.5'" },
      { x: 49.5, w: 6.5, label: "AISLE 6.5'" },
    ];
    for (const a of aisles) {
      const ax = padL + a.x * scale;
      const aw = a.w * scale;
      svgParts.push(`<rect x="${ax}" y="${padT + 2}" width="${aw}" height="${whL * scale - 4}" fill="#f8fafc" />`);
      svgParts.push(`<text x="${ax + aw / 2}" y="${padT + (whL * scale) / 2}" text-anchor="middle" font-size="8.5" fill="#94a3b8" font-weight="700" transform="rotate(-90 ${ax + aw / 2} ${padT + (whL * scale) / 2})">${a.label}</text>`);
    }

    // Panel Room at bottom-left (22.0 x 12.0 ft)
    const prW = 22.0 * scale;
    const prH = 12.0 * scale;
    const prX = padL;
    const prY = padT + (whL - 12.0) * scale;
    svgParts.push(`
      <rect x="${prX}" y="${prY}" width="${prW}" height="${prH}" fill="#ecfeff" stroke="#0891b2" stroke-width="1.8" />
      <text x="${prX + prW / 2}" y="${prY + prH / 2 + 2}" text-anchor="middle" font-size="10" font-weight="800" fill="#155e75">PANEL ROOM</text>
      <text x="${prX + prW / 2}" y="${prY + prH / 2 + 13}" text-anchor="middle" font-size="8" fill="#0e7490">22.0 × 12.0 ft</text>
    `);

    // Cross-aisle horizontal callouts
    const ca1Y = padT + (whL - (startBottomFt + 5 * bayLenFt + crossAisleFt / 2)) * scale;
    const ca2Y = padT + (whL - (startBottomFt + 10 * bayLenFt + 1.5 * crossAisleFt)) * scale;
    for (const cy of [ca1Y, ca2Y]) {
      svgParts.push(`
        <line x1="${padL + 2}" y1="${cy}" x2="${padL + whW * scale - 2}" y2="${cy}" stroke="#cbd5e1" stroke-dasharray="4 3" stroke-width="1"/>
        <text x="${padL + whW * scale + 6}" y="${cy + 3}" font-size="8.5" font-weight="700" fill="#64748b">6.5'</text>
      `);
    }

    // Draw each row A-H and its bays
    for (const row of rows) {
      const rc = row.row_code;
      const xPx = padL + rowX[rc] * scale;
      const wPx = row.width_ft * scale;
      const bays = bays_by_row[rc] || [];

      // Row header label at bottom and top
      svgParts.push(`<text x="${xPx + wPx / 2}" y="${padT + whL * scale + 16}" text-anchor="middle" font-size="12" font-weight="900" fill="#0f172a">${rc}</text>`);
      svgParts.push(`<text x="${xPx + wPx / 2}" y="${padT - 5}" text-anchor="middle" font-size="9.5" font-weight="800" fill="#ea580c">${rc} (${row.bays})</text>`);

      for (const b of bays) {
        const yPx = bayYTopPx(b.bay_no, row.blocks);
        const hPx = bayLenFt * scale - 1.2;
        const fill = this.heatColor(b.occupancy_pct, b.blocked_bins, b.total_bins);
        const stroke = b.low_stock_count > 0 ? "#d97706" : "#ea580c";

        svgParts.push(`
          <rect class="fp-bay-rect"
                data-row="${rc}"
                data-bay="${b.bay_no}"
                data-smin="${b.serial_min}"
                data-smax="${b.serial_max}"
                data-occ="${b.occupied_bins}"
                data-tot="${b.total_bins}"
                data-pct="${b.occupancy_pct}"
                data-qty="${b.total_qty}"
                data-low="${b.low_stock_count}"
                x="${xPx}" y="${yPx}" width="${wPx}" height="${hPx}"
                fill="${fill}" stroke="${stroke}" stroke-width="1" rx="1" />
        `);

        // Tiny bay number inside
        const textFill = b.occupancy_pct >= 45 ? "#ffffff" : "#334155";
        svgParts.push(`<text x="${xPx + wPx / 2}" y="${yPx + hPx / 2 + 2.8}" text-anchor="middle" font-size="6.8" font-weight="800" fill="${textFill}" pointer-events="none">${b.bay_no}</text>`);
      }
    }

    // Build Cross-Section mini SVG (bottom right of PDF: curved shed roof + 8 columns x 9 floors!)
    const csW = 360, csH = 225;
    let csParts = [];
    csParts.push(`<path d="M 18 68 Q 180 12 342 68 L 342 200 L 18 200 Z" fill="#f8fafc" stroke="#0f172a" stroke-width="2" />`);
    const csX = (ft) => 24 + (ft / 62) * 312;

    // Mezzanine floor horizontal line
    const baseY = 194;
    const floorStep = 13.5;
    const mezzLineY = baseY - (mezzStart - 1) * floorStep + 1;
    if (mezzStart > 1 && mezzStart <= 9) {
      csParts.push(`
        <line x1="20" y1="${mezzLineY}" x2="340" y2="${mezzLineY}" stroke="#b45309" stroke-width="2" stroke-dasharray="5 3" />
        <text x="336" y="${mezzLineY - 3}" text-anchor="end" font-size="8" font-weight="800" fill="#9a3412">MEZZANINE (F${mezzStart}–F9)</text>
        <text x="336" y="${mezzLineY + 9}" text-anchor="end" font-size="7.5" font-weight="700" fill="#475569">GROUND (F1–F${mezzStart - 1})</text>
      `);
    }

    for (const row of rows) {
      const rx = csX(rowX[row.row_code]);
      const rw = Math.max(14, (row.width_ft / 62) * 312);
      // Uprights
      csParts.push(`<rect x="${rx}" y="${baseY - 9 * floorStep}" width="2" height="${9 * floorStep}" fill="#0f172a"/>`);
      csParts.push(`<rect x="${rx + rw - 2}" y="${baseY - 9 * floorStep}" width="2" height="${9 * floorStep}" fill="#0f172a"/>`);
      for (let f = 1; f <= 9; f++) {
        const y = baseY - (f - 1) * floorStep;
        csParts.push(`<rect x="${rx + 1}" y="${y - 4}" width="${rw - 2}" height="3.5" fill="${f >= mezzStart ? "#ea580c" : "#fb923c"}" />`);
      }
      csParts.push(`<text x="${rx + rw / 2}" y="213" text-anchor="middle" font-size="10" font-weight="800" fill="#0f172a">${row.row_code}</text>`);
    }

    // Legend & right column cards
    const rowSummaryRows = rows
      .map((r) => {
        const bays = bays_by_row[r.row_code] || [];
        const occ = bays.reduce((s, b) => s + b.occupied_bins, 0);
        const tot = bays.reduce((s, b) => s + b.total_bins, 0);
        const pct = tot ? ((occ / tot) * 100).toFixed(1) : "0.0";
        return `
          <tr style="cursor:pointer" data-jump-row="${r.row_code}">
            <td><span class="row-tag" style="width:24px;height:24px;font-size:12px">${r.row_code}</span></td>
            <td>${r.blocks.join(" + ")} = <strong>${r.bays}</strong></td>
            <td>${r.row_code}1–${r.row_code}${r.sections}</td>
            <td><strong>${occ}</strong> / ${tot}</td>
            <td><span class="badge ${Number(pct) > 0 ? "badge-green" : "badge-slate"}">${pct}%</span></td>
          </tr>
        `;
      })
      .join("");

    container.innerHTML = `
      <div class="floorplan-layout">
        <div class="fp-svg-wrap">
          <div class="card-header">
            <div>
              <h3 class="card-title">Warehouse Floorplan — Live Occupancy Heatmap</h3>
              <div class="card-sub">Click any bay to jump directly into its Rack Elevation view</div>
            </div>
            <div style="display:flex;gap:8px;font-size:11px;align-items:center;flex-wrap:wrap">
              <span><span class="legend-swatch" style="background:#f1f5f9"></span>Empty</span>
              <span><span class="legend-swatch" style="background:#bbf7d0"></span>&lt;20%</span>
              <span><span class="legend-swatch" style="background:#34d399"></span>20–45%</span>
              <span><span class="legend-swatch" style="background:#fb923c"></span>45–75%</span>
              <span><span class="legend-swatch" style="background:#ea580c"></span>75%+</span>
            </div>
          </div>
          <svg viewBox="0 0 ${svgW} ${svgH}" style="width:100%;max-height:760px;display:block">
            ${svgParts.join("")}
          </svg>
        </div>

        <div style="display:flex;flex-direction:column;gap:14px">
          <div class="card">
            <h3 class="card-title" style="margin-bottom:6px">Side Cross-Section (9 Floors)</h3>
            <div class="card-sub" style="margin-bottom:10px">8 columns (A–H) × 9 levels · Matches CAD blueprint cross-section</div>
            <svg viewBox="0 0 ${csW} ${csH}" style="width:100%;height:auto;display:block">
              ${csParts.join("")}
            </svg>
          </div>

          <div class="card">
            <h3 class="card-title" style="margin-bottom:8px">Blueprint Specification Summary</h3>
            <div class="table-wrap">
              <table class="data-table" style="font-size:12px">
                <thead>
                  <tr><th>Row</th><th>Blocks (Bays)</th><th>Serials</th><th>Used Bins</th><th>%</th></tr>
                </thead>
                <tbody>${rowSummaryRows}</tbody>
              </table>
            </div>
            <div style="margin-top:10px;font-size:12px;color:var(--muted);display:flex;justify-content:space-between;flex-wrap:wrap;gap:6px">
              <span>Total Bays: <strong>118</strong></span>
              <span>Total Sections: <strong>1,062</strong></span>
              <span>Total Bins (L/M/R): <strong>3,186</strong></span>
            </div>
          </div>
        </div>
      </div>
    `;

    // Tooltip & Click bindings
    let tooltip = document.getElementById("fp-tooltip");
    if (!tooltip) {
      tooltip = document.createElement("div");
      tooltip.id = "fp-tooltip";
      tooltip.className = "fp-tooltip hidden";
      document.body.appendChild(tooltip);
    }

    container.querySelectorAll(".fp-bay-rect").forEach((rect) => {
      rect.addEventListener("mousemove", (e) => {
        const d = rect.dataset;
        tooltip.classList.remove("hidden");
        tooltip.innerHTML = `
          <div style="font-weight:800;font-size:13px;color:#fdba74">Row ${d.row} · Bay ${d.bay}</div>
          <div>Sections: <strong>${d.row}${d.smin}–${d.row}${d.smax}</strong></div>
          <div>Occupied: <strong>${d.occ} / ${d.tot}</strong> bins (${d.pct}%)</div>
          <div>Total Qty: <strong>${fmtNum(d.qty)}</strong>${Number(d.low) > 0 ? ` · <span style="color:#fbbf24">${d.low} low stock</span>` : ""}</div>
          <div style="font-size:10.5px;color:#94a3b8;margin-top:3px">Click to open rack view</div>
        `;
        tooltip.style.left = `${e.clientX + 14}px`;
        tooltip.style.top = `${e.clientY + 14}px`;
      });
      rect.addEventListener("mouseleave", () => tooltip.classList.add("hidden"));
      rect.addEventListener("click", () => {
        tooltip.classList.add("hidden");
        onBayClick(rect.dataset.row, Number(rect.dataset.bay));
      });
    });

    container.querySelectorAll("[data-jump-row]").forEach((tr) => {
      tr.addEventListener("click", () => onBayClick(tr.dataset.jumpRow, null));
    });
  },
};
