import {
  activeDispatches,
  computeWarehouseMetrics,
  dispatchLimit,
  dispatchedUnits,
  dispatchSpend,
  effectiveScenario,
  generateRecoveryRecommendations,
  recordDispatch,
  resolveInventoryLine,
  TRANSPORT_METHODS,
  VALID_TRANSITIONS,
} from "./operations.mjs";
import {
  dispatchExpensesChart,
  inventoryDistributionChart,
  stockAvailabilityChart,
  warehousePerformanceChart,
} from "./charts.mjs";
import { appendMovement } from "./storage.mjs";

const timeZone = "Asia/Kolkata";
const dateTime = new Intl.DateTimeFormat("en-GB", {
  day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone,
});
const money = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 });
const localDate = value => new Date((value.includes("T") ? value : value + "T00:00") + "+05:30");
const when = value => {
  if (!value) return "—";
  try {
    return dateTime.format(value.includes("+") || value.endsWith("Z") ? new Date(value) : localDate(value));
  } catch {
    return value;
  }
};

function el(tag, style, ...children) {
  const element = document.createElement(tag);
  if (style) element.className = style;
  element.append(...children);
  return element;
}

function button(label, style, onClick) {
  const control = el("button", style, label);
  control.type = "button";
  if (onClick) control.addEventListener("click", onClick);
  return control;
}

function panel(title, ...children) {
  return el("section", "panel", el("h2", "panel-title", title), ...children);
}

function badge(label, tone) {
  return el("span", "status " + tone, label);
}

function table(headers, rows, label, style = "") {
  const head = el("thead", "", el("tr", "", ...headers.map(header => {
    const cell = el("th", "", header);
    cell.scope = "col";
    return cell;
  })));
  const grid = el("table", style, head, el("tbody", "", ...rows));
  const scroll = el("div", "table-scroll", grid);
  scroll.tabIndex = 0;
  scroll.setAttribute("role", "region");
  scroll.setAttribute("aria-label", label);
  return scroll;
}

function selector(id, options, value) {
  const select = el("select", "", ...options.map(({ id: optId, name }) => {
    const option = el("option", "", name);
    option.value = optId;
    return option;
  }));
  select.id = id;
  select.value = value;
  return select;
}

function field(caption, control) {
  const label = el("label", "", caption);
  label.htmlFor = control.id;
  return el("div", "field", label, control);
}

function locationName(state, id, fallback) {
  const loc = (state.warehouses || []).find(w => w.id === id);
  return loc ? loc.name : (fallback ? fallback(id) : id);
}

function productThumb(category) {
  const palette = {
    Cables: { bg: "#e8eef9", fg: "#2b6cb0", glyph: "USB" },
    Power: { bg: "#fdf1dc", fg: "#b45309", glyph: "PWR" },
    Adapters: { bg: "#ece7fb", fg: "#583bb2", glyph: "HUB" },
  };
  const cfg = palette[category] || { bg: "#eeebe8", fg: "#272537", glyph: "SKU" };
  const box = el("span", "sku-thumb", cfg.glyph);
  box.style.background = cfg.bg;
  box.style.color = cfg.fg;
  box.setAttribute("aria-hidden", "true");
  return box;
}

/**
 * Color-coded stock badges per spec:
 * Green = In stock, Orange = Low stock, Red = Out of stock, Blue = Reserved, Purple = In transit.
 */
function stockStatusBadges(item) {
  const chips = [];
  if (item.archived) {
    chips.push(badge("Archived", "neutral"));
    return el("div", "badge-stack", ...chips);
  }
  if (item.health === "out_of_stock") chips.push(badge("Out of stock", "stock-red"));
  else if (item.health === "low_stock") chips.push(badge("Low stock", "stock-orange"));
  else chips.push(badge("In stock", "stock-green"));

  if (item.reserved > 0) chips.push(badge(`Reserved ${item.reserved}`, "stock-blue"));
  if (item.inTransit > 0) chips.push(badge(`In transit ${item.inTransit}`, "stock-purple"));
  return el("div", "badge-stack", ...chips);
}

function transferStatusBadge(status) {
  const map = {
    requested: ["Requested", "neutral"],
    approved: ["Approved", "stock-blue"],
    preparing: ["Preparing", "stock-blue"],
    dispatched: ["Dispatched", "stock-purple"],
    in_transit: ["In transit", "stock-purple"],
    delivered: ["Delivered", "stock-orange"],
    received: ["Received", "stock-green"],
    cancelled: ["Cancelled", "stock-red"],
  };
  const [label, tone] = map[status] || [status, "neutral"];
  return badge(label, tone);
}

function warehouseStatusBadge(status) {
  if (status === "Operational") return badge("Operational", "stock-green");
  if (status === "Maintenance") return badge("Maintenance", "stock-orange");
  if (status === "At Capacity") return badge("At Capacity", "stock-blue");
  return badge(status || "Offline", "stock-red");
}

function kpiCard(label, value, subtext, tone = "neutral") {
  return el("article", "kpi-card kpi-" + tone,
    el("span", "kpi-label", label),
    el("strong", "kpi-value number", String(value)),
    el("small", "kpi-sub", subtext),
  );
}

/**
 * Shared state-machine transition handler preventing duplicate dispatches, duplicate receipts, and negative stock.
 */
function transitionTransferStatus(state, transfer, nextStatus, extra = {}) {
  const allowed = VALID_TRANSITIONS[transfer.status] || [];
  if (!allowed.includes(nextStatus)) {
    throw new Error(`Cannot move ${transfer.transferId || transfer.id} from "${transfer.status}" to "${nextStatus}".`);
  }

  const sku = transfer.skuId || "USB-C-1M";
  const sourceItem = (state.inventory || []).find(i => !i.archived && i.warehouseId === transfer.source && i.sku === sku);

  if (nextStatus === "preparing" && sourceItem) {
    const resolved = resolveInventoryLine(sourceItem, state);
    if (resolved.available < transfer.units) {
      throw new Error(`Insufficient available stock at ${locationName(state, transfer.source)} (${resolved.available} available).`);
    }
  }

  if (nextStatus === "dispatched") {
    if (transfer.sourceDeducted) {
      throw new Error("Duplicate dispatch prevented: source inventory already deducted.");
    }
    if (sourceItem) {
      const resolved = resolveInventoryLine(sourceItem, state);
      const maxSendable = resolved.available + (transfer.status === "preparing" ? transfer.units : 0);
      if (maxSendable < transfer.units) {
        throw new Error(`Only ${maxSendable} units available at ${locationName(state, transfer.source)} to dispatch.`);
      }
      sourceItem.openingStock = Math.max(0, sourceItem.openingStock - transfer.units);
      sourceItem.lastUpdated = new Date().toISOString();
      transfer.sourceDeducted = true;
      appendMovement(state, {
        inventoryId: sourceItem.id,
        sku: sourceItem.sku,
        productName: sourceItem.name,
        warehouseId: sourceItem.warehouseId,
        type: "Transfer Out",
        delta: -transfer.units,
        balanceAfter: sourceItem.openingStock,
        referenceId: transfer.transferId || transfer.id,
        note: `Dispatched via ${transfer.dispatchId || transfer.id} to ${locationName(state, transfer.location)}`,
      });
    }
    transfer.dispatchTime = new Date().toISOString();
  }

  if (nextStatus === "delivered") {
    transfer.actualArrival = new Date().toISOString();
  }

  if (nextStatus === "received") {
    if (transfer.destinationCredited) {
      throw new Error("Duplicate receipt prevented: destination inventory already credited.");
    }
    const damaged = Number.parseInt(extra.damagedUnits ?? 0, 10) || 0;
    if (damaged < 0 || damaged > transfer.units) {
      throw new Error(`Damaged units must be between 0 and ${transfer.units}.`);
    }
    const goodUnits = transfer.units - damaged;

    let destItem = (state.inventory || []).find(i => !i.archived && i.warehouseId === transfer.location && i.sku === sku);
    if (!destItem) {
      destItem = {
        id: "INV-" + String(state.inventory.length + 1).padStart(2, "0"),
        sku,
        name: sourceItem?.name || sku,
        category: sourceItem?.category || "Accessories",
        warehouseId: transfer.location,
        openingStock: 0,
        manualReserved: 0,
        damaged: 0,
        reorderLevel: sourceItem?.reorderLevel ?? 6,
        unitPrice: sourceItem?.unitPrice ?? 299,
        archived: false,
        lastUpdated: new Date().toISOString(),
      };
      state.inventory.push(destItem);
    }

    destItem.openingStock += goodUnits;
    destItem.damaged = (destItem.damaged || 0) + damaged;
    destItem.lastUpdated = new Date().toISOString();
    transfer.destinationCredited = true;
    transfer.damagedUnits = damaged;
    transfer.receiverName = (extra.receiverName || "Receiving Desk").trim();
    transfer.receiptNotes = (extra.receiptNotes || "").trim();
    transfer.receivedAt = new Date().toISOString();
    transfer.actualArrival = transfer.actualArrival || transfer.receivedAt;

    appendMovement(state, {
      inventoryId: destItem.id,
      sku: destItem.sku,
      productName: destItem.name,
      warehouseId: destItem.warehouseId,
      type: "Transfer In",
      delta: goodUnits,
      balanceAfter: destItem.openingStock,
      referenceId: transfer.transferId || transfer.id,
      note: damaged
        ? `Received from ${locationName(state, transfer.source)} (${damaged} damaged, signed by ${transfer.receiverName})`
        : `Received intact from ${locationName(state, transfer.source)} (signed by ${transfer.receiverName})`,
    });
  }

  if (nextStatus === "cancelled" && transfer.sourceDeducted && !transfer.destinationCredited && sourceItem) {
    sourceItem.openingStock += transfer.units;
    sourceItem.lastUpdated = new Date().toISOString();
    transfer.sourceDeducted = false;
    appendMovement(state, {
      inventoryId: sourceItem.id,
      sku: sourceItem.sku,
      productName: sourceItem.name,
      warehouseId: sourceItem.warehouseId,
      type: "Transfer Recall",
      delta: transfer.units,
      balanceAfter: sourceItem.openingStock,
      referenceId: transfer.transferId || transfer.id,
      note: "Cancelled in transit; units returned to source stock",
    });
  }

  transfer.status = nextStatus;
}

