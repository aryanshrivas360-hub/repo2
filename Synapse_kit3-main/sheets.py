import csv
import json
from dataclasses import dataclass
from datetime import date
from decimal import Decimal, InvalidOperation
from pathlib import Path


class InputError(ValueError):
    pass


@dataclass(frozen=True)
class Supplier:
    code: str
    name: str
    lead_weeks: int

    @property
    def lead_days(self):
        return self.lead_weeks


@dataclass(frozen=True)
class Product:
    code: str
    name: str
    pack: str
    supplier: str


@dataclass(frozen=True)
class Warehouse:
    code: str
    name: str


@dataclass(frozen=True)
class Sale:
    date: date
    warehouse: str
    product: str
    units: int


@dataclass(frozen=True)
class Order:
    code: str
    warehouse: str
    product: str
    supplier: str
    units: int
    dispatch: date
    eta: date | None
    status: str


@dataclass
class Network:
    suppliers: dict
    products: dict
    warehouses: dict
    opening: dict
    history: list
    orders: list


@dataclass(frozen=True)
class Scenario:
    name: str
    start: date
    horizon: int
    supplier: str
    offline_day: int
    offline_days: int
    increases: dict

    def is_offline(self, supplier, day):
        return (
            supplier == self.supplier
            and self.offline_day <= day < self.offline_day + self.offline_days
        )


def sheet(folder, name, fields):
    path = folder / f"{name}.csv"
    with path.open(encoding="utf-8-sig", newline="") as stream:
        reader = csv.DictReader(stream)
        if reader.fieldnames is None:
            return
        missing = set(fields) - set(reader.fieldnames)
        if missing:
            raise InputError(f"{path.name} needs columns: {', '.join(sorted(missing))}")
        try:
            for row in reader:
                if None in row or any(row[key] is None for key in fields):
                    raise InputError("row has the wrong number of cells")
                yield {key: row[key].strip() for key in fields}
        except (csv.Error, InputError) as exc:
            raise InputError(f"{path.name}, row {reader.line_num}: {exc}") from exc


def required(value, label):
    if not isinstance(value, str) or not value.strip():
        raise InputError(f"{label} is required")
    return value.strip()


def whole(value, label, minimum=0):
    if type(value) is int:
        number = value
    elif isinstance(value, str) and value.isdecimal():
        number = int(value)
    else:
        raise InputError(f"{label} must be a whole number")
    if number < minimum:
        raise InputError(f"{label} must be at least {minimum}")
    return number


def day(value, label):
    try:
        return date.fromisoformat(value)
    except (TypeError, ValueError) as exc:
        raise InputError(f"{label} needs a date like 2027-03-23") from exc


def ref(code, entries, label):
    if not isinstance(code, str) or code not in entries:
        raise InputError(f"Unknown {label} {code!r}")
    return code


def add_once(entries, key, value, label):
    if key in entries:
        raise InputError(f"Repeated {label}: {key}")
    entries[key] = value


def read_catalogue(folder):
    suppliers = {}
    for row in sheet(folder, "suppliers", ("id", "name", "lead_weeks")):
        code = required(row["id"], "supplier id")
        supplier = Supplier(code, required(row["name"], code), whole(row["lead_weeks"], code, 1))
        add_once(suppliers, code, supplier, "supplier")

    products = {}
    for row in sheet(folder, "products", ("id", "name", "pack", "supplier")):
        code = required(row["id"], "product id")
        supply = ref(row["supplier"], suppliers, "supplier")
        product = Product(code, required(row["name"], code), required(row["pack"], code), supply)
        add_once(products, code, product, "product")

    warehouses = {}
    for row in sheet(folder, "warehouses", ("id", "name")):
        code = required(row["id"], "warehouse id")
        add_once(warehouses, code, Warehouse(code, required(row["name"], code)), "warehouse")
    return suppliers, products, warehouses


