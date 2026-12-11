import {
  activeDispatches,
  deliveryCancelled,
  dispatchSpend,
  effectiveScenario,
  generateRecoveryRecommendations,
  orderRecoverySummary,
  pickupBoard,
  reconcileOrderReservations,
  timelineDays,
} from "./operations.mjs";
import { clearState, fulfillCustomerOrder, loadState, saveState } from "./storage.mjs";
import { warehouseView } from "./warehouse.mjs";
import { customersView } from "./customers.mjs";

export { deliveryCancelled, pickupBoard };

const timeZone = "Asia/Kolkata";
const date = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone });
const dateTime = new Intl.DateTimeFormat("en-GB", {
  day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone,
});
const day = new Intl.DateTimeFormat("en-GB", { weekday: "short", timeZone });
const money = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 });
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

function badge(label, tone) {
  return el("span", "status " + tone, label);
}

function pickupStatus(order, recoveredIds, projectedIds) {
  if (order.status === "fulfilled") return badge("Fulfilled", "stock-green");
  if (order.atRisk) return badge("Short " + (order.units - order.available), "stock-red");
  if (recoveredIds?.has(order.id)) return badge("Recovered (received)", "stock-blue");
  if (projectedIds?.has(order.id)) return badge("In-transit ETA covered", "stock-purple");
  return badge("Covered", "stock-green");
}

function reservationChip(res, status) {
  if (status === "fulfilled") return badge("Collected", "stock-green");
  if (!res) return badge("Unreserved", "stock-red");
  if (res.reservationStatus === "reserved") return badge(`Reserved ${res.reserved}/${res.needed}`, "stock-blue");
  if (res.reservationStatus === "partial") return badge(`Partial ${res.reserved}/${res.needed}`, "stock-orange");
  return badge(`Unreserved 0/${res.needed}`, "stock-red");
}

function dispatchStageBadge(status) {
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
  const [label, tone] = map[status || "requested"] || [status, "neutral"];
  return badge(label, tone);
}

function listing(items, emptyText) {
  if (!items.length) return el("p", "empty", emptyText);
  return el("ul", "ledger", ...items.map(item => el("li", "", ...item)));
}

