import {
  activeDispatches,
  deliveryCancelled,
  effectiveScenario,
  orderRecoverySummary,
  reconcileOrderReservations,
} from "./operations.mjs";
import { fulfillCustomerOrder } from "./storage.mjs";

const timeZone = "Asia/Kolkata";
const dateTime = new Intl.DateTimeFormat("en-GB", {
  day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone,
});
const localDate = value => new Date((value.includes("T") ? value : value + "T00:00") + "+05:30");
const when = value => dateTime.format(localDate(value));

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

function kpiCard(label, value, subtext, tone = "neutral") {
  return el("article", "kpi-card kpi-" + tone,
    el("span", "kpi-label", label),
    el("strong", "kpi-value number", String(value)),
    el("small", "kpi-sub", subtext),
  );
}

function customerById(state, customerId) {
  return (state.customers || []).find(c => c.id === customerId) || {
    id: customerId || "Unknown",
    name: "Walk-in Customer",
    company: "Direct Retail",
    phone: "—",
    email: "—",
    tier: "Retail",
  };
}

function addHoursToIso(isoStr, hoursToAdd) {
  const ms = localDate(isoStr).getTime() + hoursToAdd * 3_600_000;
  const shifted = new Date(ms + 5.5 * 3_600_000);
  return shifted.toISOString().slice(0, 16);
}

function nextArrivalForLocation(scenario, state, locationId, currentDue) {
  const activeDeliveries = scenario.deliveries.filter(
    d => d.location === locationId && !deliveryCancelled(d, scenario, state.cancelled),
  );
  const dispatches = activeDispatches(state.dispatches || []).filter(d => d.location === locationId);
  const quoteCandidates = scenario.quotes
    .filter(q => q.destinations.includes(locationId))
    .map(q => ({ eta: q.eta, label: q.kind + " (" + q.id + ")" }));

  const candidates = [
    ...activeDeliveries.map(d => ({ eta: d.eta, label: d.id })),
    ...dispatches.map(d => ({ eta: d.eta, label: d.transferId || d.id })),
    ...quoteCandidates,
  ]
    .filter(item => item.eta > currentDue)
    .sort((a, b) => a.eta.localeCompare(b.eta));

  return candidates[0] || null;
}

function reservationBadge(res, orderStatus) {
  if (orderStatus === "fulfilled") return badge("Collected", "stock-green");
  if (orderStatus === "cancelled") return badge("Released", "neutral");
  if (!res) return badge("Unreserved", "stock-red");
  if (res.reservationStatus === "reserved") return badge(`Reserved ${res.reserved}/${res.needed}`, "stock-blue");
  if (res.reservationStatus === "partial") return badge(`Partial ${res.reserved}/${res.needed}`, "stock-orange");
  return badge(`Unreserved 0/${res.needed}`, "stock-red");
}

function orderStatusBadge(order, recoveredIds, projectedIds) {
  if (order.status === "fulfilled") return badge("Fulfilled", "stock-green");
  if (order.status === "cancelled") return badge("Cancelled", "neutral");
  if (order.atRisk) return badge("Short " + (order.units - order.available), "stock-red");
  if (recoveredIds.has(order.id)) return badge("Recovered (received)", "stock-blue");
  if (projectedIds.has(order.id)) return badge("In-transit recovery", "stock-purple");
  if (order.status === "rescheduled") return badge("Rescheduled", "stock-green");
  return badge("Covered", "stock-green");
}

function priorityBadge(priority) {
  return priority === "critical"
    ? badge("Cannot slip", "stock-red")
    : badge("Standard", "neutral");
}

function tierBadge(tier) {
  if (tier === "VIP") return badge("VIP", "stock-blue");
  if (tier === "Business") return badge("Business", "stock-green");
  return badge(tier || "Retail", "neutral");
}

