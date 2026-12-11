from datetime import timedelta
from html import escape

from stock_report import catalogue, shortage_overview, warehouse_index


def cover_text(balance):
    return f"{balance.cover:.1f} d" if balance.cover is not None else "No demand"


def print_summary(network, scenario, projection):
    supplier = network.suppliers[scenario.supplier]
    print(f"{scenario.name} | {scenario.start} | {scenario.horizon} days")
    print(
        f"{supplier.code} offline D{scenario.offline_day} for {scenario.offline_days} days"
        f" | Lead time {supplier.lead_days} days"
    )
    print(f"{'Warehouse':<14} {'SKU':<6} {'Cover':>10} {'Received':>9} {'Missed':>8}  First short")
    for balance in projection.balances:
        warehouse = network.warehouses[balance.warehouse].name
        first = f"D{balance.first_short}" if balance.first_short else "-"
        print(
            f"{warehouse:<14} {balance.product:<6} {cover_text(balance):>10}"
            f" {balance.arriving:>9} {balance.missed:>8}  {first}"
        )
    flagged = sum(balance.first_short is not None for balance in projection.balances)
    print(f"{flagged} of {len(projection.balances)} stock lines flagged")


def table(headers, rows):
    head = "".join(f"<th scope='col'>{escape(str(value))}</th>" for value in headers)
    body = []
    for row in rows:
        cells = "".join(f"<td>{escape(str(value))}</td>" for value in row)
        body.append(f"<tr>{cells}</tr>")
    if not body:
        body.append(f"<tr><td colspan='{len(headers)}'>Nothing to show</td></tr>")
    return f"<div class='scroll'><table><thead><tr>{head}</tr></thead><tbody>{''.join(body)}</tbody></table></div>"


def balance_name(network, balance):
    warehouse = network.warehouses[balance.warehouse].name
    product = network.products[balance.product]
    return f"{warehouse} / {product.code} {product.name}"


def balance_table(network, projection):
    rows = []
    for balance in projection.balances:
        first = f"Day {balance.first_short}" if balance.first_short else "—"
        rows.append((balance_name(network, balance), cover_text(balance), balance.arriving,
                     balance.served, balance.missed, first))
    return table(("Stock line", "Opening cover", "Received", "Served", "Missed", "First short"), rows)


def order_table(network, projection):
    rows = []
    for delivery in projection.deliveries:
        order = delivery.order
        site = network.warehouses[order.warehouse].name
        arrival = f"D{delivery.day}" if delivery.day else "—"
        rows.append((order.code, site, order.product, order.supplier, order.units,
                     order.status, arrival, delivery.note))
    return table(("Order", "Warehouse", "SKU", "Supplier", "Units", "Status", "Arrival", "Note"), rows)


def daily_tables(network, projection):
    # TODO: ask if the desk wants the day tables expanded by default.
    sections = []
    for balance in projection.balances:
        name = escape(balance_name(network, balance))
        rows = [
            (row.day, row.date, row.opening, row.arriving, row.demand, row.served,
             row.missed, row.closing)
            for row in balance.rows
        ]
        summary = f"{name} · {balance.missed} missed"
        if balance.first_short is not None:
            summary += f" · first short D{balance.first_short}"
        ledger = table(("Day", "Date", "Open", "In", "Demand", "Served", "Missed", "Close"), rows)
        sections.append(f"<details><summary>{summary}</summary>{ledger}</details>")
    return "\n".join(sections) or "<p>No stock lines.</p>"


STYLE = """
:root { color-scheme: light; font-family: system-ui,sans-serif; color: #202723; }
body { margin: 0; background: #eef1ed; }
main { max-width: 78rem; padding: 2rem 1rem 4rem; margin: auto; }
header { border-left: .4rem solid #1b6554; padding-left: 1rem; }
h1 { margin: .25rem 0; }
h2 { font-size: 1.2rem; }
p { line-height: 1.5; }
nav { display: flex; flex-wrap: wrap; gap: .8rem; margin: 1rem 0; }
nav a { color: #175747; }
section { background: white; padding: 1rem; margin-top: 1rem; border-radius: .5rem; }
table { width: 100%; border-collapse: collapse; }
th, td { text-align: left; padding: .4rem .65rem; border-bottom: 1px solid #dfebdf; }
th { background: #e5f2ea; }
.scroll { overflow-x: auto; }
details { padding: .55rem 0; border-top: 1px solid #dfebdf; }
summary { cursor: pointer; }
@media print { body { background: white; } nav { display: none; } section { padding: 0; } }
"""


def write_report(path, network, scenario, projection):
    title = escape(scenario.name)
    supplier = network.suppliers[scenario.supplier]
    supplier_name = escape(f"{supplier.code} {supplier.name}")
    dates = f"{scenario.start} to {scenario.start + timedelta(days=scenario.horizon - 1)}"
    missed = sum(balance.missed for balance in projection.balances)
    flagged = sum(balance.first_short is not None for balance in projection.balances)
    adjustments = ", ".join(f"{code} +{pct}%" for code, pct in scenario.increases.items())
    page = f"""<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{title} | Disruption Planner</title>
<style>{STYLE}</style>
<main>
<header>
<h1>{title}</h1>
<p>{dates} · {projection.history_days} days of sales history</p>
<p>{supplier_name} offline from day {scenario.offline_day} for {scenario.offline_days} days.
Regular lead time {supplier.lead_days} days. Demand adjustments: {escape(adjustments or 'none')}.</p>
<p><strong>{flagged} stock lines flagged · {missed} units missed</strong></p>
</header>
<nav aria-label="Report sections"><a href="#stock">Stock</a><a href="#orders">Orders</a><a href="#days">Day by day</a></nav>
<section id="stock"><h2>Stock by warehouse</h2><h3>Shortages</h3>{shortage_overview(network, projection.balances, table)}<h3>All stock lines</h3><p>{warehouse_index(network, projection.balances)}</p>
<p>Opening cover uses opening stock and average demand. Daily receipts are available before demand.</p>
{balance_table(network, projection)}</section>
<section><h2>Product and supplier list</h2>{catalogue(network, table)}</section>
<section id="orders"><h2>Purchase orders</h2>{order_table(network, projection)}</section>
<section id="days"><h2>Day by day</h2>{daily_tables(network, projection)}</section>
</main>
</html>
"""
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(page, encoding="utf-8")


