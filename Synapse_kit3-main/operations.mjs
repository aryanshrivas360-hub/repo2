const dayMs = 86_400_000;

export const TRANSFER_STATUSES = [
  "requested",
  "approved",
  "preparing",
  "dispatched",
  "in_transit",
  "delivered",
  "received",
  "cancelled",
];

export const VALID_TRANSITIONS = {
  requested: ["approved", "cancelled"],
  approved: ["preparing", "dispatched", "cancelled"],
  preparing: ["dispatched", "cancelled"],
  dispatched: ["in_transit", "delivered", "cancelled"],
  in_transit: ["delivered", "cancelled"],
  delivered: ["received"],
  received: [],
  cancelled: [],
};

export const TRANSPORT_METHODS = [
  { id: "van", name: "Dedicated Van (Q-17)", costPerUnit: 20, transitHours: 4, capacity: 20 },
  { id: "truck", name: "Regional Truck (Standard)", costPerUnit: 15, transitHours: 8, capacity: 40 },
  { id: "express", name: "Express Courier (Urgent)", costPerUnit: 40, transitHours: 2, capacity: 24 },
];

/**
 * Determine whether a scheduled supplier delivery falls inside an active pause window.
 */
export function deliveryCancelled(delivery, scenario, cancelled) {
  if (!cancelled || delivery.supplier !== scenario.supplier || delivery.status !== "scheduled") return false;
  const start = Date.parse(scenario.start + "T00:00Z");
  const dispatch = Date.parse(delivery.dispatch.slice(0, 10) + "T00:00Z");
  const daysSinceStart = (dispatch - start) / dayMs;
  return daysSinceStart >= 0 && daysSinceStart < scenario.days;
}

/**
 * Filter dispatches/transfers that represent active, non-cancelled movements.
 */
export function activeDispatches(dispatches = []) {
  return dispatches.filter(item => item.status !== "cancelled");
}

/**
 * Filter transfers that have physically left or are legacy-active (excludes proposed-only stages).
 */
export function projectedArrivalsFilter(dispatches = []) {
  return dispatches.filter(item => {
    const s = item.status;
    return s !== "cancelled" && s !== "requested" && s !== "approved" && s !== "preparing";
  });
}

/**
 * Effective units arriving from a dispatch/transfer after subtracting transit damage.
 */
export function effectiveArrivalUnits(dispatch) {
  return Math.max(0, dispatch.units - (dispatch.damagedUnits || 0));
}

/**
 * Project pickup coverage across all locations in deadline order.
 */
export function pickupBoard(scenario, cancelled, dispatches = []) {
  const stock = new Map(scenario.locations.map(location => [location.id, location.stock]));
  const deliveries = scenario.deliveries.filter(delivery => !deliveryCancelled(delivery, scenario, cancelled));
  const validDispatches = projectedArrivalsFilter(dispatches).map(dispatch => ({
    ...dispatch,
    location: dispatch.location || dispatch.toLocation,
    units: effectiveArrivalUnits(dispatch),
  }));
  const arrivals = [...deliveries, ...validDispatches].sort((a, b) => a.eta.localeCompare(b.eta));
  const orders = [...scenario.orders]
    .filter(order => order.status !== "cancelled")
    .sort((a, b) => a.due.localeCompare(b.due) || a.id.localeCompare(b.id));
  let receipt = 0;

  return orders.map(order => {
    while (receipt < arrivals.length && arrivals[receipt].eta <= order.due) {
      const delivery = arrivals[receipt++];
      stock.set(delivery.location, (stock.get(delivery.location) ?? 0) + delivery.units);
    }
    const available = stock.get(order.location) ?? 0;
    if (order.status === "fulfilled") {
      stock.set(order.location, Math.max(0, available - order.units));
      return { ...order, atRisk: false, available };
    }
    const atRisk = available < order.units;
    if (!atRisk) stock.set(order.location, available - order.units);
    return { ...order, atRisk, available };
  });
}

/**
 * Collect sorted ISO dates covering the scenario window and all order deadlines.
 */
export function timelineDays(scenario, board) {
  const days = new Set(board.map(order => order.due.slice(0, 10)));
  const start = Date.parse(scenario.start + "T00:00Z");
  for (let offset = 0; offset < scenario.days; offset++) {
    days.add(new Date(start + offset * dayMs).toISOString().slice(0, 10));
  }
  return [...days].sort();
}

/**
 * Sum units dispatched across active dispatches matching a field value.
 */