function orderEditorPanel({ state, shops, boardMap, reservations, recoveredIds, projectedIds, name, refresh, feedback }) {
  const selectedOrder = (state.orders || []).find(o => o.id === state.selectedOrderId);
  if (!selectedOrder) return null;

  const customer = customerById(state, selectedOrder.customerId);
  const projected = boardMap.get(selectedOrder.id);
  const res = reservations.reservationsByOrderId.get(selectedOrder.id);

  const shopSelect = selector("edit-order-shop", shops.map(s => ({ id: s.id, name: s.name })), selectedOrder.location);
  const unitsInput = el("input", "");
  unitsInput.id = "edit-order-units";
  unitsInput.type = "number";
  unitsInput.min = "1";
  unitsInput.value = String(selectedOrder.units);

  const dueInput = el("input", "");
  dueInput.id = "edit-order-due";
  dueInput.type = "datetime-local";
  dueInput.value = selectedOrder.due.slice(0, 16);

  const prioritySelect = selector("edit-order-priority", [
    { id: "standard", name: "Standard" },
    { id: "critical", name: "Critical (Cannot slip)" },
  ], selectedOrder.priority || "standard");

  const statusSelect = selector("edit-order-status", [
    { id: "active", name: "Active (auto-reserve)" },
    { id: "rescheduled", name: "Rescheduled" },
    { id: "fulfilled", name: "Fulfilled / Collected" },
    { id: "cancelled", name: "Cancelled (release stock)" },
  ], selectedOrder.status || "active");

  const saveBtn = button("Save order changes", "primary");
  saveBtn.type = "submit";

  const closeBtn = button("Close editor", "btn-sm", () => {
    state.selectedOrderId = "";
    refresh("");
  });

  const form = el("form", "dispatch-form",
    el("div", "form-fields form-fields-5",
      field("Shop", shopSelect),
      field("Units", unitsInput),
      field("Pickup deadline", dueInput),
      field("Priority", prioritySelect),
      field("Order state", statusSelect),
    ),
    el("div", "button-row", saveBtn, closeBtn),
  );

  form.addEventListener("submit", event => {
    event.preventDefault();
    const units = Number.parseInt(unitsInput.value, 10);
    if (!Number.isSafeInteger(units) || units < 1) {
      feedback.textContent = "Units must be at least 1.";
      return;
    }
    if (!dueInput.value) {
      feedback.textContent = "Pickup deadline is required.";
      return;
    }

    if (statusSelect.value === "fulfilled" && selectedOrder.status !== "fulfilled") {
      try {
        selectedOrder.location = shopSelect.value;
        selectedOrder.units = units;
        selectedOrder.due = dueInput.value;
        selectedOrder.priority = prioritySelect.value;
        fulfillCustomerOrder(state, selectedOrder, res);
        refresh(`Order ${selectedOrder.id} collected & physical shop stock deducted.`);
      } catch (err) {
        feedback.textContent = err.message;
      }
      return;
    }

    if (dueInput.value !== selectedOrder.due && statusSelect.value === "active") {
      statusSelect.value = "rescheduled";
    }
    selectedOrder.location = shopSelect.value;
    selectedOrder.units = units;
    selectedOrder.due = dueInput.value;
    selectedOrder.priority = prioritySelect.value;
    selectedOrder.status = statusSelect.value;

    const noteMsg = statusSelect.value === "cancelled"
      ? `Order ${selectedOrder.id} cancelled; any reserved stock released.`
      : `Updated order ${selectedOrder.id} and recalculated automatic stock reservations.`;
    refresh(noteMsg);
  });

  // Communication log entry
  const callNoteInput = el("input", "filter-input");
  callNoteInput.id = "call-log-note";
  callNoteInput.placeholder = "Log call or SMS update...";

  const logBtn = button("Add log note", "btn-sm btn-accent", () => {
    const note = callNoteInput.value.trim();
    if (!note) {
      feedback.textContent = "Enter a note before logging communication.";
      return;
    }
    selectedOrder.callLog = selectedOrder.callLog || [];
    selectedOrder.callLog.unshift({
      timestamp: new Date().toISOString(),
      outcome: "Staff update",
      note,
    });
    refresh(`Logged communication on ${selectedOrder.id}.`);
  });

  const logList = (selectedOrder.callLog || []).length
    ? el("ul", "ledger", ...selectedOrder.callLog.map(entry => el("li", "",
        el("div", "", el("strong", "", entry.outcome), el("small", "", entry.note)),
        el("div", "ledger-end", el("small", "", dateTime.format(new Date(entry.timestamp)))),
      )))
    : el("p", "empty", "No customer communication logged yet for this order.");

  const statusText = recoveredIds.has(selectedOrder.id)
    ? "Recovered (received & reserved)"
    : projectedIds.has(selectedOrder.id)
      ? "Planned / In-transit recovery"
      : (projected ? (projected.atRisk ? `AT RISK (short ${projected.units - projected.available})` : `COVERED (${projected.available} projected)`) : selectedOrder.status);

  return panel(`Managing order ${selectedOrder.id} · ${customer.name} (${customer.company})`,
    el("p", "panel-note",
      `Phone: ${customer.phone} · Physical reservation: ${res ? `${res.reserved}/${res.needed}` : selectedOrder.status} · Projection: ${statusText}`),
    form,
    el("div", "action-bar",
      el("div", "action-bar-controls",
        field("Customer contact log", callNoteInput),
        logBtn,
      ),
    ),
    logList,
  );
}