/* ==================== SECTION 2: DASHBOARD ==================== */
function kpiDashboardSection(metrics) {
  const { kpis } = metrics;
  const recoverySub = kpis.ordersAtRiskBaseline
    ? `${kpis.ordersRecovered} received & saved · ${kpis.ordersPlannedRecovery} in-transit`
    : "No supplier disruption active";

  return el("div", "kpi-grid",
    kpiCard("Total inventory units", kpis.totalInventoryUnits, "Available + Reserved + In-Transit + Damaged", "accent"),
    kpiCard("Available inventory", kpis.availableInventory, "Unreserved & ready for transfer", "ok"),
    kpiCard("Reserved inventory", kpis.reservedInventory, "Preparing transfers, holds & orders", "accent"),
    kpiCard("In-transit inventory", kpis.inTransitInventory, "Dispatched / in transit / awaiting receipt", "warn"),
    kpiCard("Damaged inventory", kpis.damagedInventory,
      kpis.transitDamageRecorded ? `${kpis.transitDamageRecorded} transit damaged` : "Quarantined warehouse units",
      kpis.damagedInventory > 0 ? "risk" : "neutral"),
    kpiCard("Low-stock products", kpis.lowStockProducts, "At or below reorder level", kpis.lowStockProducts > 0 ? "warn" : "ok"),
    kpiCard("Out-of-stock products", kpis.outOfStockProducts, "Zero available units", kpis.outOfStockProducts > 0 ? "risk" : "ok"),
    kpiCard("Pending dispatches", kpis.pendingDispatches, "Requested, approved, or preparing", "neutral"),
    kpiCard("Completed deliveries", kpis.completedDeliveries, "Receipt confirmed at destination", "ok"),
    kpiCard("Total dispatch expenses", money.format(kpis.totalDispatchExpenses), "Committed transfer & dispatch cost", "neutral"),
    kpiCard("Remaining transport budget", money.format(kpis.remainingTransportationBudget),
      `Of ${money.format(kpis.totalBudget)} total budget`,
      kpis.remainingTransportationBudget < 200 ? "risk" : "ok"),
    kpiCard("Orders recovered", kpis.ordersRecovered, recoverySub, kpis.ordersRecovered > 0 ? "ok" : "neutral"),
  );
}

function chartsGridSection(metrics) {
  return el("div", "charts-grid",
    panel("Stock availability by SKU", stockAvailabilityChart(metrics)),
    panel("Inventory distribution", inventoryDistributionChart(metrics)),
    panel("Dispatch expenses & budget", dispatchExpensesChart(metrics)),
    panel("Warehouse performance", warehousePerformanceChart(metrics)),
  );
}

/* ==================== SECTION 7: INTELLIGENT RECOVERY ==================== */
function recoveryRecommendationsSection({ scenario, state, refresh, feedback }) {
  const rec = generateRecoveryRecommendations(scenario, state);
  if (!rec.affectedOrders.length) {
    return panel("Intelligent warehouse recovery recommendations",
      el("p", "empty", state.cancelled
        ? "All affected pickup orders now have active recovery coverage projected. Confirm receipt upon arrival to finalize recovery."
        : "No supplier disruption or unrecovered pickup orders detected. Toggle supplier cancellation in Purchasing to simulate a disruption."));
  }

  const whPills = rec.warehouseOptions.map(w =>
    el("span", "mini-tag", `${w.name}: ${w.available} avail`),
  );

  const cards = rec.options.map(option => {
    const approveBtn = button(
      option.feasible ? `Approve option (${option.proposedTransfers.length} transfer${option.proposedTransfers.length === 1 ? "" : "s"})` : "Not feasible",
      option.feasible ? "btn-sm btn-accent" : "btn-sm",
      () => {
        try {
          for (const prop of option.proposedTransfers) {
            const nextNum = state.dispatches.length + 1;
            const tr = {
              id: "TX-" + String(nextNum).padStart(3, "0"),
              transferId: "TRF-" + String(nextNum).padStart(3, "0"),
              dispatchId: "DSP-" + String(nextNum).padStart(3, "0"),
              quote: prop.quote || "",
              kind: prop.method,
              source: prop.source,
              location: prop.location,
              skuId: prop.skuId,
              units: prop.units,
              eta: prop.eta,
              cost: prop.cost,
              status: "approved",
              damagedUnits: 0,
              relatedOrders: prop.relatedOrders,
              targetOrderId: prop.relatedOrders[0] || "",
              driver: "Assigned on dispatch",
              vehicle: "Pending vehicle assignment",
              method: prop.method,
              priority: prop.priority,
              note: `Approved from "${option.title}" recovery plan`,
              sourceDeducted: false,
              destinationCredited: false,
              plannedRecovery: true,
              createdAt: new Date().toISOString(),
            };
            state.dispatches.push(tr);
          }
          refresh(`Approved "${option.title}": ${option.proposedTransfers.length} transfer(s) staged as Approved (dispatch & confirm receipt to complete order recovery).`);
        } catch (err) {
          feedback.textContent = err.message;
        }
      },
    );
    approveBtn.disabled = !option.feasible;

    return el("article", "plan-card rec-card",
      el("div", "plan-head",
        el("strong", "", option.title),
        el("small", "muted", `Expected orders saved: ${option.expectedRecovered} · ETA: ${when(option.etaSummary)}`),
      ),
      el("div", "plan-stats",
        el("span", "", "Transfer qty: "), el("strong", "number", `${option.totalUnits} units`),
        el("span", "", " · Cost: "), el("strong", "number", money.format(option.totalCost)),
        el("span", "", " · Budget left: "), el("strong", "number", money.format(option.remainingBudgetAfter)),
      ),
      el("p", "small-text muted", option.explanation),
      approveBtn,
    );
  });

  return panel("Intelligent warehouse recovery recommendations",
    el("p", "panel-note",
      `Affected orders: ${rec.affectedOrders.map(o => `${o.id} (${o.units - o.available} short)`).join(", ")} · Remaining budget: ${money.format(rec.remainingBudget)}`),
    el("div", "action-bar",
      el("div", "action-bar-head",
        el("strong", "", "Operational replacement stock found:"),
        el("div", "badge-stack", ...(whPills.length ? whPills : [badge("No warehouse stock available", "stock-red")])),
      ),
      el("p", "small-text muted", "Approving a plan creates Approved transfers for warehouse dispatch. Orders are marked Recovered only after physical delivery & receipt confirmation."),
    ),
    el("div", "plans-grid plans-grid-3", ...cards),
  );
}

