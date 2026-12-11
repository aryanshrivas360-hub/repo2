const STORAGE_KEY = "synapse_save_orders_v2";

function defaultCustomers() {
  return [
    {
      id: "C-101",
      name: "Aarav Mehta",
      company: "Malwa Tech Traders",
      phone: "+91 98260 11204",
      email: "aarav@malwatech.in",
      tier: "VIP",
      preferredShop: "rau",
      notes: "Prefers morning confirmation call before bulk cable pickups.",
    },
    {
      id: "C-102",
      name: "Priya Joshi",
      company: "Vijay Nagar Office Hub",
      phone: "+91 98260 22418",
      email: "priya@vnofficehub.in",
      tier: "Business",
      preferredShop: "vijay",
      notes: "Weekly workstation replenishment account.",
    },
    {
      id: "C-103",
      name: "Rohan Kulkarni",
      company: "Holkar Campus Store",
      phone: "+91 98260 33901",
      email: "rohan@holkarcampus.in",
      tier: "VIP",
      preferredShop: "rau",
      notes: "Lab event deadline; cannot slip past 26 Mar midday.",
    },
    {
      id: "C-104",
      name: "Sneha Verma",
      company: "AB Road Systems",
      phone: "+91 98260 44120",
      email: "sneha@abroadsys.in",
      tier: "Retail",
      preferredShop: "vijay",
      notes: "Flexible to shift pickup window by 4-6 hours if notified.",
    },
    {
      id: "C-105",
      name: "Vikram Patel",
      company: "Rajwada Electronics",
      phone: "+91 98260 55890",
      email: "vikram@rajwadaelec.in",
      tier: "VIP",
      preferredShop: "rau",
      notes: "High-volume reseller; prioritizes partial fill over delay.",
    },
    {
      id: "C-106",
      name: "Ananya Sharma",
      company: "Scheme 54 Studio",
      phone: "+91 98260 66312",
      email: "ananya@scheme54.in",
      tier: "Business",
      preferredShop: "vijay",
      notes: "Send SMS/WhatsApp update if ETA moves.",
    },
  ];
}

function defaultWarehouses(scenario) {
  const rau = scenario.locations.find(l => l.id === "rau");
  const vijay = scenario.locations.find(l => l.id === "vijay");
  const depot = scenario.locations.find(l => l.id === "depot");

  return [
    {
      id: "depot",
      name: depot?.name || "Indore warehouse",
      kind: "warehouse",
      location: "AB Road · Indore Central",
      capacity: 250,
      status: "Operational",
    },
    {
      id: "pithampur",
      name: "Pithampur hub",
      kind: "warehouse",
      location: "Sector III · Pithampur Industrial Area",
      capacity: 300,
      status: "Operational",
    },
    {
      id: "sanwer",
      name: "Sanwer hub",
      kind: "warehouse",
      location: "Sanwer Road Logistics Park",
      capacity: 200,
      status: "Operational",
    },
    {
      id: "rau",
      name: rau?.name || "Rau shop",
      kind: "shop",
      location: "Rau Circle · Indore",
      capacity: 80,
      status: "Operational",
    },
    {
      id: "vijay",
      name: vijay?.name || "Vijay Nagar shop",
      kind: "shop",
      location: "Vijay Nagar Square · Indore",
      capacity: 80,
      status: "Operational",
    },
  ];
}