function unreservedShortagePanel({ state, reservations, name, refresh, switchWorkspace }) {
  const unreserved = reservations.unreservedOrders;
  if (!unreserved.length) {
    return panel("Automatic stock reservation & alternative warehouse lookup",
      el("p", "empty", "All active customer orders are 100% physically reserved at their pickup shops."));
  }

  const rows = unreserved.map(item => {
    const order = state.orders.find(o => o.id === item.orderId);
    const alts = reservations.alternativeStockByOrderId.get(item.orderId) || [];
    const altText = alts.length
      ? alts.map(a => `${a.warehouseName}: ${a.available} avail`).join(" · ")
      : "No operational warehouse stock";
    const bestAlt = alts[0];

    const actions = [];
    if (bestAlt) {
      actions.push(button(`Transfer from ${bestAlt.warehouseName}`, "btn-sm btn-accent", () => {
        state.trfFrom = bestAlt.warehouseId;
        state.trfTo = item.location;
        state.trfSku = item.sku;
        switchWorkspace("warehouse", `Pre-filled transfer from ${bestAlt.warehouseName} to ${name(item.location)} for ${item.orderId} (short ${item.shortfall}).`);
      }));
    }

    return el("tr", "",
      el("td", "code", item.orderId),
      el("td", "", name(item.location)),
      el("td", "number", `${item.reserved} / ${item.needed}`),
      el("td", "number", `${item.shortfall} needed`),
      el("td", "", priorityBadge(order?.priority)),
      el("td", "", altText),
      el("td", "actions-cell", ...actions),
    );
  });

  return panel("Shortage orders & alternative warehouse stock",
    el("p", "panel-note", `${unreserved.length} active order(s) cannot be fully reserved from physical shop stock. Alternative operational warehouse stock is shown below.`),
    table(["Order", "Shop", "Reserved", "Shortfall", "Priority", "Alternative warehouse stock", "Action"],
      rows, "Unreserved shortage orders"),
  );
}