def stock_key(row, warehouses, products):
    warehouse = ref(row["warehouse"], warehouses, "warehouse")
    product = ref(row["product"], products, "product")
    return warehouse, product


def read_opening(folder, warehouses, products):
    opening = {}
    for row in sheet(folder, "stock", ("warehouse", "product", "units")):
        key = stock_key(row, warehouses, products)
        add_once(opening, key, whole(row["units"], str(key)), "stock balance")
    return opening


def read_history(folder, warehouses, products):
    history = {}
    for row in sheet(folder, "demand", ("date", "warehouse", "product", "units")):
        warehouse, product = stock_key(row, warehouses, products)
        when = day(row["date"], "demand date")
        units = whole(row["units"], "demand units")
        sale = Sale(when, warehouse, product, units)
        add_once(history, (warehouse, product, when), sale, "daily demand")
    return list(history.values())


def read_orders(folder, warehouses, products, suppliers):
    orders = {}
    columns = ("id", "warehouse", "product", "supplier", "units", "dispatch", "eta", "status")
    for row in sheet(folder, "orders", columns):
        code = required(row["id"], "order id")
        warehouse, product = stock_key(row, warehouses, products)
        supplier = ref(row["supplier"], suppliers, "supplier")
        dispatch = day(row["dispatch"], f"{code} dispatch")
        eta = day(row["eta"], f"{code} ETA") if row["eta"] else None
        status = row["status"]
        if status not in {"planned", "in transit"}:
            raise InputError(f"{code} status must be planned or in transit")
        if status == "in transit" and eta is None:
            raise InputError(f"{code} needs an ETA")
        if eta and eta < dispatch:
            raise InputError(f"{code} ETA is earlier than dispatch")
        order = Order(code, warehouse, product, supplier, whole(row["units"], code, 1),
                      dispatch, eta, status)
        add_once(orders, code, order, "purchase order")
    return list(orders.values())


def read_network(folder: Path):
    suppliers, products, warehouses = read_catalogue(folder)
    return Network(
        suppliers,
        products,
        warehouses,
        read_opening(folder, warehouses, products),
        read_history(folder, warehouses, products),
        read_orders(folder, warehouses, products, suppliers),
    )


def read_increases(value, network):
    if not isinstance(value, dict):
        raise InputError("demand_increase_pct must be an object keyed by product")
    increases = {}
    for product, raw in value.items():
        ref(product, network.products, "product")
        if isinstance(raw, bool):
            raise InputError(f"Bad demand increase for {product}")
        try:
            percent = Decimal(str(raw))
        except InvalidOperation as exc:
            raise InputError(f"Bad demand increase for {product}") from exc
        if not percent.is_finite() or percent < 0 or percent > 1000:
            raise InputError(f"Demand increase for {product} must be 0 to 1000 percent")
        increases[product] = percent
    return increases


def read_scenario(path, network):
    with path.open(encoding="utf-8-sig") as stream:
        try:
            raw = json.load(stream)
        except json.JSONDecodeError as exc:
            raise InputError(f"{path.name}, line {exc.lineno}: {exc.msg}") from exc
    if not isinstance(raw, dict):
        raise InputError("Scenario must be a JSON object")
    start = day(raw.get("start"), "start")
    horizon = whole(raw.get("horizon"), "horizon", 1)
    offline_day = whole(raw.get("offline_day"), "offline_day", 1)
    if horizon > 366 or offline_day > horizon:
        raise InputError("Use a horizon of 1 to 366 days with the shutdown starting in it")
    if (date.max - start).days < horizon - 1:
        raise InputError("Horizon goes beyond the calendar")
    return Scenario(
        required(raw.get("name"), "scenario name"),
        start,
        horizon,
        ref(raw.get("supplier"), network.suppliers, "supplier"),
        offline_day,
        whole(raw.get("offline_days"), "offline_days"),
        read_increases(raw.get("demand_increase_pct", {}), network),
    )