/* ==================== SECTION 3: MULTI-WAREHOUSE MANAGEMENT ==================== */
function multiWarehouseSection({ state, metrics, refresh, feedback }) {
  const rows = metrics.warehouseSummaries.map(wh => {
    const isEditing = state.editingWarehouseId === wh.id;
    return el("tr", isEditing ? "selected-row" : "",
      el("td", "", el("strong", "code", wh.id), el("span", "block-muted", wh.name)),
      el("td", "", wh.location || "Indore"),
      el("td", "number", String(wh.capacity)),
      el("td", "number", String(wh.currentInventory)),
      el("td", "number available", String(wh.availableCapacity)),
      el("td", "number", String(wh.reservedUnits)),
      el("td", "number", String(wh.productsStored)),
      el("td", "", warehouseStatusBadge(wh.status)),
      el("td", "actions-cell",
        button(isEditing ? "Close" : "Edit", isEditing ? "btn-sm btn-accent" : "btn-sm", () => {
          state.editingWarehouseId = isEditing ? "" : wh.id;
          refresh("");
        }),
        button("Filter", "btn-sm", () => {
          state.warehouseFilter = wh.id;
          refresh(`Filtered dashboard & inventory to ${wh.name}.`);
        }),
      ),
    );
  });

  const extra = [];
  const editingWh = (state.warehouses || []).find(w => w.id === state.editingWarehouseId);
  if (editingWh) {
    const eName = el("input", ""); eName.id = "edit-wh-name"; eName.value = editingWh.name;
    const eLoc = el("input", ""); eLoc.id = "edit-wh-loc"; eLoc.value = editingWh.location || "";
    const eCap = el("input", ""); eCap.id = "edit-wh-cap"; eCap.type = "number"; eCap.min = "1"; eCap.value = String(editingWh.capacity || 200);
    const eStatus = selector("edit-wh-status", [
      { id: "Operational", name: "Operational" },
      { id: "Maintenance", name: "Maintenance" },
      { id: "At Capacity", name: "At Capacity" },
      { id: "Offline", name: "Offline" },
    ], editingWh.status || "Operational");

    const saveWh = button("Save warehouse", "btn-sm btn-ok", () => {
      const cap = Number.parseInt(eCap.value, 10);
      if (!eName.value.trim() || !Number.isSafeInteger(cap) || cap < 1) {
        feedback.textContent = "Warehouse name and valid positive capacity are required.";
        return;
      }
      editingWh.name = eName.value.trim();
      editingWh.location = eLoc.value.trim() || "Indore";
      editingWh.capacity = cap;
      editingWh.status = eStatus.value;
      state.editingWarehouseId = "";
      refresh(`Updated location ${editingWh.name}.`);
    });

    extra.push(el("div", "action-bar",
      el("div", "action-bar-head", el("strong", "", `Editing location: ${editingWh.id} (${editingWh.kind})`)),
      el("div", "action-bar-controls",
        field("Name", eName),
        field("Location", eLoc),
        field("Capacity", eCap),
        field("Status", eStatus),
        saveWh,
      ),
    ));
  }

  // Add new warehouse collapsible form
  const nId = el("input", ""); nId.id = "new-wh-id"; nId.placeholder = "e.g. dewas"; nId.required = true;
  const nName = el("input", ""); nName.id = "new-wh-name"; nName.placeholder = "Dewas Logistics Hub"; nName.required = true;
  const nLoc = el("input", ""); nLoc.id = "new-wh-loc"; nLoc.placeholder = "AB Road · Dewas";
  const nKind = selector("new-wh-kind", [
    { id: "warehouse", name: "Warehouse" },
    { id: "shop", name: "Shop" },
  ], "warehouse");
  const nCap = el("input", ""); nCap.id = "new-wh-cap"; nCap.type = "number"; nCap.min = "10"; nCap.value = "220";
  const nStat = selector("new-wh-stat", [
    { id: "Operational", name: "Operational" },
    { id: "Maintenance", name: "Maintenance" },
  ], "Operational");

  const addWhForm = el("form", "inline-add-form",
    field("ID", nId),
    field("Name", nName),
    field("Location", nLoc),
    field("Type", nKind),
    field("Capacity", nCap),
    field("Status", nStat),
    button("Add warehouse", "primary", null),
  );
  addWhForm.lastElementChild.type = "submit";
  addWhForm.addEventListener("submit", event => {
    event.preventDefault();
    const id = nId.value.trim().toLowerCase().replace(/[^a-z0-9_-]/g, "");
    const nameVal = nName.value.trim();
    const cap = Number.parseInt(nCap.value, 10) || 200;
    if (!id || !nameVal) {
      feedback.textContent = "Warehouse ID and name are required.";
      return;
    }
    if (state.warehouses.some(w => w.id === id)) {
      feedback.textContent = `Location ID "${id}" already exists.`;
      return;
    }
    state.warehouses.push({
      id,
      name: nameVal,
      kind: nKind.value,
      location: nLoc.value.trim() || "Indore Region",
      capacity: cap,
      status: nStat.value,
    });
    refresh(`Added ${nKind.value} "${nameVal}" (${id}).`);
  });

  return panel("Multi-warehouse & location capacity directory",
    ...extra,
    table(["ID & Name", "Location", "Capacity", "Current Inv", "Avail Cap", "Reserved", "Products", "Status", "Actions"],
      rows, "Multi-warehouse directory"),
    el("details", "sub-details", el("summary", "", "+ Add new warehouse or shop location"), addWhForm),
  );
}