function defaultInventory(scenario) {
  const now = scenario.start + "T08:00";
  const depot = scenario.locations.find(loc => loc.id === "depot")?.stock ?? 12;
  const rau = scenario.locations.find(loc => loc.id === "rau")?.stock ?? 10;
  const vijay = scenario.locations.find(loc => loc.id === "vijay")?.stock ?? 10;

  return [
    {
      id: "INV-01",
      sku: "USB-C-1M",
      name: scenario.product || "USB-C cable · 1 m",
      category: "Cables",
      warehouseId: "depot",
      openingStock: depot,
      manualReserved: 0,
      damaged: 0,
      reorderLevel: 10,
      unitPrice: 299,
      archived: false,
      lastUpdated: now,
      isScenarioPrimary: true,
    },
    {
      id: "INV-02",
      sku: "USB-C-1M",
      name: scenario.product || "USB-C cable · 1 m",
      category: "Cables",
      warehouseId: "pithampur",
      openingStock: 18,
      manualReserved: 0,
      damaged: 1,
      reorderLevel: 8,
      unitPrice: 299,
      archived: false,
      lastUpdated: now,
      isScenarioPrimary: false,
    },
    {
      id: "INV-03",
      sku: "USB-C-1M",
      name: scenario.product || "USB-C cable · 1 m",
      category: "Cables",
      warehouseId: "sanwer",
      openingStock: 8,
      manualReserved: 2,
      damaged: 0,
      reorderLevel: 8,
      unitPrice: 299,
      archived: false,
      lastUpdated: now,
      isScenarioPrimary: false,
    },
    {
      id: "INV-04",
      sku: "USB-C-1M",
      name: scenario.product || "USB-C cable · 1 m",
      category: "Cables",
      warehouseId: "rau",
      openingStock: rau,
      manualReserved: 0,
      damaged: 0,
      reorderLevel: 6,
      unitPrice: 299,
      archived: false,
      lastUpdated: now,
      isScenarioPrimary: false,
    },
    {
      id: "INV-05",
      sku: "USB-C-1M",
      name: scenario.product || "USB-C cable · 1 m",
      category: "Cables",
      warehouseId: "vijay",
      openingStock: vijay,
      manualReserved: 0,
      damaged: 0,
      reorderLevel: 6,
      unitPrice: 299,
      archived: false,
      lastUpdated: now,
      isScenarioPrimary: false,
    },
    {
      id: "INV-06",
      sku: "USB-C-2M",
      name: "USB-C cable · 2 m",
      category: "Cables",
      warehouseId: "depot",
      openingStock: 26,
      manualReserved: 4,
      damaged: 2,
      reorderLevel: 10,
      unitPrice: 399,
      archived: false,
      lastUpdated: now,
      isScenarioPrimary: false,
    },
    {
      id: "INV-07",
      sku: "ADP-20W",
      name: "20W Fast Charger",
      category: "Power",
      warehouseId: "depot",
      openingStock: 8,
      manualReserved: 3,
      damaged: 1,
      reorderLevel: 8,
      unitPrice: 699,
      archived: false,
      lastUpdated: now,
      isScenarioPrimary: false,
    },
    {
      id: "INV-08",
      sku: "ADP-45W",
      name: "45W GaN Adapter",
      category: "Power",
      warehouseId: "depot",
      openingStock: 0,
      manualReserved: 0,
      damaged: 2,
      reorderLevel: 6,
      unitPrice: 1299,
      archived: false,
      lastUpdated: now,
      isScenarioPrimary: false,
    },
    {
      id: "INV-09",
      sku: "HUB-4P",
      name: "4-Port USB-C Hub",
      category: "Adapters",
      warehouseId: "pithampur",
      openingStock: 18,
      manualReserved: 2,
      damaged: 0,
      reorderLevel: 6,
      unitPrice: 899,
      archived: false,
      lastUpdated: now,
      isScenarioPrimary: false,
    },
    {
      id: "INV-10",
      sku: "HDMI-2M",
      name: "HDMI 2.1 Cable · 2 m",
      category: "Cables",
      warehouseId: "sanwer",
      openingStock: 14,
      manualReserved: 0,
      damaged: 1,
      reorderLevel: 10,
      unitPrice: 499,
      archived: false,
      lastUpdated: now,
      isScenarioPrimary: false,
    },
  ];
}

function defaultMovements(inventory) {
  return inventory.map((item, idx) => ({
    id: "MOV-" + String(idx + 1).padStart(4, "0"),
    inventoryId: item.id,
    sku: item.sku,
    productName: item.name,
    warehouseId: item.warehouseId,
    type: "Opening Balance",
    delta: item.openingStock,
    balanceAfter: item.openingStock,
    referenceId: "INIT",
    note: "Initial shift opening stock",
    timestamp: item.lastUpdated || new Date().toISOString(),
  }));
}

function defaultOrders(scenario) {
  const customerOrderMap = {
    "PU-214": { customerId: "C-101", priority: "standard" },
    "PU-215": { customerId: "C-102", priority: "standard" },
    "PU-216": { customerId: "C-103", priority: "critical" },
    "PU-217": { customerId: "C-104", priority: "standard" },
    "PU-218": { customerId: "C-105", priority: "critical" },
    "PU-219": { customerId: "C-106", priority: "standard" },
  };

  return scenario.orders.map((order, index) => {
    const meta = customerOrderMap[order.id] || {
      customerId: "C-" + String(101 + (index % 6)),
      priority: "standard",
    };
    return {
      ...order,
      skuId: "USB-C-1M",
      customerId: meta.customerId,
      priority: meta.priority,
      status: "active",
      originalDue: order.due,
      notes: "",
      callLog: [],
    };
  });
}