export function dispatchedUnits(dispatches, field, id) {
  return activeDispatches(dispatches)
    .filter(dispatch => dispatch[field] === id)
    .reduce((total, dispatch) => total + dispatch.units, 0);
}

/**
 * Sum financial cost of committed/active dispatches (excluding requested/cancelled).
 */
export function dispatchSpend(dispatches) {
  return activeDispatches(dispatches)
    .filter(item => item.status !== "requested")
    .reduce((total, dispatch) => total + (dispatch.cost || 0), 0);
}

/**
 * Calculate maximum dispatchable units on a route given warehouse stock, quote capacity, and budget.
 */
export function dispatchLimit(scenario, dispatches, quote, extraSpend = 0) {
  const warehouse = scenario.locations.find(location => location.id === quote.source);
  const unDeductedUsed = activeDispatches(dispatches)
    .filter(d => d.source === quote.source && !d.sourceDeducted
      && d.status !== "preparing" && d.status !== "requested" && d.status !== "approved")
    .reduce((sum, d) => sum + d.units, 0);
  const stock = warehouse ? warehouse.stock - unDeductedUsed : Infinity;
  const capacity = quote.capacity - dispatchedUnits(dispatches, "quote", quote.id);
  const budget = scenario.budget - dispatchSpend(dispatches) - extraSpend;
  const affordable = quote.costPerUnit > 0 ? Math.floor(budget / quote.costPerUnit) : Infinity;
  return Math.max(0, Math.min(stock, capacity, affordable));
}

/**
 * Validate and create a new manual dispatch record (preserving backward compatibility).
 */
export function recordDispatch(scenario, dispatches, quote, location, units, options = {}) {
  if (!quote.destinations.includes(location)) throw new Error("Select a destination on this route.");
  const extraSpend = options.extraSpend || 0;
  const limit = dispatchLimit(scenario, dispatches, quote, extraSpend);
  if (!Number.isSafeInteger(units) || units < 1 || units > limit) {
    throw new Error(limit ? "Enter a whole quantity from 1 to " + limit + "." : "No units can be dispatched on this route.");
  }
  const nextNumber = dispatches.length + 1;
  return {
    id: "TX-" + String(nextNumber).padStart(3, "0"),
    transferId: options.transferId || "TRF-" + String(nextNumber).padStart(3, "0"),
    dispatchId: "DSP-" + String(nextNumber).padStart(3, "0"),
    quote: quote.id,
    kind: quote.kind,
    source: quote.source,
    location,
    skuId: options.skuId || "USB-C-1M",
    units,
    eta: quote.eta,
    cost: units * quote.costPerUnit,
    status: options.status || "dispatched",
    damagedUnits: 0,
    targetOrderId: options.targetOrderId || "",
    relatedOrders: options.relatedOrders || (options.targetOrderId ? [options.targetOrderId] : []),
    driver: options.driver || "Rajesh Verma",
    vehicle: options.vehicle || "MP-09-CG-4412 · Tata Ace",
    method: options.method || quote.kind,
    priority: options.priority || "High",
    note: options.note || "",
    sourceDeducted: Boolean(options.sourceDeducted),
    destinationCredited: false,
    dispatchTime: (options.status || "dispatched") === "dispatched" ? new Date().toISOString() : "",
    actualArrival: "",
    createdAt: new Date().toISOString(),
  };
}

/**
 * Compute per-inventory-line live quantities including preparing holds, in-transit, and order reservations.
 */
export function resolveInventoryLine(item, state, orderReservationsByLocSku = null) {
  const transfers = activeDispatches(state.dispatches || []);
  let preparingReserved = 0;
  let inTransitOut = 0;
  let inTransitIn = 0;

  for (const tr of transfers) {
    const sku = tr.skuId || "USB-C-1M";
    if (sku !== item.sku) continue;
    const fromLoc = tr.source;
    const toLoc = tr.location;
    if (fromLoc === item.warehouseId) {
      if (tr.status === "preparing") preparingReserved += tr.units;
      if (tr.status === "dispatched" || tr.status === "in_transit" || tr.status === "delivered") {
        inTransitOut += tr.units;
      }
    }
    if (toLoc === item.warehouseId && (tr.status === "dispatched" || tr.status === "in_transit" || tr.status === "delivered")) {
      inTransitIn += effectiveArrivalUnits(tr);
    }
  }

  for (const ship of (state.inboundShipments || [])) {
    if (ship.status === "in_transit" && ship.skuId === item.sku && ship.warehouseId === item.warehouseId) {
      inTransitIn += ship.units;
    }
  }

  const orderReserved = orderReservationsByLocSku?.get(`${item.warehouseId}::${item.sku}`) || 0;
  const manualReserved = item.manualReserved || 0;
  const reserved = manualReserved + preparingReserved + orderReserved;
  const damaged = item.damaged || 0;
  const physicalGood = Math.max(0, item.openingStock || 0);
  const available = Math.max(0, physicalGood - reserved);
  const totalPhysical = physicalGood + damaged;
  const inTransit = inTransitIn; // inbound to this location; network-level tracks active outbound dispatches cleanly

  let health = "in_stock";
  if (available === 0) health = "out_of_stock";
  else if (available <= (item.reorderLevel ?? item.reorderPoint ?? 8)) health = "low_stock";

  return {
    ...item,
    reorderLevel: item.reorderLevel ?? item.reorderPoint ?? 8,
    physicalGood,
    totalPhysical,
    available,
    reserved,
    manualReserved,
    preparingReserved,
    orderReserved,
    inTransit,
    inTransitOut,
    inTransitIn,
    damaged,
    health,
  };
}