/* ==================== SECTION 4: PRODUCT & STOCK MANAGEMENT ==================== */
function productInventorySection({ state, metrics, refresh, feedback }) {
  const search = el("input", "filter-input");
  search.id = "inv-search";
  search.type = "search";
  search.placeholder = "Search SKU, product, category...";
  search.value = state.inventorySearch || "";
  search.addEventListener("input", () => {
    state.inventorySearch = search.value;
    refresh("", search.id);
  });

  const healthFilter = selector("inv-health-filter", [
    { id: "all", name: "All stock states" },
    { id: "in_stock", name: "In stock (Green)" },
    { id: "low_stock", name: "Low stock (Orange)" },
    { id: "out_of_stock", name: "Out of stock (Red)" },
    { id: "reserved", name: "Has reserved (Blue)" },
    { id: "in_transit", name: "Has in transit (Purple)" },
    { id: "damaged", name: "Has damaged" },
  ], state.inventoryHealthFilter || "all");
  healthFilter.addEventListener("change", () => {
    state.inventoryHealthFilter = healthFilter.value;
    refresh("", healthFilter.id);
  });

  const showArchBtn = button(
    state.showArchivedInventory ? "Hide archived" : "Show archived",
    state.showArchivedInventory ? "btn-sm btn-accent" : "btn-sm",
    () => {
      state.showArchivedInventory = !state.showArchivedInventory;
      refresh("");
    },
  );

  // Build full list (including archived if toggled)
  const pool = (state.inventory || [])
    .filter(item => {
      if (!state.showArchivedInventory && item.archived) return false;
      if (state.warehouseFilter !== "all" && state.warehouseFilter !== "network" && item.warehouseId !== state.warehouseFilter) {
        return false;
      }
      return true;
    })
    .map(item => resolveInventoryLine(item, state, metrics.reservations.shopAllocations));

  const query = (state.inventorySearch || "").trim().toLowerCase();
  const hFilter = state.inventoryHealthFilter || "all";

  const filtered = pool.filter(item => {
    if (query) {
      const hay = `${item.sku} ${item.name} ${item.category} ${locationName(state, item.warehouseId)}`.toLowerCase();
      if (!hay.includes(query)) return false;
    }
    if (hFilter === "damaged") return item.damaged > 0;
    if (hFilter === "reserved") return item.reserved > 0;
    if (hFilter === "in_transit") return item.inTransit > 0;
    if (hFilter !== "all" && item.health !== hFilter) return false;
    return true;
  });

  const selected = filtered.find(i => i.id === state.selectedInventoryId) || filtered[0];
  if (selected) state.selectedInventoryId = selected.id;

  const rows = filtered.map(item => {
    const isSel = selected && item.id === selected.id;
    const whLabel = locationName(state, item.warehouseId);

    const actions = [
      button(isSel ? "Selected" : "Adjust", isSel ? "btn-sm btn-accent" : "btn-sm", () => {
        state.selectedInventoryId = item.id;
        refresh("");
      }),
      button("Edit", "btn-sm", () => {
        state.editingProductId = state.editingProductId === item.id ? "" : item.id;
        refresh("");
      }),
      button("History", "btn-sm", () => {
        state.historyInventoryId = state.historyInventoryId === item.id ? "" : item.id;
        refresh("");
      }),
      button("Transfer", "btn-sm", () => {
        state.trfFrom = item.warehouseId;
        state.trfSku = item.sku;
        refresh(`Transfer form pre-filled for ${item.sku} from ${whLabel}.`, "trf-qty");
      }),
      button(item.archived ? "Restore" : "Archive", "btn-sm btn-danger", () => {
        const raw = state.inventory.find(x => x.id === item.id);
        if (!raw) return;
        raw.archived = !raw.archived;
        raw.lastUpdated = new Date().toISOString();
        appendMovement(state, {
          inventoryId: raw.id,
          sku: raw.sku,
          productName: raw.name,
          warehouseId: raw.warehouseId,
          type: raw.archived ? "Archived" : "Restored",
          delta: 0,
          balanceAfter: raw.openingStock,
          referenceId: "CATALOG",
          note: raw.archived ? "Archived product (history preserved)" : "Restored product to active catalog",
        });
        refresh(`${raw.sku} at ${whLabel} ${raw.archived ? "archived (movement history preserved)" : "restored"}.`);
      }),
    ];

    return el("tr", isSel ? "selected-row" : "",
      el("td", "", el("div", "product-cell", productThumb(item.category), el("div", "", el("strong", "", item.name), el("span", "block-muted", item.id)))),
      el("td", "code", item.sku),
      el("td", "", item.category || "Cables"),
      el("td", "", whLabel),
      el("td", "number", String(item.totalPhysical)),
      el("td", "number available", String(item.available)),
      el("td", "number", String(item.reserved)),
      el("td", "number", String(item.damaged)),
      el("td", "number", String(item.reorderLevel)),
      el("td", "number", money.format(item.unitPrice || 299)),
      el("td", "", stockStatusBadges(item)),
      el("td", "small-text", when(item.lastUpdated)),
      el("td", "actions-cell", ...actions),
    );
  });

  const actionBars = [];

  // Stock adjustment bar for selected product
  if (selected && !selected.archived) {
    const rawItem = state.inventory.find(i => i.id === selected.id);
    const whObj = (state.warehouses || []).find(w => w.id === selected.warehouseId);
    const whSummary = metrics.warehouseSummaries.find(w => w.id === selected.warehouseId);
    const whLabel = whObj?.name || selected.warehouseId;

    const qtyInput = el("input", "mini-input-wide");
    qtyInput.id = "inv-adjust-qty";
    qtyInput.type = "number";
    qtyInput.value = "5";

    const noteInput = el("input", "");
    noteInput.id = "inv-adjust-note";
    noteInput.placeholder = "Reason / ref note (optional)";

    const parsePositive = () => {
      const val = Number.parseInt(qtyInput.value, 10);
      if (!Number.isSafeInteger(val) || val < 1) {
        feedback.textContent = "Enter a whole quantity of 1 or more.";
        return null;
      }
      return val;
    };

    const receiveBtn = button("Receive stock (+)", "btn-sm btn-ok", () => {
      const q = parsePositive();
      if (!q) return;
      if (whSummary && q > whSummary.availableCapacity) {
        feedback.textContent = `Exceeds ${whLabel} storage capacity (${whSummary.availableCapacity} remaining).`;
        return;
      }
      rawItem.openingStock += q;
      rawItem.lastUpdated = new Date().toISOString();
      appendMovement(state, {
        inventoryId: rawItem.id,
        sku: rawItem.sku,
        productName: rawItem.name,
        warehouseId: rawItem.warehouseId,
        type: "Receive",
        delta: q,
        balanceAfter: rawItem.openingStock,
        referenceId: "RCV",
        note: noteInput.value.trim() || "Stock received at warehouse",
      });
      refresh(`Received +${q} units of ${rawItem.sku} at ${whLabel}.`);
    });

    const adjustMinusBtn = button("Adjust (-)", "btn-sm", () => {
      const q = parsePositive();
      if (!q) return;
      if (q > selected.available) {
        feedback.textContent = `Invalid transaction: only ${selected.available} available units (cannot create negative available stock).`;
        return;
      }
      rawItem.openingStock -= q;
      rawItem.lastUpdated = new Date().toISOString();
      appendMovement(state, {
        inventoryId: rawItem.id,
        sku: rawItem.sku,
        productName: rawItem.name,
        warehouseId: rawItem.warehouseId,
        type: "Adjust (-)",
        delta: -q,
        balanceAfter: rawItem.openingStock,
        referenceId: "ADJ",
        note: noteInput.value.trim() || "Cycle count stock reduction",
      });
      refresh(`Adjusted -${q} units of ${rawItem.sku} at ${whLabel}.`);
    });

    const reserveBtn = button("Reserve", "btn-sm btn-accent", () => {
      const q = parsePositive();
      if (!q) return;
      if (q > selected.available) {
        feedback.textContent = `Cannot reserve ${q}: only ${selected.available} available units.`;
        return;
      }
      rawItem.manualReserved = (rawItem.manualReserved || 0) + q;
      rawItem.lastUpdated = new Date().toISOString();
      appendMovement(state, {
        inventoryId: rawItem.id,
        sku: rawItem.sku,
        productName: rawItem.name,
        warehouseId: rawItem.warehouseId,
        type: "Reserve",
        delta: q,
        balanceAfter: rawItem.openingStock,
        referenceId: "HOLD",
        note: noteInput.value.trim() || "Manual stock reservation",
      });
      refresh(`Reserved ${q} units of ${rawItem.sku} at ${whLabel}.`);
    });

    const releaseBtn = button("Release reserved", "btn-sm", () => {
      const q = parsePositive();
      if (!q) return;
      const manual = rawItem.manualReserved || 0;
      if (manual === 0) {
        feedback.textContent = "No manual reservations to release (order reservations are managed by order lifecycle).";
        return;
      }
      const delta = Math.min(q, manual);
      rawItem.manualReserved = manual - delta;
      rawItem.lastUpdated = new Date().toISOString();
      appendMovement(state, {
        inventoryId: rawItem.id,
        sku: rawItem.sku,
        productName: rawItem.name,
        warehouseId: rawItem.warehouseId,
        type: "Release",
        delta: -delta,
        balanceAfter: rawItem.openingStock,
        referenceId: "REL",
        note: noteInput.value.trim() || "Released manual hold back to available",
      });
      refresh(`Released ${delta} reserved units back to available.`);
    });
    releaseBtn.disabled = (rawItem.manualReserved || 0) === 0;

    const damageBtn = button("Mark damaged", "btn-sm btn-danger", () => {
      const q = parsePositive();
      if (!q) return;
      if (q > selected.available) {
        feedback.textContent = `Cannot mark ${q} damaged: only ${selected.available} available units.`;
        return;
      }
      rawItem.openingStock -= q;
      rawItem.damaged = (rawItem.damaged || 0) + q;
      rawItem.lastUpdated = new Date().toISOString();
      appendMovement(state, {
        inventoryId: rawItem.id,
        sku: rawItem.sku,
        productName: rawItem.name,
        warehouseId: rawItem.warehouseId,
        type: "Mark Damaged",
        delta: -q,
        balanceAfter: rawItem.openingStock,
        referenceId: "DMG",
        note: noteInput.value.trim() || "Inspection damage quarantine",
      });
      refresh(`Marked ${q} units of ${rawItem.sku} as damaged at ${whLabel}.`);
    });

    const repairBtn = button("Repair damaged", "btn-sm", () => {
      const q = parsePositive();
      if (!q) return;
      const dmg = rawItem.damaged || 0;
      if (dmg === 0) {
        feedback.textContent = "No damaged units on this line.";
        return;
      }
      const delta = Math.min(q, dmg);
      rawItem.damaged = dmg - delta;
      rawItem.openingStock += delta;
      rawItem.lastUpdated = new Date().toISOString();
      appendMovement(state, {
        inventoryId: rawItem.id,
        sku: rawItem.sku,
        productName: rawItem.name,
        warehouseId: rawItem.warehouseId,
        type: "Repair",
        delta,
        balanceAfter: rawItem.openingStock,
        referenceId: "REP",
        note: noteInput.value.trim() || "Repaired / restocked to available",
      });
      refresh(`Repaired ${delta} damaged units back to available stock.`);
    });
    repairBtn.disabled = (rawItem.damaged || 0) === 0;

    actionBars.push(el("div", "action-bar",
      el("div", "action-bar-head",
        el("strong", "", `Stock actions: ${selected.sku} · ${selected.name} (${whLabel})`),
        el("span", "muted small-text",
          `Available ${selected.available} · Manual hold ${selected.manualReserved} · Order/Transfer resv ${selected.orderReserved + selected.preparingReserved} · Damaged ${selected.damaged}`),
      ),
      el("div", "action-bar-controls",
        field("Qty", qtyInput),
        field("Note", noteInput),
        receiveBtn,
        adjustMinusBtn,
        reserveBtn,
        releaseBtn,
        damageBtn,
        repairBtn,
      ),
    ));
  }

  // Edit product metadata drawer
  const editRaw = (state.inventory || []).find(i => i.id === state.editingProductId);
  if (editRaw) {
    const pName = el("input", ""); pName.id = "ep-name"; pName.value = editRaw.name;
    const pCat = selector("ep-cat", [
      { id: "Cables", name: "Cables" },
      { id: "Power", name: "Power" },
      { id: "Adapters", name: "Adapters" },
      { id: "Accessories", name: "Accessories" },
    ], editRaw.category || "Cables");
    const pReorder = el("input", ""); pReorder.id = "ep-reorder"; pReorder.type = "number"; pReorder.min = "0"; pReorder.value = String(editRaw.reorderLevel ?? 8);
    const pPrice = el("input", ""); pPrice.id = "ep-price"; pPrice.type = "number"; pPrice.min = "0"; pPrice.value = String(editRaw.unitPrice ?? 299);

    actionBars.push(el("div", "action-bar",
      el("div", "action-bar-head", el("strong", "", `Edit product info: ${editRaw.sku} (${locationName(state, editRaw.warehouseId)})`)),
      el("div", "action-bar-controls",
        field("Product name", pName),
        field("Category", pCat),
        field("Reorder level", pReorder),
        field("Unit price (INR)", pPrice),
        button("Save product", "btn-sm btn-ok", () => {
          const rp = Number.parseInt(pReorder.value, 10);
          const pr = Number.parseInt(pPrice.value, 10);
          if (!pName.value.trim() || rp < 0 || pr < 0) {
            feedback.textContent = "Enter valid product name, reorder level, and unit price.";
            return;
          }
          editRaw.name = pName.value.trim();
          editRaw.category = pCat.value;
          editRaw.reorderLevel = rp;
          editRaw.unitPrice = pr;
          editRaw.lastUpdated = new Date().toISOString();
          state.editingProductId = "";
          refresh(`Updated product details for ${editRaw.sku}.`);
        }),
        button("Cancel", "btn-sm", () => { state.editingProductId = ""; refresh(""); }),
      ),
    ));
  }

  // Movement history viewer (works for active and archived products!)
  const histTarget = (state.inventory || []).find(i => i.id === state.historyInventoryId);
  if (histTarget) {
    const movs = (state.movements || []).filter(m => m.inventoryId === histTarget.id || (m.sku === histTarget.sku && m.warehouseId === histTarget.warehouseId));
    const movRows = movs.map(m => el("tr", "",
      el("td", "small-text", when(m.timestamp)),
      el("td", "code", m.id),
      el("td", "", m.type),
      el("td", "number", (m.delta > 0 ? "+" : "") + String(m.delta)),
      el("td", "number", String(m.balanceAfter)),
      el("td", "code", m.referenceId || "—"),
      el("td", "", m.note || "—"),
    ));
    actionBars.push(el("div", "action-bar",
      el("div", "action-bar-head",
        el("strong", "", `Movement history: ${histTarget.sku} · ${histTarget.name} (${locationName(state, histTarget.warehouseId)})`),
        button("Close history", "btn-sm", () => { state.historyInventoryId = ""; refresh(""); }),
      ),
      movRows.length
        ? table(["Time", "Log ID", "Movement", "Delta", "Balance", "Ref", "Notes"], movRows, "Product movement history")
        : el("p", "empty", "No movement records logged yet."),
    ));
  }

  // Add new product form
  const nSku = el("input", ""); nSku.id = "np-sku"; nSku.placeholder = "PWR-10K"; nSku.required = true;
  const nName = el("input", ""); nName.id = "np-name"; nName.placeholder = "10000mAh Power Bank"; nName.required = true;
  const nCat = selector("np-cat", [
    { id: "Cables", name: "Cables" },
    { id: "Power", name: "Power" },
    { id: "Adapters", name: "Adapters" },
    { id: "Accessories", name: "Accessories" },
  ], "Power");
  const nWh = selector("np-wh", (state.warehouses || []).map(w => ({ id: w.id, name: w.name })), "depot");
  const nQty = el("input", ""); nQty.id = "np-qty"; nQty.type = "number"; nQty.min = "0"; nQty.value = "15";
  const nRp = el("input", ""); nRp.id = "np-rp"; nRp.type = "number"; nRp.min = "0"; nRp.value = "6";
  const nPrice = el("input", ""); nPrice.id = "np-price"; nPrice.type = "number"; nPrice.min = "0"; nPrice.value = "999";

  const addProdForm = el("form", "inline-add-form",
    field("SKU", nSku),
    field("Product name", nName),
    field("Category", nCat),
    field("Location", nWh),
    field("Opening qty", nQty),
    field("Reorder level", nRp),
    field("Unit price", nPrice),
    button("Add product", "primary", null),
  );
  addProdForm.lastElementChild.type = "submit";
  addProdForm.addEventListener("submit", event => {
    event.preventDefault();
    const skuCode = nSku.value.trim().toUpperCase();
    const prodName = nName.value.trim();
    const qty = Number.parseInt(nQty.value, 10) || 0;
    const rp = Number.parseInt(nRp.value, 10) || 0;
    const price = Number.parseInt(nPrice.value, 10) || 0;
    if (!skuCode || !prodName || qty < 0 || rp < 0 || price < 0) {
      feedback.textContent = "Provide valid SKU, name, and non-negative quantities/prices.";
      return;
    }
    const existing = state.inventory.find(i => !i.archived && i.sku === skuCode && i.warehouseId === nWh.value);
    if (existing) {
      feedback.textContent = `${skuCode} already exists at ${locationName(state, nWh.value)}. Use Receive stock instead.`;
      return;
    }
    const id = "INV-" + String(state.inventory.length + 1).padStart(2, "0");
    const newItem = {
      id,
      sku: skuCode,
      name: prodName,
      category: nCat.value,
      warehouseId: nWh.value,
      openingStock: qty,
      manualReserved: 0,
      damaged: 0,
      reorderLevel: rp,
      unitPrice: price,
      archived: false,
      lastUpdated: new Date().toISOString(),
      isScenarioPrimary: false,
    };
    state.inventory.push(newItem);
    appendMovement(state, {
      inventoryId: id,
      sku: skuCode,
      productName: prodName,
      warehouseId: nWh.value,
      type: "Product Added",
      delta: qty,
      balanceAfter: qty,
      referenceId: "NEW",
      note: "Added new SKU to catalog",
    });
    state.selectedInventoryId = id;
    refresh(`Added ${skuCode} (${prodName}) to ${locationName(state, nWh.value)}.`);
  });

  return panel("Product & stock management",
    el("div", "filter-bar",
      field("Search", search),
      field("Stock filter", healthFilter),
      showArchBtn,
      el("span", "muted small-text", `Showing ${filtered.length} product line(s)`),
    ),
    ...actionBars,
    filtered.length
      ? table(
        ["Product", "SKU", "Category", "Location", "Physical", "Available", "Reserved", "Damaged", "Reorder", "Price", "Status", "Last Updated", "Actions"],
        rows,
        "Product and stock management",
      )
      : el("p", "empty", "No product inventory matches your filters."),
    el("details", "sub-details", el("summary", "", "+ Add new product to inventory"), addProdForm),
  );
}