function heading(title, info, control) {
  return el("div", "page-heading", el("div", "", el("h1", "", title), el("p", "muted", info)), ...(control ? [control] : []));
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

function customerName(state, customerId) {
  const customer = (state.customers || []).find(c => c.id === customerId);
  return customer ? customer.name : "Walk-in";
}

function shortageTimeline(scenario, shops, board, recoveredIds, projectedIds) {
  const days = timelineDays(scenario, board);
  const headers = ["Shop", ...days.map(value => {
    const stamp = localDate(value);
    return el("div", "day-label", el("span", "", day.format(stamp)), el("strong", "", date.format(stamp)));
  })];
  const rows = shops.map(shop => {
    const orders = board.filter(order => order.location === shop.id);
    const location = el("th", "location", shop.name);
    location.scope = "row";
    return el("tr", "", location, ...days.map(value => {
      const pickups = orders.filter(order => order.due.slice(0, 10) === value);
      return el("td", "day-cell", ...pickups.map(order => {
        const tone = order.atRisk
          ? "risk"
          : (recoveredIds.has(order.id) ? "recovered" : (projectedIds.has(order.id) ? "in-transit" : "covered"));
        const flag = order.priority === "critical" ? " · !" : "";
        const label = order.atRisk
          ? (order.units - order.available) + " units short"
          : (recoveredIds.has(order.id)
            ? order.units + " units saved"
            : (projectedIds.has(order.id) ? order.units + " units in transit" : order.units + " units covered"));
        return el("div", "slot " + tone,
          el("div", "slot-id", el("strong", "", order.id + flag), el("time", "", order.due.slice(11, 16))),
          el("span", "", label),
        );
      }));
    }));
  });
  return panel("Shortage timeline", table(headers, rows, "Shortage timeline by shop and date", "timeline"));
}

function purchasingDecisionPanel({ scenario, rawScenario, state, refresh, feedback, switchWorkspace }) {
  const budgetInput = el("input", "");
  budgetInput.id = "scenario-budget";
  budgetInput.type = "number";
  budgetInput.min = "0";
  budgetInput.step = "20";
  budgetInput.value = String(scenario.budget);

  const backupQuote = scenario.quotes.find(q => q.source !== "depot");
  const etaInput = el("input", "");
  etaInput.id = "backup-eta";
  etaInput.type = "datetime-local";
  etaInput.value = backupQuote ? backupQuote.eta.slice(0, 16) : "";
  etaInput.disabled = !backupQuote;

  const applyControlsBtn = button("Update scenario limits", "btn-sm btn-accent", () => {
    const nextBudget = Number.parseInt(budgetInput.value, 10);
    if (!Number.isSafeInteger(nextBudget) || nextBudget < 0) {
      feedback.textContent = "Transportation budget must be 0 or greater.";
      return;
    }
    state.budget = nextBudget;
    if (backupQuote && etaInput.value) {
      state.quoteOverrides = state.quoteOverrides || {};
      state.quoteOverrides[backupQuote.id] = {
        ...(state.quoteOverrides[backupQuote.id] || {}),
        eta: etaInput.value,
      };
    }
    refresh(`Updated transportation budget to ${money.format(nextBudget)}${backupQuote && etaInput.value ? " and backup ETA to " + when(etaInput.value) : ""}.`);
  });

  const rec = generateRecoveryRecommendations(rawScenario, state);
  const planCards = rec.options.length
    ? rec.options.map(option => {
        const approveBtn = button(
          option.feasible ? `Approve option (${option.proposedTransfers.length} transfer${option.proposedTransfers.length === 1 ? "" : "s"})` : "Not feasible",
          option.feasible ? "btn-sm btn-ok" : "btn-sm",
          () => {
            for (const prop of option.proposedTransfers) {
              const nextNum = state.dispatches.length + 1;
              state.dispatches.push({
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
                note: `Approved from "${option.title}" in Purchasing`,
                sourceDeducted: false,
                destinationCredited: false,
                plannedRecovery: true,
                createdAt: new Date().toISOString(),
              });
            }
            refresh(`Approved "${option.title}": staged ${option.proposedTransfers.length} transfer(s) in Warehouse (dispatch & confirm receipt to complete recovery).`);
          },
        );
        approveBtn.disabled = !option.feasible;

        return el("div", "plan-card",
          el("div", "plan-head", el("strong", "", option.title), el("small", "muted", `Expected saved: ${option.expectedRecovered} · ETA ${when(option.etaSummary)}`)),
          el("div", "plan-stats",
            el("span", "", "Qty: "), el("strong", "number", `${option.totalUnits} u`),
            el("span", "", " · Cost: "), el("strong", "number", money.format(option.totalCost)),
            el("span", "", " · Budget left: "), el("strong", "number", money.format(option.remainingBudgetAfter)),
          ),
          el("p", "small-text muted", option.explanation),
          approveBtn,
        );
      })
    : [el("p", "empty", "No recovery transfers needed right now. All pickups are covered or already in transit.")];

  return panel("Manager decision workbench & intelligent recovery options",
    el("div", "action-bar",
      el("div", "action-bar-controls",
        field("Transport budget (INR)", budgetInput),
        field("Backup supplier ETA", etaInput),
        applyControlsBtn,
        button("Open Warehouse dispatch", "btn-sm", () => switchWorkspace("warehouse")),
        button("Open customer call list", "btn-sm", () => switchWorkspace("customers")),
      ),
    ),
    el("div", rec.options.length ? "plans-grid plans-grid-3" : "", ...planCards),
  );
}

function purchasingView(context) {
  const { scenario: rawScenario, state, shops, name, board, refresh, feedback, switchWorkspace } = context;
  const effective = effectiveScenario(rawScenario, state);
  const reservations = reconcileOrderReservations(rawScenario, state);
  const recovery = orderRecoverySummary(effective, state.cancelled, state.dispatches, reservations);
  const recoveredIds = new Set(recovery.recoveredOrders.map(o => o.id));
  const projectedIds = new Set(recovery.projectedRecoveredOrders.map(o => o.id));
  const risks = board.filter(order => order.atRisk);
  const first = risks[0];

  const toggle = button(state.cancelled ? "Reset supplier status" : "Record supplier cancellation", "primary");
  toggle.id = "supplier-toggle";
  toggle.addEventListener("click", () => {
    state.cancelled = !state.cancelled;
    refresh(state.cancelled ? "Supplier cancellation recorded." : "Original supplier schedule restored.", toggle.id);
  });

  const brief = el("div", "brief", el("strong", "brief-count", String(risks.length) + " / " + board.length),
    el("div", "", el("strong", "", "pickups at risk"),
      el("p", "", first ? "First shortage · " + name(first.location) + " · " + first.id + " (" + customerName(state, first.customerId) + ") · " + when(first.due) +
        " · " + (first.units - first.available) + " units short" : (board.length ? "All scheduled pickups are covered." : "No pickups scheduled."))),
    ...(recovery.recoveredOrders.length || recovery.projectedRecoveredOrders.length
      ? [el("span", "brief-recovered",
          `${recovery.recoveredOrders.length} received & saved · ${recovery.projectedRecoveredOrders.length} in-transit`)]
      : []),
  );
  brief.classList.toggle("has-risk", Boolean(first));
  brief.setAttribute("role", "status");

  const deliveries = effective.deliveries.map(delivery => [
    el("div", "", el("strong", "code", delivery.id), el("small", "", name(delivery.location))),
    el("div", "ledger-end", badge(deliveryCancelled(delivery, effective, state.cancelled) ? "Cancelled" : delivery.status,
      deliveryCancelled(delivery, effective, state.cancelled) ? "stock-red" : "neutral"),
    el("small", "", delivery.units + " units · " + when(delivery.eta))),
  ]);
  const quotes = effective.quotes.map(quote => [
    el("div", "", el("strong", "", name(quote.source)), el("small", "", quote.kind + " · " + quote.id),
      el("small", "", quote.destinations.map(name).join(" / "))),
    el("div", "ledger-end", el("strong", "", money.format(quote.costPerUnit) + " / unit"),
      el("small", "", quote.capacity + " total · " + when(quote.eta))),
  ]);

  return [
    heading("Purchasing", effective.supplier + (state.cancelled ? " · " + effective.days + "-day dispatch pause" : " · Dispatches scheduled"), toggle),
    brief,
    shortageTimeline(effective, shops, board, recoveredIds, projectedIds),
    purchasingDecisionPanel({ scenario: effective, rawScenario, state, refresh, feedback, switchWorkspace }),
    el("div", "columns",
      panel("Supplier deliveries", listing(deliveries, "No supplier deliveries.")),
      panel("Recovery quotes", el("p", "panel-note", money.format(effective.budget) + " budget · " +
        money.format(dispatchSpend(state.dispatches)) + " committed"),
      listing(quotes, "No quotes available."))),
  ];
}

function shopView({ scenario, state, shops, board, name, refresh, feedback, switchWorkspace }) {
  const effective = effectiveScenario(scenario, state);
  const reservations = reconcileOrderReservations(scenario, state);
  const recovery = orderRecoverySummary(effective, state.cancelled, state.dispatches, reservations);
  const recoveredIds = new Set(recovery.recoveredOrders.map(o => o.id));
  const projectedIds = new Set(recovery.projectedRecoveredOrders.map(o => o.id));
  const shop = shops.find(location => location.id === state.shop);
  if (!shop) return [heading("Shop pickup queue", "No shops in this scenario.")];

  const select = selector("shop-location", shops, shop.id);
  select.addEventListener("change", () => {
    state.shop = select.value;
    refresh("", select.id);
  });

  const shopInv = (state.inventory || []).find(i => !i.archived && i.warehouseId === shop.id && i.sku === "USB-C-1M");
  const physicalOnHand = shopInv ? shopInv.openingStock : shop.stock;

  const orders = board.filter(order => order.location === shop.id);
  const risks = orders.filter(order => order.atRisk).length;
  const rows = orders.map(order => {
    const rawOrder = (state.orders || []).find(o => o.id === order.id);
    const res = reservations.reservationsByOrderId.get(order.id);
    const actions = [];
    if (rawOrder && rawOrder.status !== "fulfilled" && rawOrder.status !== "cancelled") {
      if (res && res.reserved === order.units) {
        actions.push(button("Mark collected", "btn-sm btn-ok", () => {
          try {
            fulfillCustomerOrder(state, rawOrder, res);
            refresh(`Order ${order.id} collected by ${customerName(state, order.customerId)}; shop physical stock updated.`);
          } catch (err) {
            feedback.textContent = err.message;
          }
        }));
      } else {
        actions.push(button("Request transfer", "btn-sm btn-accent", () => {
          state.destination = shop.id;
          state.trfTo = shop.id;
          switchWorkspace("warehouse", `Selected ${shop.name} for stock transfer (${order.id}).`);
        }));
      }
    } else if (rawOrder?.status === "fulfilled") {
      actions.push(el("span", "muted small-text", "Collected"));
    }

    return el("tr", "",
      el("td", "code", order.id),
      el("td", "", customerName(state, order.customerId),
        ...(order.priority === "critical" ? [el("span", "mini-tag tag-risk", "Cannot slip")] : [])),
      el("td", "", when(order.due)),
      el("td", "number", String(order.units)),
      el("td", "number", String(order.available)),
      el("td", "", reservationChip(res, order.status)),
      el("td", "", pickupStatus(order, recoveredIds, projectedIds)),
      el("td", "actions-cell", ...actions),
    );
  });

  const incoming = activeDispatches(state.dispatches).filter(dispatch => dispatch.location === shop.id).map(dispatch => [
    el("div", "",
      el("strong", "code", dispatch.transferId || dispatch.id),
      el("small", "", `${name(dispatch.source)} · ${dispatch.driver || "Driver assigned"}`)),
    el("div", "ledger-end",
      dispatchStageBadge(dispatch.status),
      el("strong", "", " " + dispatch.units + " units"),
      el("small", "", "ETA " + when(dispatch.eta))),
  ]);

  return [
    heading("Shop pickup queue", `${shop.name} · ${physicalOnHand} physical units on hand`, el("div", "inline-field", field("Shop", select))),
    panel("Pickup commitments", el("p", "panel-note", (orders.length - risks) + " projected covered · " + risks + " at risk"),
      rows.length ? table(["Order", "Customer", "Pickup deadline", "Units needed", "Projected avail", "Physical reservation", "Stock check", "Action"],
        rows, shop.name + " pickup commitments") : el("p", "empty", "No pickups for this shop.")),
    panel("Warehouse transfers", listing(incoming, "No manual transfers to this shop.")),
  ];
}

async function start() {
  const feedback = document.querySelector("#feedback");
  const workspace = document.querySelector("#workspace");
  const switcher = document.querySelector("#switch");
  const resetBtn = document.querySelector("#reset-demo");

  try {
    const response = await fetch("./data/pickups.json", { cache: "no-store" });
    if (!response.ok) throw new Error("Could not read data/pickups.json.");
    const scenario = await response.json();
    const shops = scenario.locations.filter(location => location.kind === "shop");
    const warehouses = scenario.locations.filter(location => location.kind === "warehouse");
    const names = new Map(scenario.locations.map(location => [location.id, location.name]));
    const name = id => names.get(id) ?? id;

    let state = loadState(scenario);
    const views = {
      purchasing: purchasingView,
      shop: shopView,
      warehouse: warehouseView,
      customers: customersView,
    };

    document.querySelector("#scenario").textContent = scenario.name;
    document.querySelector("#product").textContent = scenario.product;
    const days = timelineDays(scenario, scenario.orders);
    document.querySelector("#date-range").textContent = days.length
      ? date.format(localDate(days[0])) + " – " + date.format(localDate(days.at(-1))) : "";

    function switchWorkspace(targetView, message = "") {
      if (!views[targetView]) return;
      switcher.value = targetView;
      state.activeView = targetView;
      refresh(message);
    }

    function refresh(message = "", focusId) {
      const prevEl = document.activeElement;
      const prevId = prevEl?.id;
      const selStart = typeof prevEl?.selectionStart === "number" ? prevEl.selectionStart : null;
      const selEnd = typeof prevEl?.selectionEnd === "number" ? prevEl.selectionEnd : null;

      state.activeView = switcher.value;
      saveState(state);
      const effective = effectiveScenario(scenario, state);
      const board = pickupBoard(effective, state.cancelled, state.dispatches);
      const view = views[switcher.value] || purchasingView;
      workspace.replaceChildren(...view({
        scenario,
        state,
        shops,
        warehouses,
        name,
        board,
        refresh,
        feedback,
        switchWorkspace,
      }));
      feedback.textContent = message;
      if (focusId) {
        const target = document.getElementById(focusId);
        if (target) {
          target.focus();
          if (focusId === prevId && selStart !== null && typeof target.setSelectionRange === "function") {
            try { target.setSelectionRange(selStart, selEnd ?? selStart); } catch {}
          }
        }
      }
    }

    if (resetBtn) {
      resetBtn.addEventListener("click", () => {
        state = clearState(scenario);
        switcher.value = "purchasing";
        refresh("Demo data reset to initial pickups.json state.");
      });
    }

    switcher.value = views[state.activeView] ? state.activeView : "purchasing";
    refresh();
    document.querySelector("#context").hidden = false;
    switcher.disabled = false;
    switcher.addEventListener("change", () => refresh());
  } catch (error) {
    feedback.textContent = "Pickup data did not load. Check data/pickups.json and serve this folder over HTTP.";
    feedback.classList.add("error");
    console.error(error);
  }
}

if (typeof document !== "undefined") start();