/**
 * Section 5: Automatic Stock Reservation Engine.
 * Reserves physically on-hand shop stock for active/confirmed orders without double-allocation.
 */
export function reconcileOrderReservations(baseScenario, state) {
  const orders = (state.orders || []).filter(o => o.status !== "cancelled" && o.status !== "fulfilled");
  const sorted = [...orders].sort((a, b) => {
    const priA = a.priority === "critical" ? 0 : 1;
    const priB = b.priority === "critical" ? 0 : 1;
    return priA - priB || a.due.localeCompare(b.due) || a.id.localeCompare(b.id);
  });

  // Compute physical on-hand stock at each location for USB-C-1M minus manual/preparing holds
  const pool = new Map();
  const transfers = activeDispatches(state.dispatches || []);
  for (const item of (state.inventory || [])) {
    if (item.archived || item.sku !== "USB-C-1M") continue;
    const prepHold = transfers
      .filter(tr => (tr.skuId || "USB-C-1M") === "USB-C-1M" && tr.source === item.warehouseId && tr.status === "preparing")
      .reduce((s, tr) => s + tr.units, 0);
    const allocatable = Math.max(0, (item.openingStock || 0) - (item.manualReserved || 0) - prepHold);
    pool.set(item.warehouseId, allocatable);
  }

  // Fallback from baseScenario shops if shop inventory lines weren't seeded
  for (const loc of baseScenario.locations) {
    if (!pool.has(loc.id)) pool.set(loc.id, loc.stock);
  }

  const reservationsByOrderId = new Map();
  const shopAllocations = new Map();
  const unreservedOrders = [];

  for (const order of sorted) {
    const sku = order.skuId || "USB-C-1M";
    const key = `${order.location}::${sku}`;
    const currentPool = pool.get(order.location) ?? 0;
    const reserved = Math.min(order.units, currentPool);
    const shortfall = order.units - reserved;
    pool.set(order.location, currentPool - reserved);
    shopAllocations.set(key, (shopAllocations.get(key) || 0) + reserved);

    let reservationStatus = "unreserved";
    if (reserved === order.units) reservationStatus = "reserved";
    else if (reserved > 0) reservationStatus = "partial";

    const record = {
      orderId: order.id,
      location: order.location,
      sku,
      needed: order.units,
      reserved,
      shortfall,
      reservationStatus,
    };
    reservationsByOrderId.set(order.id, record);
    if (shortfall > 0) unreservedOrders.push(record);
  }

  // Identify alternative warehouse stock for shortage orders
  const warehouseLines = (state.inventory || [])
    .filter(item => !item.archived && item.sku === "USB-C-1M")
    .filter(item => {
      const loc = (state.warehouses || []).find(w => w.id === item.warehouseId);
      return loc && loc.kind === "warehouse" && loc.status === "Operational";
    })
    .map(item => resolveInventoryLine(item, state, shopAllocations))
    .filter(item => item.available > 0);

  const alternativeStockByOrderId = new Map();
  for (const shortOrder of unreservedOrders) {
    const matches = warehouseLines
      .map(wh => ({
        warehouseId: wh.warehouseId,
        warehouseName: (state.warehouses || []).find(w => w.id === wh.warehouseId)?.name || wh.warehouseId,
        available: wh.available,
        canCoverFull: wh.available >= shortOrder.shortfall,
      }))
      .sort((a, b) => b.available - a.available);
    alternativeStockByOrderId.set(shortOrder.orderId, matches);
  }

  return {
    reservationsByOrderId,
    shopAllocations,
    unreservedOrders,
    alternativeStockByOrderId,
  };
}