export function appendMovement(state, entry) {
  state.movements = state.movements || [];
  const next = state.movements.length + 1;
  state.movements.unshift({
    id: "MOV-" + String(next).padStart(4, "0"),
    timestamp: new Date().toISOString(),
    ...entry,
  });
}

export function fulfillCustomerOrder(state, order, reservation) {
  if (!order || order.status === "fulfilled" || order.status === "cancelled") {
    throw new Error("Order cannot be fulfilled in its current state.");
  }
  const sku = order.skuId || "USB-C-1M";
  const shopItem = (state.inventory || []).find(
    i => !i.archived && i.warehouseId === order.location && i.sku === sku,
  );
  if (!shopItem) {
    throw new Error("No physical shop inventory record found for this order.");
  }
  if (reservation && reservation.reserved < order.units) {
    throw new Error(
      `Only ${reservation.reserved} of ${order.units} units physically reserved at shop. Receive incoming transfer before collection.`,
    );
  }
  if (shopItem.openingStock < order.units) {
    throw new Error(`Insufficient physical inventory (${shopItem.openingStock} on hand) to fulfill ${order.units} units.`);
  }
  shopItem.openingStock -= order.units;
  shopItem.lastUpdated = new Date().toISOString();
  order.status = "fulfilled";
  order.fulfilledAt = new Date().toISOString();

  appendMovement(state, {
    inventoryId: shopItem.id,
    sku: shopItem.sku,
    productName: shopItem.name,
    warehouseId: shopItem.warehouseId,
    type: "Order Fulfilled",
    delta: -order.units,
    balanceAfter: shopItem.openingStock,
    referenceId: order.id,
    note: `Collected by customer (${order.customerId || "Walk-in"})`,
  });
}

export function createInitialState(scenario) {
  const shops = scenario.locations.filter(location => location.kind === "shop");
  const warehouses = defaultWarehouses(scenario);
  const inventory = defaultInventory(scenario);

  return {
    version: 2,
    activeView: "purchasing",
    cancelled: false,
    shop: shops[0]?.id || "rau",
    quote: scenario.quotes[0]?.id || "Q-17",
    destination: shops[0]?.id || "rau",
    budget: scenario.budget,
    quoteOverrides: {},
    dispatches: [],
    inboundShipments: [
      {
        id: "INB-101",
        skuId: "ADP-45W",
        name: "45W GaN Adapter",
        warehouseId: "depot",
        supplier: "Palasia Electrical Wholesale",
        units: 10,
        eta: scenario.start + "T18:00",
        status: "in_transit",
      },
    ],
    warehouses,
    warehouseFilter: "all",
    editingWarehouseId: "",
    inventorySearch: "",
    inventoryHealthFilter: "all",
    showArchivedInventory: false,
    selectedInventoryId: "INV-01",
    historyInventoryId: "",
    editingProductId: "",
    printDispatchId: "",
    confirmReceiptId: "",
    inventory,
    movements: defaultMovements(inventory),
    customers: defaultCustomers(),
    orders: defaultOrders(scenario),
    orderFilterShop: "all",
    orderFilterStatus: "all",
    orderSearch: "",
    selectedOrderId: "",
  };
}

export function loadState(scenario) {
  const fallback = createInitialState(scenario);
  if (typeof localStorage === "undefined") return fallback;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || parsed.version !== 2) return fallback;
    return {
      ...fallback,
      ...parsed,
      warehouses: Array.isArray(parsed.warehouses) && parsed.warehouses.length ? parsed.warehouses : fallback.warehouses,
      inventory: Array.isArray(parsed.inventory) && parsed.inventory.length ? parsed.inventory : fallback.inventory,
      movements: Array.isArray(parsed.movements) ? parsed.movements : fallback.movements,
      customers: Array.isArray(parsed.customers) && parsed.customers.length ? parsed.customers : fallback.customers,
      orders: Array.isArray(parsed.orders) && parsed.orders.length ? parsed.orders : fallback.orders,
      dispatches: Array.isArray(parsed.dispatches) ? parsed.dispatches : [],
      inboundShipments: Array.isArray(parsed.inboundShipments) ? parsed.inboundShipments : fallback.inboundShipments,
      quoteOverrides: parsed.quoteOverrides && typeof parsed.quoteOverrides === "object" ? parsed.quoteOverrides : {},
    };
  } catch {
    return fallback;
  }
}

export function saveState(state) {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch (error) {
    console.warn("Could not persist state to localStorage:", error);
  }
}

export function clearState(scenario) {
  if (typeof localStorage !== "undefined") {
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch {
      // Ignore storage errors
    }
  }
  return createInitialState(scenario);
}
