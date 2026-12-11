# Start here

Read [PS.md](PS.md) for the challenge. You can extend this starter, reuse parts of it, or build your own tool from scratch.

To try the starter, run this command from this folder with Python 3.10 or newer.

```sh
python -m http.server 8000 --bind 127.0.0.1
```

Open [the pickup desk](http://127.0.0.1:8000/). If port 8000 is in use, change it in both places.

1. In **Purchasing**, check that all six pickups are covered. Choose **Record supplier cancellation**. The timeline puts the first shortage at Rau on 26 March at 12:00.
2. Use **Switch workspace** to open **Shop staff**. Check the Rau queue, then select Vijay Nagar to see its own commitments.
3. Switch to **Warehouse**. Record a manual dispatch of six units to Rau. Check the stock and dispatch log, then return to Rau to see which pickup the transfer covers.

**Reset supplier status** restores the supplier schedule. Refresh the page to reset the whole demo, including manual dispatches.

Edit `data/pickups.json` to try a different deadline, arrival, opening balance, or budget. See [README.md](README.md) for the data rules and [IDEAS.md](IDEAS.md) for possible directions.