/**
 * Build an effective scenario reflecting live warehouse stock, shop opening stock, budget, quote overrides, and orders.
 */
export function effectiveScenario(baseScenario, state) {
  if (!state) return baseScenario;
  const active = activeDispatches(state.dispatches || []);

  const locations = baseScenario.locations.map(location => {
    const inv = (state.inventory || []).find(
      item => !item.archived && item.sku === "USB-C-1M" && item.warehouseId === location.id,
    );
    if (!inv) return { ...location };

    if (location.kind === "warehouse") {
      const prepHold = active
        .filter(d => (d.skuId || "USB-C-1M") === "USB-C-1M" && d.source === location.id && d.status === "preparing")
        .reduce((s, d) => s + d.units, 0);
      return {
        ...location,
        stock: Math.max(0, inv.openingStock - (inv.manualReserved || 0) - prepHold),
      };
    }

    // For shops: reconcile physical stock minus received transfers + fulfilled orders so pickupBoard never double-counts
    const creditedReceipts = active
      .filter(d => d.destinationCredited && d.location === location.id && (d.skuId || "USB-C-1M") === "USB-C-1M")
      .reduce((s, d) => s + effectiveArrivalUnits(d), 0);
    const fulfilledUnits = (state.orders || [])
      .filter(o => o.status === "fulfilled" && o.location === location.id && (o.skuId || "USB-C-1M") === "USB-C-1M")
      .reduce((s, o) => s + o.units, 0);
    return {
      ...location,
      stock: Math.max(0, inv.openingStock - creditedReceipts + fulfilledUnits),
    };
  });

  const quotes = baseScenario.quotes.map(quote => {
    const override = state.quoteOverrides?.[quote.id];
    return override ? { ...quote, ...override } : { ...quote };
  });

  const orders = Array.isArray(state.orders) && state.orders.length
    ? state.orders
    : baseScenario.orders;

  return {
    ...baseScenario,
    budget: Number.isFinite(state.budget) ? state.budget : baseScenario.budget,
    locations,
    quotes,
    orders,
  };
}

/**
 * Compare baseline vs current pickup board and physical receipt status.
 * Separates planned/in-transit recovery from actual received & reserved recovery.
 */
export function orderRecoverySummary(scenario, cancelled, dispatches = [], reservationData = null) {
  const baselineBoard = pickupBoard(scenario, cancelled, []);
  const currentBoard = pickupBoard(scenario, cancelled, dispatches);
  const baselineById = new Map(baselineBoard.map(order => [order.id, order]));

  const receivedDispatches = activeDispatches(dispatches).filter(d => d.status === "received");
  const receivedBoard = pickupBoard(scenario, cancelled, receivedDispatches);
  const receivedById = new Map(receivedBoard.map(order => [order.id, order]));

  const actuallyRecoveredOrders = [];
  const projectedRecoveredOrders = [];
  const stillAtRiskOrders = [];
  const coveredOnOpeningOrders = [];
  const atRiskBaseline = baselineBoard.filter(order => order.atRisk);

  for (const order of currentBoard) {
    const baseline = baselineById.get(order.id);
    const receivedProj = receivedById.get(order.id);
    const res = reservationData?.reservationsByOrderId?.get(order.id);

    if (order.atRisk) {
      stillAtRiskOrders.push(order);
    } else if (baseline?.atRisk) {
      // It was at risk without dispatches; check if physically received/reserved or only projected in transit
      if (!receivedProj?.atRisk || (res && res.reservationStatus === "reserved") || order.status === "fulfilled") {
        actuallyRecoveredOrders.push(order);
      } else {
        projectedRecoveredOrders.push(order);
      }
    } else {
      coveredOnOpeningOrders.push(order);
    }
  }

  const recoveryRate = atRiskBaseline.length
    ? Math.round((actuallyRecoveredOrders.length / atRiskBaseline.length) * 100)
    : 100;

  return {
    baselineBoard,
    currentBoard,
    totalOrders: currentBoard.length,
    atRiskBaselineCount: atRiskBaseline.length,
    atRiskCurrentCount: stillAtRiskOrders.length,
    recoveredOrders: actuallyRecoveredOrders,
    projectedRecoveredOrders,
    stillAtRiskOrders,
    coveredOnOpeningOrders,
    recoveryRate,
  };
}

/**
 * Compute all 12 Warehouse Dashboard KPIs, warehouse capacities, and chart datasets.
 */