/* ==================== SECTION 6: SMART TRANSFER & MANUAL DISPATCH ==================== */
function manualDispatchQuickForm({ scenario, state, name, board, refresh, feedback }, quotes) {
  const quote = quotes.find(item => item.id === state.quote) ?? quotes[0];
  state.quote = quote.id;
  if (!quote.destinations.includes(state.destination)) state.destination = quote.destinations[0];

  const route = selector("route", quotes.map(item => ({
    id: item.id,
    name: `${name(item.source)} · ${item.id} (${item.kind})`,
  })), quote.id);
  const destination = selector("destination", quote.destinations.map(id => ({ id, name: name(id) })), state.destination);
  route.addEventListener("change", () => { state.quote = route.value; refresh("", route.id); });
  destination.addEventListener("change", () => { state.destination = destination.value; refresh("", destination.id); });

  const limit = dispatchLimit(scenario, state.dispatches, quote);
  const units = el("input", "");
  units.id = "dispatch-units";
  units.type = "number";
  units.min = "1";
  units.max = String(limit);
  units.step = "1";
  units.required = true;
  units.disabled = limit === 0;

  const submit = button("Record dispatch", "primary");
  submit.id = "dispatch-submit";
  submit.type = "submit";
  submit.disabled = limit === 0;

  const atRiskForShop = board.filter(order => order.location === destination.value && order.atRisk);
  const targetHint = atRiskForShop.length
    ? `At-risk at ${name(destination.value)}: ${atRiskForShop.map(o => `${o.id} (short ${o.units - o.available})`).join(", ")}`
    : `All pickups at ${name(destination.value)} are currently covered.`;

  const form = el("form", "dispatch-form",
    el("div", "form-fields",
      field("Route", route),
      field("Receiving shop", destination),
      field("Units", units),
    ),
    el("p", "muted", `ETA ${when(quote.eta)} · ${money.format(quote.costPerUnit)} / unit · ${limit ? "Up to " + limit + " units" : "No units available"}`),
    el("p", "hint-text", targetHint),
    submit,
  );

  form.addEventListener("submit", event => {
    event.preventDefault();
    try {
      const item = recordDispatch(scenario, state.dispatches, quote, destination.value, units.valueAsNumber, {
        status: "approved",
        targetOrderId: atRiskForShop[0]?.id || "",
        relatedOrders: atRiskForShop.map(o => o.id),
      });
      transitionTransferStatus(state, item, "dispatched");
      state.dispatches.push(item);
      refresh(`${item.id} (${item.transferId}) dispatched · ${item.units} units to ${name(item.location)}.`,
        dispatchLimit(scenario, state.dispatches, quote) ? units.id : route.id);
    } catch (error) {
      feedback.textContent = error.message;
    }
  });

  return form;
}