function callListPanel({ scenario, state, recovery, name, refresh, switchWorkspace }) {
  const atRisk = [...recovery.stillAtRiskOrders].sort((a, b) => {
    const priA = a.priority === "critical" ? 0 : 1;
    const priB = b.priority === "critical" ? 0 : 1;
    return priA - priB || a.due.localeCompare(b.due);
  });

  if (!atRisk.length) {
    return panel("At-risk customer call list",
      el("p", "empty", "All active pickup orders are currently covered. No customer delay calls required."));
  }

  const rows = atRisk.map(projected => {
    const rawOrder = state.orders.find(o => o.id === projected.id);
    const customer = customerById(state, rawOrder?.customerId);
    const shortfall = projected.units - projected.available;
    const nextArrival = nextArrivalForLocation(scenario, state, projected.location, projected.due);

    const actions = [];
    if (nextArrival) {
      const targetSlot = addHoursToIso(nextArrival.eta, 1);
      actions.push(button(`Reschedule (${when(targetSlot)})`, "btn-sm btn-accent", () => {
        if (!rawOrder) return;
        rawOrder.due = targetSlot;
        rawOrder.status = "rescheduled";
        rawOrder.callLog = rawOrder.callLog || [];
        rawOrder.callLog.unshift({
          timestamp: new Date().toISOString(),
          outcome: "Rescheduled",
          note: `Moved pickup to ${when(targetSlot)} after ${nextArrival.label}.`,
        });
        refresh(`Rescheduled ${rawOrder.id} for ${customer.name} to ${when(targetSlot)}.`);
      }));
    }

    actions.push(button("Log call", "btn-sm", () => {
      if (!rawOrder) return;
      rawOrder.callLog = rawOrder.callLog || [];
      rawOrder.callLog.unshift({
        timestamp: new Date().toISOString(),
        outcome: "Called customer",
        note: `Notified ${customer.name} (${customer.phone}) about ${shortfall}-unit shortfall at ${name(projected.location)}.`,
      });
      refresh(`Call logged for ${rawOrder.id} (${customer.name}).`);
    }));

    actions.push(button("Recover in Warehouse", "btn-sm btn-ok", () => {
      state.destination = projected.location;
      switchWorkspace("warehouse", `Ready to dispatch stock to ${name(projected.location)} for ${projected.id}.`);
    }));

    return el("tr", "",
      el("td", "code", projected.id),
      el("td", "", el("strong", "", customer.name), el("small", "block-muted", `${customer.company} · ${customer.phone}`)),
      el("td", "", name(projected.location)),
      el("td", "", when(projected.due)),
      el("td", "number", `${shortfall} short`),
      el("td", "", priorityBadge(rawOrder?.priority)),
      el("td", "", nextArrival ? `${nextArrival.label} · ${when(nextArrival.eta)}` : "No arrival queued"),
      el("td", "actions-cell", ...actions),
    );
  });

  return panel("At-risk customer call list & rescheduling",
    el("p", "panel-note", `${atRisk.length} customer order(s) currently need warehouse recovery or pickup rescheduling.`),
    table(["Order", "Customer", "Shop", "Current deadline", "Shortfall", "Priority", "Next stock arrival", "Actions"],
      rows, "At-risk customer call list"),
  );
}

