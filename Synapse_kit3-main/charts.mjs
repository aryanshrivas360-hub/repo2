const SVG_NS = "http://www.w3.org/2000/svg";

const COLORS = {
  available: "#2e7d4f",   // Green: In stock
  reserved: "#2b6cb0",    // Blue: Reserved stock
  inTransit: "#7b3fe4",   // Purple: In transit
  damaged: "#b83227",     // Red: Damaged / Out of stock
  lowStock: "#d97706",    // Orange: Low stock
  track: "#eeebe8",
  ink: "#272537",
  muted: "#625e6a",
  palette: ["#2b6cb0", "#2e7d4f", "#7b3fe4", "#d97706", "#b83227"],
};

const money = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 });

function svgEl(tag, attrs = {}, text = "") {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs)) {
    node.setAttribute(key, String(value));
  }
  if (text) node.textContent = text;
  return node;
}

function htmlEl(tag, className, ...children) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.append(...children);
  return node;
}

function coloredLegend(items) {
  const wrap = htmlEl("div", "chart-legend");
  for (const item of items) {
    const swatch = htmlEl("span", "legend-swatch");
    swatch.style.background = item.color;
    const row = htmlEl("span", "legend-item", swatch, htmlEl("span", "legend-label", item.label));
    if (item.value !== undefined) {
      row.append(htmlEl("strong", "number legend-val", String(item.value)));
    }
    wrap.append(row);
  }
  return wrap;
}

/**
 * Chart 1: Stock Availability stacked horizontal bar chart per SKU.
 */
export function stockAvailabilityChart(metrics) {
  const data = metrics.skuBreakdown;
  if (!data.length) {
    return htmlEl("p", "empty", "No inventory SKUs match the selected filter.");
  }

  const maxTotal = Math.max(1, ...data.map(row => row.available + row.reserved + row.inTransit + row.damaged));
  const rowHeight = 34;
  const labelWidth = 104;
  const barAreaWidth = 216;
  const valueWidth = 52;
  const width = labelWidth + barAreaWidth + valueWidth + 12;
  const height = data.length * rowHeight + 14;

  const svg = svgEl("svg", {
    viewBox: `0 0 ${width} ${height}`,
    class: "chart-svg",
    role: "img",
    "aria-label": "Stock availability by SKU",
  });

  data.forEach((row, index) => {
    const y = index * rowHeight + 8;
    const total = row.available + row.reserved + row.inTransit + row.damaged;

    const label = svgEl("text", {
      x: 0,
      y: y + 14,
      fill: COLORS.ink,
      "font-size": "11",
      "font-weight": "600",
    }, row.sku);
    label.appendChild(svgEl("title", {}, `${row.name}: ${total} total units`));
    svg.appendChild(label);

    svg.appendChild(svgEl("rect", {
      x: labelWidth,
      y: y + 2,
      width: barAreaWidth,
      height: 16,
      rx: 3,
      fill: COLORS.track,
    }));

    const segments = [
      { key: "Available", value: row.available, color: COLORS.available },
      { key: "Reserved", value: row.reserved, color: COLORS.reserved },
      { key: "In-Transit", value: row.inTransit, color: COLORS.inTransit },
      { key: "Damaged", value: row.damaged, color: COLORS.damaged },
    ];

    let cursorX = labelWidth;
    for (const seg of segments) {
      if (seg.value <= 0) continue;
      const segWidth = Math.max(3, (seg.value / maxTotal) * barAreaWidth);
      const rect = svgEl("rect", {
        x: cursorX.toFixed(1),
        y: y + 2,
        width: segWidth.toFixed(1),
        height: 16,
        fill: seg.color,
      });
      rect.appendChild(svgEl("title", {}, `${row.name} — ${seg.key}: ${seg.value} units`));
      svg.appendChild(rect);
      cursorX += segWidth;
    }

    svg.appendChild(svgEl("text", {
      x: labelWidth + barAreaWidth + 8,
      y: y + 14,
      fill: COLORS.muted,
      "font-size": "11",
      "font-family": "var(--mono)",
    }, `${row.available}/${total}`));
  });

  const footerLegend = coloredLegend([
    { label: "Available", color: COLORS.available, value: metrics.kpis.availableInventory },
    { label: "Reserved", color: COLORS.reserved, value: metrics.kpis.reservedInventory },
    { label: "In-Transit", color: COLORS.inTransit, value: metrics.kpis.inTransitInventory },
    { label: "Damaged", color: COLORS.damaged, value: metrics.kpis.damagedInventory },
  ]);

  return htmlEl("div", "chart-body", svg, footerLegend);
}

/**
 * Chart 2: Inventory Distribution SVG Donut Chart across locations & transit.
 */
