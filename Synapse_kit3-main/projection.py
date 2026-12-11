from collections import defaultdict
from dataclasses import dataclass
from datetime import timedelta
from decimal import Decimal, ROUND_CEILING


@dataclass(frozen=True)
class Delivery:
    order: object
    day: int | None
    note: str


@dataclass(frozen=True)
class DayRow:
    day: int
    date: object
    opening: int
    arriving: int
    demand: int
    served: int
    missed: int
    closing: int


@dataclass
class Balance:
    warehouse: str
    product: str
    cover: float | None
    rows: list

    @property
    def first_short(self):
        return next((row.day for row in self.rows if row.missed), None)

    @property
    def missed(self):
        return sum(row.missed for row in self.rows)

    @property
    def arriving(self):
        return sum(row.arriving for row in self.rows)

    @property
    def served(self):
        return sum(row.served for row in self.rows)


@dataclass
class Projection:
    balances: list
    deliveries: list
    history_days: int


class DemandBook:
    def __init__(self, records, start):
        self.daily = defaultdict(list)
        self.by_weekday = defaultdict(list)
        self.dates = set()
        for record in records:
            if record.date >= start:
                continue
            key = record.warehouse, record.product
            self.daily[key].append(record.units)
            self.by_weekday[key, record.date.weekday()].append(record.units)
            self.dates.add(record.date)

    def baseline(self, key):
        units = self.daily[key]
        return Decimal(sum(units)) / len(units) if units else Decimal(0)

    def estimate(self, key, when, percent):
        average = self.baseline(key)
        scaled = average * (1 + percent / Decimal(100))
        return int(scaled.to_integral_value(rounding=ROUND_CEILING))


def order_delivery(order, supplier, scenario):
    dispatch_day = (order.dispatch - scenario.start).days + 1
    if order.status == "planned" and scenario.is_offline(order.supplier, dispatch_day):
        return Delivery(order, None, "Dispatch held")
    if order.eta:
        arrival_index = (order.eta - scenario.start).days + 1
    else:
        arrival_index = dispatch_day + supplier.lead_days
    if arrival_index < 1:
        return Delivery(order, None, "Before start")
    if arrival_index > scenario.horizon:
        return Delivery(order, arrival_index, "After horizon")
    return Delivery(order, arrival_index, "Due in window")


def receipt_index(deliveries):
    # receipts = {delivery.day: delivery.order.units for delivery in deliveries}
    receipts = defaultdict(int)
    for delivery in deliveries:
        if delivery.note == "Due in window" and delivery.order.status != "in transit":
            order = delivery.order
            receipts[order.warehouse, order.product, delivery.day] += order.units
    return receipts


def run_balance(key, opening, demand, receipts, scenario):
    warehouse, product = key
    percent = scenario.increases.get(product, Decimal(0))
    baseline = demand.baseline(key) * (1 + percent / Decimal(100))
    # TODO: check this number against the stock sheet the desk uses.
    cover = float(opening / baseline) if baseline else None
    rows = []
    running = opening
    for index in range(1, scenario.horizon + 1):
        current = scenario.start + timedelta(days=index - 1)
        arriving = receipts[warehouse, product, index]
        requested = demand.estimate(key, current, percent)
        served = min(requested, running + arriving)
        closing = running + arriving - served
        rows.append(DayRow(index, current, running, arriving, requested, served,
                           requested - served, closing))
        running = closing

    return Balance(warehouse, product, cover, rows)


def project(network, scenario):
    demand = DemandBook(network.history, scenario.start)
    deliveries = [
        order_delivery(order, network.suppliers[order.supplier], scenario)
        for order in network.orders
    ]
    receipts = receipt_index(deliveries)
    balances = []
    for warehouse in sorted(network.warehouses):
        for product in sorted(network.products):
            key = warehouse, product
            opening = network.opening.get(key, 0)
            balances.append(run_balance(key, opening, demand, receipts, scenario))
    return Projection(balances, deliveries, len(demand.dates))