export function computeWarehouseMetrics(baseScenario, state, warehouseFilter = "all") {
  const scenario = effectiveScenario(baseScenario, state);
  const reservations = reconcileOrderReservations(baseScenario, state);
  const allLocations = state.warehouses || [];
  const warehouseIds = new Set(
    allLocations.filter(w => w.kind === "warehouse").map(w => w.id),
  );

  const dispatches = state.dispatches || [];
  const activeAll = activeDispatches(dispatches);
  const inbounds = (state.inboundShipments || []).filter(s => s.status !== "cancelled");

  const resolvedAll = (state.inventory || [])
    .filter(item => !item.archived)
    .map(item => resolveInventoryLine(item, state, reservations.shopAllocations));

  // Scope items: default "all" summarizes Warehouses (and tracks shop allocations separately),
  // or specific location ID filters to that warehouse/shop.
  const scopeItems = resolvedAll.filter(item => {
    if (warehouseFilter === "all") return warehouseIds.has(item.warehouseId);
    if (warehouseFilter === "network") return true;
    return item.warehouseId === warehouseFilter;
  });

  const scopedTransfers = activeAll.filter(item => {
    if (warehouseFilter === "all" || warehouseFilter === "network") return true;
    return item.source === warehouseFilter || item.location === warehouseFilter;
  });

  const scopedInbounds = inbounds.filter(item => {
    if (warehouseFilter === "all" || warehouseFilter === "network") return true;
    return item.warehouseId === warehouseFilter;
  });

  let availableInventory = 0;
  let reservedInventory = 0;
  let damagedInventory = 0;
  let lowStockProducts = 0;
  let outOfStockProducts = 0;
  let healthyProducts = 0;

  for (const item of scopeItems) {
    availableInventory += item.available;
    reservedInventory += item.reserved;
    damagedInventory += item.damaged;
    if (item.health === "out_of_stock") outOfStockProducts += 1;
    else if (item.health === "low_stock") lowStockProducts += 1;
    else healthyProducts += 1;
  }

  // In-transit inventory from active dispatches in dispatched/in_transit/delivered (not yet received) + inbound shipments
  let inTransitInventory = 0;
  for (const tr of scopedTransfers) {
    if (tr.status === "dispatched" || tr.status === "in_transit" || tr.status === "delivered") {
      inTransitInventory += effectiveArrivalUnits(tr);
    }
  }
  for (const ship of scopedInbounds) {
    if (ship.status === "in_transit") {
      inTransitInventory += ship.units;
    }
  }

  const transitDamageRecorded = scopedTransfers.reduce((sum, item) => sum + (item.damagedUnits || 0), 0);
  const totalInventoryUnits = availableInventory + reservedInventory + inTransitInventory + damagedInventory;

  const pendingStatuses = new Set(["requested", "approved", "preparing"]);
  const inTransitStatuses = new Set(["dispatched", "in_transit", "delivered"]);

  const pendingDispatches = scopedTransfers.filter(item => pendingStatuses.has(item.status || "requested")).length;
  const inTransitDispatches = scopedTransfers.filter(item => inTransitStatuses.has(item.status)).length;
  const completedDeliveries = scopedTransfers.filter(item => item.status === "received").length
    + scopedInbounds.filter(item => item.status === "delivered" || item.status === "received").length;

  const totalDispatchExpenses = dispatchSpend(scopedTransfers);
  const totalNetworkExpenses = dispatchSpend(activeAll);
  const totalBudget = scenario.budget;
  const remainingTransportationBudget = Math.max(0, totalBudget - totalNetworkExpenses);

  const recovery = orderRecoverySummary(scenario, state.cancelled, dispatches, reservations);

  // Per-warehouse capacity summary for Multi-Warehouse Management
  const warehouseSummaries = allLocations.map(loc => {
    const lines = resolvedAll.filter(item => item.warehouseId === loc.id);
    const currentInventory = lines.reduce((sum, item) => sum + item.totalPhysical, 0);
    const availableUnits = lines.reduce((sum, item) => sum + item.available, 0);
    const reservedUnits = lines.reduce((sum, item) => sum + item.reserved, 0);
    const capacity = loc.capacity || 200;
    const availableCapacity = Math.max(0, capacity - currentInventory);
    return {
      ...loc,
      currentInventory,
      availableUnits,
      reservedUnits,
      productsStored: lines.length,
      availableCapacity,
      utilizationPct: capacity > 0 ? Math.min(100, Math.round((currentInventory / capacity) * 100)) : 0,
    };
  });

  // Aggregate by SKU for Stock Availability chart
  const skuMap = new Map();
  for (const item of scopeItems) {
    const existing = skuMap.get(item.sku) || {
      sku: item.sku,
      name: item.name,
      available: 0,
      reserved: 0,
      inTransit: 0,
      damaged: 0,
      reorderPoint: 0,
    };
    existing.available += item.available;
    existing.reserved += item.reserved;
    existing.damaged += item.damaged;
    existing.reorderPoint += item.reorderLevel;
    skuMap.set(item.sku, existing);
  }
  for (const tr of scopedTransfers) {
    if (tr.status === "dispatched" || tr.status === "in_transit" || tr.status === "delivered") {
      const skuKey = tr.skuId || "USB-C-1M";
      const entry = skuMap.get(skuKey);
      if (entry) entry.inTransit += effectiveArrivalUnits(tr);
    }
  }
  for (const ship of scopedInbounds) {
    if (ship.status === "in_transit") {
      const entry = skuMap.get(ship.skuId);
      if (entry) entry.inTransit += ship.units;
    }
  }

  // Distribution by location for Inventory Distribution chart
  const distributionByLocation = warehouseSummaries
    .filter(w => {
      if (warehouseFilter === "all") return w.kind === "warehouse";
      if (warehouseFilter === "network") return true;
      return w.id === warehouseFilter;
    })
    .map(w => ({ id: w.id, name: w.name, units: w.currentInventory, skuCount: w.productsStored }));

  if (inTransitInventory > 0) {
    distributionByLocation.push({ id: "transit", name: "In transit", units: inTransitInventory, skuCount: 0 });
  }

  // Spend breakdown by method/route
  const routeSpendMap = new Map();
  for (const item of scopedTransfers) {
    if (item.status === "requested") continue;
    const label = item.method || item.kind || "Transfer";
    routeSpendMap.set(label, (routeSpendMap.get(label) || 0) + (item.cost || 0));
  }

  return {
    kpis: {
      totalInventoryUnits,
      availableInventory,
      reservedInventory,
      inTransitInventory,
      damagedInventory,
      transitDamageRecorded,
      lowStockProducts,
      outOfStockProducts,
      healthyProducts,
      pendingDispatches,
      inTransitDispatches,
      completedDeliveries,
      totalDispatchExpenses,
      totalBudget,
      remainingTransportationBudget,
      ordersRecovered: recovery.recoveredOrders.length,
      ordersPlannedRecovery: recovery.projectedRecoveredOrders.length,
      ordersAtRiskBaseline: recovery.atRiskBaselineCount,
      ordersStillAtRisk: recovery.atRiskCurrentCount,
      recoveryRate: recovery.recoveryRate,
    },
    resolvedItems: scopeItems,
    resolvedAll,
    warehouseSummaries,
    reservations,
    recovery,
    skuBreakdown: [...skuMap.values()],
    distributionByLocation,
    routeSpend: [...routeSpendMap.entries()].map(([label, amount]) => ({ label, amount })),
  };
}