function createOrderAndCustomerPanels({ scenario, state, shops, refresh, feedback }) {
  const customerSelect = selector("new-order-customer",
    state.customers.map(c => ({ id: c.id, name: `${c.name} (${c.company})` })),
    state.customers[0]?.id || "");
  const shopSelect = selector("new-order-shop", shops.map(s => ({ id: s.id, name: s.name })), shops[0]?.id || "rau");
  const unitsInput = el("input", "");
  unitsInput.id = "new-order-units";
  unitsInput.type = "number";
  unitsInput.min = "1";
  unitsInput.value = "4";
  unitsInput.required = true;

  const dueInput = el("input", "");
  dueInput.id = "new-order-due";
  dueInput.type = "datetime-local";
  dueInput.value = scenario.start + "T16:30";
  dueInput.required = true;

  const prioritySelect = selector("new-order-priority", [
    { id: "standard", name: "Standard" },
    { id: "critical", name: "Critical (Cannot slip)" },
  ], "standard");

  const orderSubmit = button("Confirm & auto-reserve order", "primary");
  orderSubmit.type = "submit";

  const newOrderForm = el("form", "dispatch-form",
    el("div", "form-fields form-fields-wide",
      field("Customer", customerSelect),
      field("Pickup shop", shopSelect),
      field("Units", unitsInput),
      field("Pickup deadline", dueInput),
      field("Priority", prioritySelect),
    ),
    orderSubmit,
  );

  newOrderForm.addEventListener("submit", event => {
    event.preventDefault();
    const units = Number.parseInt(unitsInput.value, 10);
    if (!Number.isSafeInteger(units) || units < 1) {
      feedback.textContent = "Enter at least 1 unit for the new order.";
      return;
    }
    if (!dueInput.value) {
      feedback.textContent = "Select a pickup deadline.";
      return;
    }
    const maxNum = state.orders.reduce((max, o) => {
      const m = /^PU-(\d+)$/.exec(o.id);
      return m ? Math.max(max, Number.parseInt(m[1], 10)) : max;
    }, 219);
    const id = "PU-" + String(maxNum + 1);
    state.orders.push({
      id,
      skuId: "USB-C-1M",
      location: shopSelect.value,
      units,
      due: dueInput.value,
      originalDue: dueInput.value,
      customerId: customerSelect.value,
      priority: prioritySelect.value,
      status: "active",
      notes: "",
      callLog: [],
    });
    const cust = customerById(state, customerSelect.value);
    const nextRes = reconcileOrderReservations(scenario, state).reservationsByOrderId.get(id);
    const resMsg = nextRes && nextRes.reserved === units
      ? `Auto-reserved ${units}/${units} units from shop stock.`
      : `Reserved ${nextRes?.reserved || 0}/${units} units (short ${units - (nextRes?.reserved || 0)}; check alternative warehouses).`;
    refresh(`Confirmed pickup order ${id} for ${cust.name}. ${resMsg}`);
  });

  const cName = el("input", "");
  cName.id = "new-cust-name";
  cName.placeholder = "Full name";
  cName.required = true;

  const cCompany = el("input", "");
  cCompany.id = "new-cust-company";
  cCompany.placeholder = "Company / store";

  const cPhone = el("input", "");
  cPhone.id = "new-cust-phone";
  cPhone.placeholder = "+91 98260 ...";
  cPhone.required = true;

  const cEmail = el("input", "");
  cEmail.id = "new-cust-email";
  cEmail.type = "email";
  cEmail.placeholder = "email@domain.in";

  const cTier = selector("new-cust-tier", [
    { id: "Retail", name: "Retail" },
    { id: "Business", name: "Business" },
    { id: "VIP", name: "VIP" },
  ], "Business");

  const cShop = selector("new-cust-shop", shops.map(s => ({ id: s.id, name: s.name })), shops[0]?.id || "rau");

  const custSubmit = button("Add customer", "primary");
  custSubmit.type = "submit";

  const newCustForm = el("form", "dispatch-form",
    el("div", "form-fields form-fields-wide",
      field("Name", cName),
      field("Company", cCompany),
      field("Phone", cPhone),
      field("Email", cEmail),
      field("Tier", cTier),
      field("Preferred shop", cShop),
    ),
    custSubmit,
  );

  newCustForm.addEventListener("submit", event => {
    event.preventDefault();
    const nameVal = cName.value.trim();
    const phoneVal = cPhone.value.trim();
    if (!nameVal || !phoneVal) {
      feedback.textContent = "Customer name and phone are required.";
      return;
    }
    const id = "C-" + String(101 + state.customers.length);
    state.customers.push({
      id,
      name: nameVal,
      company: cCompany.value.trim() || "Direct Retail",
      phone: phoneVal,
      email: cEmail.value.trim() || "—",
      tier: cTier.value,
      preferredShop: cShop.value,
      notes: "",
    });
    refresh(`Added customer ${nameVal} (${id}).`);
  });

  return el("div", "columns",
    panel("Create & auto-reserve customer order", newOrderForm),
    panel("Register new customer", newCustForm),
  );
}

/**
 * Render the Customer & Order Management System workspace.
 */