function smartTransferSection({ scenario, state, metrics, refresh, feedback }) {
  const warehouseLocs = (state.warehouses || []).filter(w => w.kind === "warehouse" && w.status === "Operational");
  const allDestLocs = (state.warehouses || []).filter(w => w.status === "Operational");
  const skuOptions = [...new Map((state.inventory || []).filter(i => !i.archived).map(i => [i.sku, { id: i.sku, name: `${i.sku} · ${i.name}` }])).values()];

  const fromId = state.trfFrom || warehouseLocs[0]?.id || "depot";
  const toId = state.trfTo || "rau";
  const skuId = state.trfSku || "USB-C-1M";
  const methodId = state.trfMethod || TRANSPORT_METHODS[0].id;

  const fromSelect = selector("trf-from", warehouseLocs.map(w => ({ id: w.id, name: w.name })), fromId);
  const toSelect = selector("trf-to", allDestLocs.map(w => ({ id: w.id, name: `${w.name} (${w.kind})` })), toId);
  const skuSelect = selector("trf-sku", skuOptions, skuId);
  const methodSelect = selector("trf-method", TRANSPORT_METHODS.map(m => ({ id: m.id, name: `${m.name} · ₹${m.costPerUnit}/u` })), methodId);

  const sourceLine = metrics.resolvedAll.find(i => i.warehouseId === fromSelect.value && i.sku === skuSelect.value);
  const availAtSource = sourceLine ? sourceLine.available : 0;
  const methodObj = TRANSPORT_METHODS.find(m => m.id === methodSelect.value) || TRANSPORT_METHODS[0];
  const remainingBudget = metrics.kpis.remainingTransportationBudget;

  const qtyInput = el("input", "");
  qtyInput.id = "trf-qty";
  qtyInput.type = "number";
  qtyInput.min = "1";
  qtyInput.max = String(Math.max(1, availAtSource));
  qtyInput.value = availAtSource > 0 ? String(Math.min(6, availAtSource)) : "0";

  const etaInput = el("input", "");
  etaInput.id = "trf-eta";
  etaInput.type = "datetime-local";
  etaInput.value = state.trfEta || (scenario.start + "T14:00");

  const costInput = el("input", "");
  costInput.id = "trf-cost";
  costInput.type = "number";
  costInput.min = "0";
  costInput.value = String((Number.parseInt(qtyInput.value, 10) || 0) * methodObj.costPerUnit);

  qtyInput.addEventListener("input", () => {
    const q = Number.parseInt(qtyInput.value, 10) || 0;
    costInput.value = String(q * methodObj.costPerUnit);
  });

  fromSelect.addEventListener("change", () => { state.trfFrom = fromSelect.value; refresh("", fromSelect.id); });
  toSelect.addEventListener("change", () => { state.trfTo = toSelect.value; refresh("", toSelect.id); });
  skuSelect.addEventListener("change", () => { state.trfSku = skuSelect.value; refresh("", skuSelect.id); });
  methodSelect.addEventListener("change", () => { state.trfMethod = methodSelect.value; refresh("", methodSelect.id); });

  const prioritySelect = selector("trf-priority", [
    { id: "Low", name: "Low" },
    { id: "Normal", name: "Normal" },
    { id: "High", name: "High" },
    { id: "Urgent", name: "Urgent" },
  ], "High");

  const initStageSelect = selector("trf-stage", [
    { id: "requested", name: "Requested (plan)" },
    { id: "approved", name: "Approved" },
    { id: "preparing", name: "Preparing (reserve source)" },
  ], "requested");

  // Related customer orders for destination
  const destOrders = (state.orders || []).filter(o => o.status !== "cancelled" && o.status !== "fulfilled" && o.location === toSelect.value);
  const orderTags = destOrders.map(o => {
    const cb = el("input", "");
    cb.type = "checkbox";
    cb.value = o.id;
    cb.checked = metrics.recovery.stillAtRiskOrders.some(r => r.id === o.id);
    return el("label", "check-chip", cb, el("span", "", o.id));
  });

  const notesInput = el("input", "");
  notesInput.id = "trf-notes";
  notesInput.placeholder = "Driver instructions, packaging notes...";

  const driverInput = el("input", "");
  driverInput.id = "trf-driver";
  driverInput.value = "Sunil Parmar";

  const vehicleInput = el("input", "");
  vehicleInput.id = "trf-vehicle";
  vehicleInput.value = "MP-09-TR-8821 · Eicher Pro";

  const submitBtn = button("Create smart stock transfer", "primary");
  submitBtn.type = "submit";
  submitBtn.disabled = availAtSource <= 0 || fromSelect.value === toSelect.value;

  const form = el("form", "dispatch-form",
    el("div", "form-fields form-fields-wide",
      field("Source warehouse", fromSelect),
      field("Destination", toSelect),
      field("Product (SKU)", skuSelect),
      field("Available at source", el("div", "readonly-pill number", `${availAtSource} units`)),
      field("Transfer quantity", qtyInput),
      field("Transport method", methodSelect),
      field("Estimated arrival", etaInput),
      field("Estimated cost (INR)", costInput),
      field("Transfer priority", prioritySelect),
      field("Initial stage", initStageSelect),
      field("Driver / Staff", driverInput),
      field("Vehicle details", vehicleInput),
    ),
    el("div", "field full-width",
      el("label", "", "Related customer orders"),
      orderTags.length ? el("div", "check-group", ...orderTags) : el("span", "muted small-text", "No active orders at selected destination (inter-warehouse replenishment)."),
    ),
    field("Additional notes", notesInput),
    el("p", "muted", fromSelect.value === toSelect.value
      ? "Source and destination must be different locations."
      : `Remaining transportation budget: ${money.format(remainingBudget)} · Method capacity: ${methodObj.capacity} units`),
    submitBtn,
  );

  form.addEventListener("submit", event => {
    event.preventDefault();
    const qty = Number.parseInt(qtyInput.value, 10);
    const cost = Number.parseInt(costInput.value, 10) || 0;
    if (fromSelect.value === toSelect.value) {
      feedback.textContent = "Source and destination locations must be different.";
      return;
    }
    if (!Number.isSafeInteger(qty) || qty < 1 || qty > availAtSource) {
      feedback.textContent = `Enter a transfer quantity from 1 to ${availAtSource} available units.`;
      return;
    }
    if (cost > remainingBudget) {
      feedback.textContent = `Estimated cost (${money.format(cost)}) exceeds remaining transportation budget (${money.format(remainingBudget)}).`;
      return;
    }
    if (!etaInput.value) {
      feedback.textContent = "Estimated delivery date and time is required.";
      return;
    }

    const relatedOrders = orderTags
      .map(lbl => lbl.querySelector("input"))
      .filter(cb => cb?.checked)
      .map(cb => cb.value);

    const nextNum = state.dispatches.length + 1;
    const transfer = {
      id: "TX-" + String(nextNum).padStart(3, "0"),
      transferId: "TRF-" + String(nextNum).padStart(3, "0"),
      dispatchId: "DSP-" + String(nextNum).padStart(3, "0"),
      quote: methodObj.id === "van" && fromSelect.value === "depot" ? "Q-17" : "",
      kind: methodObj.name,
      source: fromSelect.value,
      location: toSelect.value,
      skuId: skuSelect.value,
      units: qty,
      eta: etaInput.value,
      cost,
      status: initStageSelect.value,
      damagedUnits: 0,
      relatedOrders,
      targetOrderId: relatedOrders[0] || "",
      driver: driverInput.value.trim() || "Sunil Parmar",
      vehicle: vehicleInput.value.trim() || "MP-09-TR-8821",
      method: methodObj.name,
      priority: prioritySelect.value,
      note: notesInput.value.trim(),
      sourceDeducted: false,
      destinationCredited: false,
      dispatchTime: "",
      actualArrival: "",
      createdAt: new Date().toISOString(),
    };

    state.dispatches.push(transfer);
    refresh(`Created ${transfer.transferId} (${qty} × ${skuSelect.value}) in "${transfer.status}" stage.`);
  });

  return panel("Smart stock transfer builder", form);
}