function addHoursIso(isoStr, hoursToAdd) {
  const ms = new Date((isoStr.includes("T") ? isoStr : isoStr + "T00:00") + "+05:30").getTime() + hoursToAdd * 3_600_000;
  return new Date(ms + 5.5 * 3_600_000).toISOString().slice(0, 16);
}

/**
 * Section 7: Intelligent Warehouse Recovery Recommendation Engine.
 * Generates 3 comparable recovery options (Lowest Cost, Fastest Delivery, Max Orders Recovered).
 */
export function generateRecoveryRecommendations(baseScenario, state) {
  const scenario = effectiveScenario(baseScenario, state);
  const reservations = reconcileOrderReservations(baseScenario, state);
  const recovery = orderRecoverySummary(scenario, state.cancelled, state.dispatches, reservations);

  const affectedOrders = recovery.stillAtRiskOrders;
  if (!affectedOrders.length) {
    return {
      hasDisruption: state.cancelled || affectedOrders.length > 0,
      affectedOrders: [],
      warehouseOptions: [],
      options: [],
      remainingBudget: Math.max(0, scenario.budget - dispatchSpend(state.dispatches)),
    };
  }

  const remainingBudget = Math.max(0, scenario.budget - dispatchSpend(state.dispatches));
  const allItems = (state.inventory || [])
    .filter(item => !item.archived && item.sku === "USB-C-1M")
    .map(item => resolveInventoryLine(item, state, reservations.shopAllocations));

  const operationalWarehouses = (state.warehouses || [])
    .filter(w => w.kind === "warehouse" && w.status === "Operational")
    .map(w => {
      const line = allItems.find(i => i.warehouseId === w.id);
      return {
        id: w.id,
        name: w.name,
        location: w.location,
        available: line ? line.available : 0,
      };
    })
    .filter(w => w.available > 0);

  // Build plan simulator for each strategy
  const buildStrategy = (id, title, mode) => {
    const tempWhStock = new Map(operationalWarehouses.map(w => [w.id, w.available]));
    let budgetLeft = remainingBudget;
    const backupQuote = scenario.quotes.find(q => q.source !== "depot");
    let backupCapLeft = backupQuote
      ? Math.max(0, backupQuote.capacity - dispatchedUnits(state.dispatches, "quote", backupQuote.id))
      : 0;

    // Sort orders: fastest/max-orders prioritize critical + earliest deadline
    const sortedTargets = [...affectedOrders].sort((a, b) => {
      const priA = a.priority === "critical" ? 0 : 1;
      const priB = b.priority === "critical" ? 0 : 1;
      return priA - priB || a.due.localeCompare(b.due);
    });

    // Determine transport method for warehouse transfers based on strategy
    const method = mode === "fastest"
      ? TRANSPORT_METHODS.find(m => m.id === "express")
      : mode === "lowest_cost"
        ? TRANSPORT_METHODS.find(m => m.id === "truck")
        : TRANSPORT_METHODS.find(m => m.id === "van");

    const baseDispatchTime = scenario.start + "T08:00";
    const eta = addHoursIso(baseDispatchTime, method.transitHours);

    const proposedTransfers = [];
    const simDispatches = [...activeDispatches(state.dispatches || [])];

    // Group shortfalls by shop or handle order-by-order
    for (const order of sortedTargets) {
      let needed = Math.max(0, order.units - order.available);
      if (needed === 0) continue;

      // Try operational warehouses sorted by available stock (prefer Indore depot first for speed/locality)
      const whList = [...operationalWarehouses].sort((a, b) => {
        if (a.id === "depot" && b.id !== "depot") return -1;
        if (b.id === "depot" && a.id !== "depot") return 1;
        return (tempWhStock.get(b.id) || 0) - (tempWhStock.get(a.id) || 0);
      });

      for (const wh of whList) {
        if (needed <= 0) break;
        const avail = tempWhStock.get(wh.id) || 0;
        if (avail <= 0) continue;
        const affordable = method.costPerUnit > 0 ? Math.floor(budgetLeft / method.costPerUnit) : avail;
        const send = Math.min(needed, avail, affordable);
        if (send <= 0) continue;

        tempWhStock.set(wh.id, avail - send);
        budgetLeft -= send * method.costPerUnit;
        needed -= send;

        const transfer = {
          source: wh.id,
          sourceName: wh.name,
          location: order.location,
          skuId: "USB-C-1M",
          units: send,
          cost: send * method.costPerUnit,
          costPerUnit: method.costPerUnit,
          eta,
          method: method.name,
          priority: mode === "fastest" ? "Urgent" : "High",
          relatedOrders: [order.id],
          remainingSourceStock: avail - send,
        };
        proposedTransfers.push(transfer);
        simDispatches.push({
          ...transfer,
          status: "dispatched", // simulated for projected order coverage count ONLY
        });
      }

      // In Max Orders Recovered mode, use backup supplier if warehouses ran out and budget allows
      if (needed > 0 && mode === "max_orders" && backupQuote && backupCapLeft > 0) {
        const affordable = backupQuote.costPerUnit > 0 ? Math.floor(budgetLeft / backupQuote.costPerUnit) : needed;
        const send = Math.min(needed, backupCapLeft, affordable);
        if (send > 0) {
          backupCapLeft -= send;
          budgetLeft -= send * backupQuote.costPerUnit;
          needed -= send;
          const transfer = {
            source: backupQuote.source,
            sourceName: backupQuote.source,
            location: order.location,
            skuId: "USB-C-1M",
            units: send,
            cost: send * backupQuote.costPerUnit,
            costPerUnit: backupQuote.costPerUnit,
            eta: backupQuote.eta,
            method: "Backup supplier (" + backupQuote.id + ")",
            priority: "Urgent",
            quote: backupQuote.id,
            relatedOrders: [order.id],
            remainingSourceStock: backupCapLeft,
          };
          proposedTransfers.push(transfer);
          simDispatches.push({ ...transfer, status: "dispatched" });
        }
      }
    }

    const totalCost = proposedTransfers.reduce((s, t) => s + t.cost, 0);
    const totalUnits = proposedTransfers.reduce((s, t) => s + t.units, 0);
    const simAfter = pickupBoard(scenario, state.cancelled, simDispatches);
    const simBefore = pickupBoard(scenario, state.cancelled, state.dispatches);
    const beforeRisk = simBefore.filter(o => o.atRisk).length;
    const afterRisk = simAfter.filter(o => o.atRisk).length;
    const expectedRecovered = Math.max(0, beforeRisk - afterRisk);

    const sourcesSummary = [...new Set(proposedTransfers.map(t => `${t.sourceName} (rem: ${t.remainingSourceStock})`))].join(", ");
    const explanation = proposedTransfers.length
      ? `${method.name} from ${sourcesSummary}. Moves ${totalUnits} units at ₹${totalCost} total, expected to recover ${expectedRecovered} order(s) while keeping ₹${budgetLeft} budget.`
      : "No feasible warehouse stock or remaining budget available for this strategy.";

    return {
      id,
      title,
      mode,
      proposedTransfers,
      totalUnits,
      totalCost,
      remainingBudgetAfter: budgetLeft,
      expectedRecovered,
      etaSummary: proposedTransfers.length ? proposedTransfers.map(t => t.eta).sort()[0] : "—",
      explanation,
      feasible: proposedTransfers.length > 0 && expectedRecovered > 0,
    };
  };

  return {
    hasDisruption: state.cancelled || affectedOrders.length > 0,
    affectedOrders,
    warehouseOptions: operationalWarehouses,
    remainingBudget,
    options: [
      buildStrategy("opt-cost", "Lowest transportation cost", "lowest_cost"),
      buildStrategy("opt-fast", "Fastest delivery", "fastest"),
      buildStrategy("opt-max", "Maximum customer orders recovered", "max_orders"),
    ],
  };
}

