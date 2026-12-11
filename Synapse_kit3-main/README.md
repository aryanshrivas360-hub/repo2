# Save the Orders

The pickup desk is for a retailer with orders promised to customers at two shops. **Switch workspace** opens Purchasing, Shop staff, or Warehouse in the same demo session.

Start the desk with Python 3.10 or newer.

```sh
python -m http.server 8000 --bind 127.0.0.1
```

Open [http://127.0.0.1:8000/](http://127.0.0.1:8000/). See [PS.md](PS.md) for the challenge and [START-HERE.md](START-HERE.md) for a short demo.

## What the desk keeps track of

- **Purchasing** records the supplier pause and shows each shop's pickup deadlines on the shortage timeline. Delivery details and quotes sit under the timeline.
- **Shop staff** see one location's pickup queue and incoming warehouse transfers. A covered pickup has enough projected stock by its deadline.
- **Warehouse** records a transfer that staff choose. Use a warehouse route, destination, and unit count. The route supplies the ETA and unit price. Each dispatch draws from warehouse stock, remaining route capacity across shops, and the remaining budget. It reaches the shop's stock projection at its ETA.

All changes live in the open page. Switching workspace carries them across views. Resetting supplier status restores the scheduled supplier deliveries. Refreshing starts a fresh session.

## Data and code

`data/pickups.json` holds opening balances, scheduled deliveries, pickup promises, and quotes. Times use local Indore time (`YYYY-MM-DDTHH:MM`). A supplier pause cancels its scheduled dispatches inside the pause window. Arrivals already in transit still count. Incoming stock is available at its ETA. Shops check whole pickups in deadline order. A pickup that cannot be filled by its deadline leaves the stock available for later pickups.

`operations.mjs` contains the projection and dispatch rules. `desk.mjs` wires the three screens to one demo session. [IDEAS.md](IDEAS.md) has some work you could take on, including comparing recovery plans and getting a manager's decision to the people who will carry it out.

## Older warehouse report

The earlier report for likely warehouse shortages is still available.

```sh
python plan.py
```

The terminal has one row per product and warehouse. Open `out/report.html` for purchase orders and daily figures. Day 1 is the scenario's start date. The sample puts S3 offline for a week. Pass another scenario as the first argument or choose a report path with `--output`.

The CSVs in `data/` belong to the older report. The lane quote sheet lists delivery time in days from booking, maximum units, and the rate per unit. Stock is the balance just before day 1. The field notes are in [DEVLOG.md](DEVLOG.md).