export function customersView({ scenario, state, shops, name, refresh, feedback, switchWorkspace }) {
  const effective = effectiveScenario(scenario, state);
  const reservations = reconcileOrderReservations(scenario, state);
  const recovery = orderRecoverySummary(effective, state.cancelled, state.dispatches, reservations);
  const boardMap = new Map(recovery.currentBoard.map(order => [order.id, order]));
  const recoveredIds = new Set(recovery.recoveredOrders.map(order => order.id));
  const projectedIds = new Set(recovery.projectedRecoveredOrders.map(order => order.id));

  const allOrders = state.orders || [];
  const activeOrders = allOrders.filter(o => o.status !== "cancelled" && o.status !== "fulfilled");
  const fullyReservedCount = activeOrders.filter(o => reservations.reservationsByOrderId.get(o.id)?.reservationStatus === "reserved").length;
  const fulfilledCount = allOrders.filter(o => o.status === "fulfilled").length;

  const kpis = el("div", "kpi-grid kpi-grid-compact",
    kpiCard("Active pickup orders", activeOrders.length, `${effective.product}`, "accent"),
    kpiCard("Physically reserved", fullyReservedCount, `${reservations.unreservedOrders.length} need transfer or receipt`, "accent"),
    kpiCard("Recovered (received)", recovery.recoveredOrders.length, `${recovery.projectedRecoveredOrders.length} in-transit / planned`, "ok"),
    kpiCard("Still at risk", recovery.stillAtRiskOrders.length, "Need recovery transfer or reschedule", recovery.stillAtRiskOrders.length > 0 ? "risk" : "ok"),
    kpiCard("Fulfilled pickups", fulfilledCount, "Collected & physical stock deducted", "ok"),
    kpiCard("Registered customers", state.customers.length, "Active retail & B2B accounts", "neutral"),
  );

  // Order filters
  const shopFilter = selector("order-filter-shop", [
    { id: "all", name: "All shops" },
    ...shops.map(s => ({ id: s.id, name: s.name })),
  ], state.orderFilterShop || "all");
  shopFilter.addEventListener("change", () => { state.orderFilterShop = shopFilter.value; refresh("", shopFilter.id); });

  const statusFilter = selector("order-filter-status", [
    { id: "all", name: "All statuses" },
    { id: "at_risk", name: "At risk" },
    { id: "unreserved", name: "Needs physical reservation" },
    { id: "recovered", name: "Recovered (received)" },
    { id: "covered", name: "Covered" },
    { id: "fulfilled", name: "Fulfilled" },
    { id: "cancelled", name: "Cancelled" },
  ], state.orderFilterStatus || "all");
  statusFilter.addEventListener("change", () => { state.orderFilterStatus = statusFilter.value; refresh("", statusFilter.id); });

  const searchInput = el("input", "filter-input");
  searchInput.id = "order-search";
  searchInput.type = "search";
  searchInput.placeholder = "Search order ID or customer...";
  searchInput.value = state.orderSearch || "";
  searchInput.addEventListener("input", () => { state.orderSearch = searchInput.value; refresh("", searchInput.id); });

  const query = (state.orderSearch || "").trim().toLowerCase();
  const filteredOrders = [...allOrders]
    .sort((a, b) => a.due.localeCompare(b.due) || a.id.localeCompare(b.id))
    .filter(order => {
      if (state.orderFilterShop !== "all" && order.location !== state.orderFilterShop) return false;
      const proj = boardMap.get(order.id);
      const res = reservations.reservationsByOrderId.get(order.id);
      const isAtRisk = Boolean(proj?.atRisk) && order.status !== "cancelled" && order.status !== "fulfilled";
      const isRecovered = recoveredIds.has(order.id);
      if (state.orderFilterStatus === "at_risk" && !isAtRisk) return false;
      if (state.orderFilterStatus === "unreserved" && (!res || res.reservationStatus === "reserved")) return false;
      if (state.orderFilterStatus === "recovered" && !isRecovered) return false;
      if (state.orderFilterStatus === "covered" && (isAtRisk || order.status === "cancelled")) return false;
      if (state.orderFilterStatus === "fulfilled" && order.status !== "fulfilled") return false;
      if (state.orderFilterStatus === "cancelled" && order.status !== "cancelled") return false;

      if (query) {
        const cust = customerById(state, order.customerId);
        const hay = `${order.id} ${cust.name} ${cust.company}`.toLowerCase();
        if (!hay.includes(query)) return false;
      }
      return true;
    });

  const orderRows = filteredOrders.map(order => {
    const customer = customerById(state, order.customerId);
    const proj = boardMap.get(order.id);
    const res = reservations.reservationsByOrderId.get(order.id);
    const merged = { ...order, atRisk: proj?.atRisk ?? false, available: proj?.available ?? 0 };
    const isSelected = state.selectedOrderId === order.id;

    const actions = [
      button(isSelected ? "Editing" : "Manage", isSelected ? "btn-sm btn-accent" : "btn-sm", () => {
        state.selectedOrderId = isSelected ? "" : order.id;
        refresh("");
      }),
    ];

    if (order.status !== "fulfilled" && order.status !== "cancelled") {
      const canCollect = res && res.reserved === order.units;
      const collectBtn = button("Mark collected", canCollect ? "btn-sm btn-ok" : "btn-sm", () => {
        try {
          fulfillCustomerOrder(state, order, res);
          refresh(`Order ${order.id} collected by ${customer.name}; ${order.units} units deducted from shop inventory.`);
        } catch (err) {
          feedback.textContent = err.message;
        }
      });
      actions.push(collectBtn);
    }

    return el("tr", isSelected ? "selected-row" : "",
      el("td", "code", order.id),
      el("td", "", el("strong", "", customer.name), el("small", "block-muted", customer.company)),
      el("td", "", name(order.location)),
      el("td", "", when(order.due)),
      el("td", "number", String(order.units)),
      el("td", "", reservationBadge(res, order.status)),
      el("td", "", priorityBadge(order.priority)),
      el("td", "", orderStatusBadge(merged, recoveredIds, projectedIds)),
      el("td", "actions-cell", ...actions),
    );
  });

  const editor = orderEditorPanel({ state, shops, boardMap, reservations, recoveredIds, projectedIds, name, refresh, feedback });

  const custRows = state.customers.map(customer => {
    const custOrders = allOrders.filter(o => o.customerId === customer.id && o.status !== "cancelled");
    const custUnits = custOrders.reduce((sum, o) => sum + o.units, 0);
    const custRisk = custOrders.filter(o => boardMap.get(o.id)?.atRisk && o.status !== "fulfilled").length;

    return el("tr", "",
      el("td", "code", customer.id),
      el("td", "", el("strong", "", customer.name), el("small", "block-muted", customer.company)),
      el("td", "", tierBadge(customer.tier)),
      el("td", "", customer.phone, el("small", "block-muted", customer.email)),
      el("td", "", name(customer.preferredShop)),
      el("td", "number", String(custOrders.length)),
      el("td", "number", String(custUnits)),
      el("td", "", custRisk > 0 ? badge(`${custRisk} at risk`, "stock-red") : badge("Clear", "stock-green")),
    );
  });

  const headingEl = el("div", "page-heading",
    el("div", "",
      el("h1", "", "Customers & pickup orders"),
      el("p", "muted", `${effective.product} · Automatic stock reservation, VIP flags, rescheduling & customer outreach`),
    ),
  );

  return [
    headingEl,
    kpis,
    panel("Customer pickup orders & automatic reservations",
      el("div", "filter-bar",
        field("Search", searchInput),
        field("Shop", shopFilter),
        field("Status", statusFilter),
        el("span", "muted small-text", `Showing ${filteredOrders.length} of ${allOrders.length} orders`),
      ),
      filteredOrders.length
        ? table(["Order", "Customer", "Shop", "Pickup deadline", "Units", "Stock reservation", "Priority", "Coverage / State", "Actions"],
          orderRows, "Customer pickup orders")
        : el("p", "empty", "No pickup orders match the selected filters.")),
    ...(editor ? [editor] : []),
    unreservedShortagePanel({ state, reservations, name, refresh, switchWorkspace }),
    callListPanel({ scenario: effective, state, recovery, name, refresh, switchWorkspace }),
    createOrderAndCustomerPanels({ scenario: effective, state, shops, refresh, feedback }),
    panel("Customer directory",
      table(["ID", "Customer", "Tier", "Contact", "Preferred shop", "Orders", "Units", "Exposure"],
        custRows, "Customer directory")),
  ];
}
