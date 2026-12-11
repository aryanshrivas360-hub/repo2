from html import escape


def shortage_overview(network, balances, render_table):
    flagged = [balance for balance in balances if balance.first_short is not None]
    if not flagged:
        return "<p>No shortages in this window.</p>"

    rows = []
    for balance in sorted(flagged, key=lambda item: (item.first_short, -item.missed, item.product)):
        first = balance.rows[balance.first_short - 1]
        location = network.warehouses[balance.warehouse].name
        product = network.products[balance.product]
        rows.append((location, product.code, first.date, first.missed, balance.missed))
    return render_table(("Warehouse", "SKU", "First short date", "Missed that day", "Total missed"), rows)


def catalogue(network, render_table):
    rows = []
    for product in network.products.values():
        supplier = network.suppliers[product.supplier]
        rows.append((product.code, product.name, product.pack, supplier.name, supplier.lead_days))
    return render_table(("SKU", "Product", "Pack", "Usual supplier", "Lead days"), rows)


def warehouse_index(network, balances):
    counts = dict.fromkeys(network.warehouses, 0)
    for balance in balances:
        counts[balance.warehouse] += 1
    parts = [
        f"{escape(site.name)} ({counts[code]})"
        for code, site in network.warehouses.items()
    ]
    return ", ".join(parts) or "No warehouses"