export function inventoryDistributionChart(metrics) {
  const slices = metrics.distributionByLocation.filter(item => item.units > 0);
  const total = slices.reduce((sum, item) => sum + item.units, 0);

  if (total === 0) {
    return htmlEl("p", "empty", "No inventory units in selected scope.");
  }

  const size = 160;
  const cx = size / 2;
  const cy = size / 2;
  const radius = 56;
  const strokeWidth = 22;
  const circumference = 2 * Math.PI * radius;

  const svg = svgEl("svg", {
    viewBox: `0 0 ${size} ${size}`,
    class: "chart-donut",
    role: "img",
    "aria-label": "Inventory distribution by warehouse",
  });

  svg.appendChild(svgEl("circle", {
    cx,
    cy,
    r: radius,
    fill: "none",
    stroke: COLORS.track,
    "stroke-width": strokeWidth,
  }));

  let offset = 0;
  const legendItems = [];

  slices.forEach((slice, index) => {
    const color = slice.id === "transit" ? COLORS.inTransit : COLORS.palette[index % COLORS.palette.length];
    const ratio = slice.units / total;
    const dash = ratio * circumference;
    const circle = svgEl("circle", {
      cx,
      cy,
      r: radius,
      fill: "none",
      stroke: color,
      "stroke-width": strokeWidth,
      "stroke-dasharray": `${dash.toFixed(2)} ${(circumference - dash).toFixed(2)}`,
      "stroke-dashoffset": (-offset).toFixed(2),
      transform: `rotate(-90 ${cx} ${cy})`,
    });
    const pct = Math.round(ratio * 100);
    circle.appendChild(svgEl("title", {}, `${slice.name}: ${slice.units} units (${pct}%)`));
    svg.appendChild(circle);
    offset += dash;

    legendItems.push({
      label: `${slice.name} (${pct}%)`,
      color,
      value: slice.units,
    });
  });

  svg.appendChild(svgEl("text", {
    x: cx,
    y: cy - 3,
    "text-anchor": "middle",
    fill: COLORS.ink,
    "font-size": "20",
    "font-weight": "700",
    "font-family": "var(--mono)",
  }, String(total)));

  svg.appendChild(svgEl("text", {
    x: cx,
    y: cy + 14,
    "text-anchor": "middle",
    fill: COLORS.muted,
    "font-size": "10",
  }, "total units"));

  return htmlEl("div", "chart-split", svg, coloredLegend(legendItems));
}

/**
 * Chart 3: Dispatch Expenses & Budget Utilization Chart.
 */
export function dispatchExpensesChart(metrics) {
  const { totalDispatchExpenses, totalBudget, remainingTransportationBudget } = metrics.kpis;
  const routes = metrics.routeSpend;
  const pctUsed = totalBudget > 0 ? Math.min(100, Math.round((totalDispatchExpenses / totalBudget) * 100)) : 0;
  const barColor = pctUsed >= 90 ? COLORS.damaged : pctUsed >= 70 ? COLORS.lowStock : COLORS.reserved;

  const gaugeSvg = svgEl("svg", {
    viewBox: "0 0 360 54",
    class: "chart-svg",
    role: "img",
    "aria-label": "Transportation budget utilization",
  });

  gaugeSvg.appendChild(svgEl("text", {
    x: 0,
    y: 13,
    fill: COLORS.ink,
    "font-size": "11",
    "font-weight": "600",
  }, `Budget utilized: ${pctUsed}% (${money.format(totalDispatchExpenses)} of ${money.format(totalBudget)})`));

  gaugeSvg.appendChild(svgEl("rect", {
    x: 0,
    y: 22,
    width: 360,
    height: 16,
    rx: 4,
    fill: COLORS.track,
  }));

  if (pctUsed > 0) {
    const spentRect = svgEl("rect", {
      x: 0,
      y: 22,
      width: Math.max(6, (pctUsed / 100) * 360).toFixed(1),
      height: 16,
      rx: 4,
      fill: barColor,
    });
    spentRect.appendChild(svgEl("title", {}, `Spent: ${money.format(totalDispatchExpenses)}`));
    gaugeSvg.appendChild(spentRect);
  }

  gaugeSvg.appendChild(svgEl("text", {
    x: 0,
    y: 50,
    fill: COLORS.muted,
    "font-size": "10",
  }, `Spent: ${money.format(totalDispatchExpenses)}`));

  gaugeSvg.appendChild(svgEl("text", {
    x: 360,
    y: 50,
    "text-anchor": "end",
    fill: COLORS.available,
    "font-size": "10",
    "font-weight": "600",
  }, `Remaining: ${money.format(remainingTransportationBudget)}`));

  const children = [gaugeSvg];

  if (routes.length) {
    const maxRoute = Math.max(1, ...routes.map(r => r.amount));
    const rHeight = routes.length * 28 + 6;
    const routeSvg = svgEl("svg", {
      viewBox: `0 0 360 ${rHeight}`,
      class: "chart-svg",
      role: "img",
      "aria-label": "Dispatch spend by route",
    });

    routes.forEach((route, idx) => {
      const y = idx * 28 + 4;
      const barW = Math.max(4, (route.amount / maxRoute) * 130);
      routeSvg.appendChild(svgEl("text", {
        x: 0,
        y: y + 13,
        fill: COLORS.ink,
        "font-size": "11",
      }, route.label));
      routeSvg.appendChild(svgEl("rect", {
        x: 170,
        y: y + 3,
        width: 130,
        height: 12,
        rx: 3,
        fill: COLORS.track,
      }));
      routeSvg.appendChild(svgEl("rect", {
        x: 170,
        y: y + 3,
        width: barW.toFixed(1),
        height: 12,
        rx: 3,
        fill: COLORS.palette[idx % COLORS.palette.length],
      }));
      routeSvg.appendChild(svgEl("text", {
        x: 358,
        y: y + 13,
        "text-anchor": "end",
        fill: COLORS.ink,
        "font-size": "11",
        "font-family": "var(--mono)",
      }, money.format(route.amount)));
    });
    children.push(routeSvg);
  } else {
    children.push(htmlEl("p", "chart-note", "No dispatch expenses committed yet. Route breakdown updates automatically after dispatch."));
  }

  return htmlEl("div", "chart-body", ...children);
}