/* ==================== SECTION 8: DISPATCH MANAGEMENT & PRINT SLIP ==================== */
function dispatchManagementSection({ state, name, refresh, feedback }) {
  const scoped = (state.dispatches || []).filter(item => {
    if (state.warehouseFilter === "all" || state.warehouseFilter === "network") return true;
    return item.source === state.warehouseFilter || item.location === state.warehouseFilter;
  });

  const rows = scoped.map(item => {
    const status = item.status || "requested";
    const allowed = VALID_TRANSITIONS[status] || [];
    const controls = [];

    const tryMove = (target, label, style) => button(label, style, () => {
      try {
        transitionTransferStatus(state, item, target);
        refresh(`${item.transferId || item.id} moved to "${target.replace("_", " ")}".`);
      } catch (err) {
        feedback.textContent = err.message;
      }
    });

    if (allowed.includes("approved")) controls.push(tryMove("approved", "Approve", "btn-sm btn-accent"));
    if (allowed.includes("preparing")) controls.push(tryMove("preparing", "Prepare", "btn-sm"));
    if (allowed.includes("dispatched")) controls.push(tryMove("dispatched", "Dispatch", "btn-sm btn-accent"));
    if (allowed.includes("in_transit")) controls.push(tryMove("in_transit", "In transit", "btn-sm"));
    if (allowed.includes("delivered")) controls.push(tryMove("delivered", "Mark delivered", "btn-sm btn-ok"));
    if (allowed.includes("received")) {
      controls.push(button("Confirm receipt", "btn-sm btn-ok", () => {
        state.confirmReceiptId = item.id;
        refresh("");
      }));
    }
    if (allowed.includes("cancelled")) controls.push(tryMove("cancelled", "Cancel", "btn-sm btn-danger"));

    controls.push(button("Print slip", "btn-sm", () => {
      state.printDispatchId = state.printDispatchId === item.id ? "" : item.id;
      refresh("");
    }));

    const relOrders = (item.relatedOrders?.length ? item.relatedOrders : (item.targetOrderId ? [item.targetOrderId] : [])).join(", ") || "—";

    return el("tr", "",
      el("td", "code", item.dispatchId || item.id),
      el("td", "code", item.transferId || item.id),
      el("td", "", locationName(state, item.source, name)),
      el("td", "", locationName(state, item.location, name)),
      el("td", "", `${item.skuId || "USB-C-1M"} × ${item.units}`),
      el("td", "", item.driver || "Rajesh Verma"),
      el("td", "small-text", item.vehicle || "MP-09-CG-4412"),
      el("td", "small-text", when(item.dispatchTime)),
      el("td", "small-text", when(item.eta)),
      el("td", "small-text", when(item.actualArrival)),
      el("td", "number", money.format(item.cost || 0)),
      el("td", "", transferStatusBadge(status)),
      el("td", "code", relOrders),
      el("td", "actions-cell", ...controls),
    );
  });

  const drawers = [];

  // Digital Delivery Confirmation drawer
  const confirmTarget = (state.dispatches || []).find(d => d.id === state.confirmReceiptId);
  if (confirmTarget && confirmTarget.status === "delivered") {
    const recName = el("input", ""); recName.id = "rcpt-name"; recName.value = "Shop Receiving Manager";
    const dmgQty = el("input", "mini-input-wide"); dmgQty.id = "rcpt-dmg"; dmgQty.type = "number"; dmgQty.min = "0"; dmgQty.max = String(confirmTarget.units); dmgQty.value = "0";
    const rcptNote = el("input", ""); rcptNote.id = "rcpt-note"; rcptNote.placeholder = "Condition / seal check notes";

    drawers.push(el("div", "action-bar",
      el("div", "action-bar-head",
        el("strong", "", `Digital delivery confirmation: ${confirmTarget.dispatchId || confirmTarget.id} (${confirmTarget.units} × ${confirmTarget.skuId || "USB-C-1M"})`),
        button("Close", "btn-sm", () => { state.confirmReceiptId = ""; refresh(""); }),
      ),
      el("div", "action-bar-controls",
        field("Receiver name", recName),
        field("Damaged units", dmgQty),
        field("Inspection notes", rcptNote),
        button("Sign & confirm receipt", "btn-sm btn-ok", () => {
          try {
            transitionTransferStatus(state, confirmTarget, "received", {
              receiverName: recName.value,
              damagedUnits: dmgQty.value,
              receiptNotes: rcptNote.value,
            });
            state.confirmReceiptId = "";
            refresh(`Confirmed receipt of ${confirmTarget.transferId || confirmTarget.id}; destination inventory updated.`);
          } catch (err) {
            feedback.textContent = err.message;
          }
        }),
      ),
    ));
  }

  // Printable Dispatch Slip drawer
  const printTarget = (state.dispatches || []).find(d => d.id === state.printDispatchId);
  if (printTarget) {
    drawers.push(el("div", "print-slip",
      el("div", "print-slip-head",
        el("div", "",
          el("h3", "", `DISPATCH SLIP · ${printTarget.dispatchId || printTarget.id}`),
          el("p", "small-text muted", `Transfer Ref: ${printTarget.transferId || printTarget.id} · Priority: ${printTarget.priority || "High"} · Status: ${printTarget.status}`),
        ),
        el("div", "button-row no-print",
          button("Print slip", "primary", () => window.print()),
          button("Close", "btn-sm", () => { state.printDispatchId = ""; refresh(""); }),
        ),
      ),
      el("div", "slip-grid",
        el("div", "", el("strong", "", "From: "), el("span", "", locationName(state, printTarget.source, name))),
        el("div", "", el("strong", "", "To: "), el("span", "", locationName(state, printTarget.location, name))),
        el("div", "", el("strong", "", "Product & Qty: "), el("span", "number", `${printTarget.skuId || "USB-C-1M"} × ${printTarget.units} units`)),
        el("div", "", el("strong", "", "Driver / Staff: "), el("span", "", printTarget.driver || "Rajesh Verma")),
        el("div", "", el("strong", "", "Vehicle: "), el("span", "", printTarget.vehicle || "MP-09-CG-4412")),
        el("div", "", el("strong", "", "ETA / Actual: "), el("span", "", `${when(printTarget.eta)} / ${when(printTarget.actualArrival)}`)),
        el("div", "", el("strong", "", "Transport Cost: "), el("span", "number", money.format(printTarget.cost || 0))),
        el("div", "", el("strong", "", "Related Orders: "), el("span", "code", (printTarget.relatedOrders || []).join(", ") || "—")),
        ...(printTarget.receiverName ? [el("div", "", el("strong", "", "Digital Receipt Sign-off: "), el("span", "", `${printTarget.receiverName} at ${when(printTarget.receivedAt)}`))] : []),
      ),
    ));
  }

  return panel("Dispatch management & delivery confirmations",
    ...drawers,
    rows.length
      ? table(
        ["Dispatch ID", "Transfer ID", "Source", "Destination", "Product & Qty", "Driver", "Vehicle", "Dispatched", "ETA", "Actual Arrival", "Cost", "Status", "Orders", "Actions"],
        rows,
        "Dispatch management table",
      )
      : el("p", "empty", "No transfers or dispatches recorded yet. Use Manual dispatch or Smart stock transfer above."),
  );
}