/**
 * Compatibility wrapper for Purchasing quick comparison.
 */
export function compareRecoveryPlans(scenario, cancelled, dispatches = []) {
  const currentSummary = orderRecoverySummary(scenario, cancelled, dispatches);
  const warehouseQuote = scenario.quotes.find(q => q.source === "depot");
  const backupQuote = scenario.quotes.find(q => q.source !== "depot");

  const simulateGreedy = (quotesOrder) => {
    const simDispatches = [...activeDispatches(dispatches)];
    let spent = 0;
    const planned = [];

    for (const quote of quotesOrder) {
      if (!quote) continue;
      let board = pickupBoard(scenario, cancelled, simDispatches);
      let atRisk = board.filter(o => o.atRisk && quote.destinations.includes(o.location) && quote.eta <= o.due);

      while (atRisk.length) {
        atRisk.sort((a, b) => {
          const priA = a.priority === "critical" ? 0 : 1;
          const priB = b.priority === "critical" ? 0 : 1;
          return priA - priB || a.due.localeCompare(b.due);
        });
        const target = atRisk[0];
        const needed = Math.max(1, target.units - target.available);
        const limit = dispatchLimit(scenario, simDispatches, quote);
        if (limit <= 0) break;
        const sendUnits = Math.min(needed, limit);
        const item = recordDispatch(scenario, simDispatches, quote, target.location, sendUnits, {
          status: "approved",
          targetOrderId: target.id,
          note: "Planned recovery for " + target.id,
        });
        simDispatches.push({ ...item, status: "dispatched" });
        planned.push(item);
        spent += item.cost;
        board = pickupBoard(scenario, cancelled, simDispatches);
        atRisk = board.filter(o => o.atRisk && quote.destinations.includes(o.location) && quote.eta <= o.due);
      }
    }

    const after = orderRecoverySummary(scenario, cancelled, simDispatches);
    return {
      plannedDispatches: planned,
      additionalCost: spent,
      totalCost: dispatchSpend(simDispatches),
      remainingBudget: Math.max(0, scenario.budget - dispatchSpend(simDispatches)),
      recoveredCount: after.recoveredOrders.length + after.projectedRecoveredOrders.length,
      newlySavedCount: Math.max(0, currentSummary.atRiskCurrentCount - after.atRiskCurrentCount),
      stillAtRiskCount: after.atRiskCurrentCount,
    };
  };

  return {
    currentAtRisk: currentSummary.atRiskCurrentCount,
    lowCostPlan: simulateGreedy([warehouseQuote]),
    maxCoveragePlan: simulateGreedy([warehouseQuote, backupQuote]),
  };
}