/**
 * Chart 4: Warehouse Performance Chart (Actual vs Projected Recovery, Pipeline & Stock Health).
 */
export function warehousePerformanceChart(metrics) {
  const { recovery, kpis } = metrics;
  const totalOrders = Math.max(1, recovery.totalOrders);
  const coveredOpening = recovery.coveredOnOpeningOrders.length;
  const recoveredActual = recovery.recoveredOrders.length;
  const recoveryPlanned = recovery.projectedRecoveredOrders.length;
  const stillAtRisk = recovery.stillAtRiskOrders.length;

  const totalOps = kpis.pendingDispatches + kpis.inTransitDispatches + kpis.completedDeliveries;
  const totalSkus = Math.max(1, kpis.healthyProducts + kpis.lowStockProducts + kpis.outOfStockProducts);

  const bars = [
    {
      title: `Order recovery (${recoveredActual} received · ${recoveryPlanned} in-transit · ${stillAtRisk} at risk)`,
      total: totalOrders,
      segments: [
        { label: "Opening covered", value: coveredOpening, color: COLORS.available },
        { label: "Recovered (received)", value: recoveredActual, color: COLORS.reserved },
        { label: "Planned / in transit", value: recoveryPlanned, color: COLORS.inTransit },
        { label: "At risk", value: stillAtRisk, color: COLORS.damaged },
      ],
    },
    {
      title: `Transfer & dispatch pipeline (${totalOps} total movements)`,
      total: Math.max(1, totalOps),
      emptyText: totalOps === 0 ? "No transfers recorded yet" : "",
      segments: [
        { label: "Received / completed", value: kpis.completedDeliveries, color: COLORS.available },
        { label: "Dispatched / in transit", value: kpis.inTransitDispatches, color: COLORS.inTransit },
        { label: "Requested / approved / prep", value: kpis.pendingDispatches, color: COLORS.reserved },
      ],
    },
    {
      title: `SKU stock health (${kpis.healthyProducts}/${totalSkus} in stock)`,
      total: totalSkus,
      segments: [
        { label: "In stock", value: kpis.healthyProducts, color: COLORS.available },
        { label: "Low stock", value: kpis.lowStockProducts, color: COLORS.lowStock },
        { label: "Out of stock", value: kpis.outOfStockProducts, color: COLORS.damaged },
      ],
    },
  ];

  const svg = svgEl("svg", {
    viewBox: "0 0 360 132",
    class: "chart-svg",
    role: "img",
    "aria-label": "Warehouse performance breakdown",
  });

  bars.forEach((row, index) => {
    const y = index * 44 + 12;
    svg.appendChild(svgEl("text", {
      x: 0,
      y,
      fill: COLORS.ink,
      "font-size": "11",
      "font-weight": "600",
    }, row.title));

    svg.appendChild(svgEl("rect", {
      x: 0,
      y: y + 6,
      width: 360,
      height: 14,
      rx: 3,
      fill: COLORS.track,
    }));

    if (!row.emptyText) {
      let x = 0;
      for (const seg of row.segments) {
        if (seg.value <= 0) continue;
        const w = (seg.value / row.total) * 360;
        const rect = svgEl("rect", {
          x: x.toFixed(1),
          y: y + 6,
          width: w.toFixed(1),
          height: 14,
          fill: seg.color,
        });
        rect.appendChild(svgEl("title", {}, `${seg.label}: ${seg.value}`));
        svg.appendChild(rect);
        x += w;
      }
    } else {
      svg.appendChild(svgEl("text", {
        x: 180,
        y: y + 16,
        "text-anchor": "middle",
        fill: COLORS.muted,
        "font-size": "10",
      }, row.emptyText));
    }
  });

  const perfLegend = coloredLegend([
    { label: "In stock / Received", color: COLORS.available },
    { label: "Reserved / Recovered", color: COLORS.reserved },
    { label: "In transit", color: COLORS.inTransit },
    { label: "Low stock", color: COLORS.lowStock },
    { label: "At risk / Out of stock", color: COLORS.damaged },
  ]);

  return htmlEl("div", "chart-body", svg, perfLegend);
}