/* ==================== MAIN WAREHOUSE WORKSPACE ==================== */
export function warehouseView({ scenario, state, warehouses, board, name, refresh, feedback }) {
  const effective = effectiveScenario(scenario, state);
  const filter = state.warehouseFilter || "all";
  const metrics = computeWarehouseMetrics(scenario, state, filter);

  const scopeSelector = selector("warehouse-scope", [
    { id: "all", name: "All warehouses" },
    { id: "network", name: "All network locations (incl. shops)" },
    ...(state.warehouses || []).map(w => ({ id: w.id, name: `${w.name} (${w.kind})` })),
  ], filter);
  scopeSelector.addEventListener("change", () => {
    state.warehouseFilter = scopeSelector.value;
    refresh("", scopeSelector.id);
  });

  const stockRows = warehouses.map(warehouse => {
    const liveWh = effective.locations.find(l => l.id === warehouse.id) || warehouse;
    const used = dispatchedUnits(state.dispatches, "source", warehouse.id);
    const invLine = metrics.resolvedAll.find(i => i.warehouseId === warehouse.id && i.sku === "USB-C-1M");
    return el("tr", "",
      el("td", "", warehouse.name),
      el("td", "number", String(invLine ? invLine.openingStock : liveWh.stock)),
      el("td", "number", String(used)),
      el("td", "number available", String(invLine ? invLine.available : Math.max(0, liveWh.stock - used))),
    );
  });

  const quotes = [
    ...effective.quotes.filter(q => warehouses.some(w => w.id === q.source) && q.destinations.length),
    ...effective.quotes.filter(q => !warehouses.some(w => w.id === q.source) && q.destinations.length),
  ];

  // Inbound restock shipments quick receive bar
  const pendingInbounds = (state.inboundShipments || []).filter(s => s.status === "in_transit");
  const inboundPanel = pendingInbounds.length
    ? [panel("Inbound supplier restocks (in transit)",
      table(["Shipment", "Product", "Destination", "Supplier", "Units", "ETA", "Action"],
        pendingInbounds.map(ship => el("tr", "",
          el("td", "code", ship.id),
          el("td", "", ship.name),
          el("td", "", locationName(state, ship.warehouseId, name)),
          el("td", "", ship.supplier),
          el("td", "number", String(ship.units)),
          el("td", "small-text", when(ship.eta)),
          el("td", "actions-cell", button("Receive delivery", "btn-sm btn-ok", () => {
            ship.status = "received";
            const line = state.inventory.find(i => !i.archived && i.sku === ship.skuId && i.warehouseId === ship.warehouseId);
            if (line) {
              line.openingStock += ship.units;
              line.lastUpdated = new Date().toISOString();
              appendMovement(state, {
                inventoryId: line.id,
                sku: line.sku,
                productName: line.name,
                warehouseId: line.warehouseId,
                type: "Inbound Receive",
                delta: ship.units,
                balanceAfter: line.openingStock,
                referenceId: ship.id,
                note: `Received from ${ship.supplier}`,
              });
            }
            refresh(`${ship.id} received: +${ship.units} units of ${ship.skuId} added to ${locationName(state, ship.warehouseId)}.`);
          })),
        )), "Inbound restocks"))]
    : [];

  const headingEl = el("div", "page-heading",
    el("div", "",
      el("h1", "", "Warehouse operations & dashboard"),
      el("p", "muted", `${effective.product} · ${money.format(metrics.kpis.remainingTransportationBudget)} budget remaining · ${state.cancelled ? "Supplier pause active" : "Supplier schedule normal"}`),
    ),
    el("div", "inline-field", field("Warehouse filter", scopeSelector)),
  );

  return [
    headingEl,
    kpiDashboardSection(metrics),
    chartsGridSection(metrics),
    recoveryRecommendationsSection({ scenario, state, refresh, feedback }),
    multiWarehouseSection({ state, metrics, refresh, feedback }),
    productInventorySection({ state, metrics, refresh, feedback }),
    el("div", "columns warehouse-columns",
      panel("Primary SKU route stock", table(["Warehouse", "Physical Good", "Dispatched", "Available"], stockRows, "Warehouse stock")),
      panel("Manual dispatch (quick recovery)", quotes.length
        ? manualDispatchQuickForm({ scenario: effective, state, name, board, refresh, feedback }, quotes)
        : el("p", "empty", "No warehouse routes available."))),
    smartTransferSection({ scenario: effective, state, metrics, refresh, feedback }),
    dispatchManagementSection({ state, name, refresh, feedback }),
    ...inboundPanel,
  ];
}
