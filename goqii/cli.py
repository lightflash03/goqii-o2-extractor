"""GOQii Smart O2 — command-line interface."""
from __future__ import annotations

import argparse
import asyncio
import json
import time

from .protocol import (
    INFO_QUERIES,
    SYNC_TYPES,
    data_syn,
    decode_all,
    query,
)

CHAR_UUID = "00002a19-0000-1000-8000-00805f9b34fb"


def _load_frames(path: str):
    frames = []
    for line in open(path, encoding="utf-8", errors="replace"):
        if " RX " not in line:
            # also accept bare-hex lines (web raw export format)
            hx = line.strip()
        else:
            hx = line.split(" RX ")[1].split()[0]
        try:
            frames.append(bytes.fromhex(hx))
        except ValueError:
            continue
    return [f for f in frames if len(f) >= 2 and (sum(f[:-1]) & 0xFF) == f[-1]]


def cmd_scan(args):
    async def _run():
        from bleak import BleakScanner

        print("Scanning ~12s ... (wake the watch if needed)", flush=True)
        found = {}

        def cb(d, adv):
            found[d.address] = adv.local_name or d.name or d.address

        s = BleakScanner(detection_callback=cb)
        await s.start()
        await asyncio.sleep(12)
        await s.stop()
        if not found:
            print("No BLE devices found.", flush=True)
            return
        for a, n in found.items():
            print(f"  {a}  {n}", flush=True)

    asyncio.run(_run())


def cmd_sync(args):
    async def _run():
        from bleak import BleakClient, BleakScanner

        dev = None
        for i in range(20):
            dev = await BleakScanner.find_device_by_address(args.addr, timeout=8)
            if dev:
                break
            print(f"[waiting for watch... wake it, attempt {i+1}]", flush=True)
            await asyncio.sleep(5)
        if not dev:
            print("NOT FOUND. Wake the watch (raise wrist / tap screen) and rerun.", flush=True)
            return

        c = BleakClient(dev, timeout=20)
        await c.connect(timeout=20)
        print("Connected.", flush=True)
        out = args.out or f"goqii_{int(time.time())}.hex"
        log = open(out, "w")
        t0 = time.monotonic()

        def on_rx(s, d):
            line = f"+{time.monotonic()-t0:7.2f} RX {d.hex()}"
            log.write(line + "\n")
            log.flush()
            if len(d) >= 7 and d[0] == 0x55:
                print(f"{line}  grp={d[1]} sub={d[2]} len={d[3]:02x}{d[4]:02x} flags={d[5]:02x}{d[6]:02x}", flush=True)
            else:
                print(line, flush=True)

        await c.start_notify(CHAR_UUID, on_rx)

        for name, b in INFO_QUERIES.items():
            try:
                await c.write_gatt_char(CHAR_UUID, b, response=False)
                await asyncio.sleep(0.8)
            except Exception as e:
                print(f"[TX {name}] FAIL {str(e)[:40]}", flush=True)

        for name, syn_n, cmd3, sub in SYNC_TYPES:
            q = query(cmd3)
            print(f"\n=== sync {name} ===", flush=True)
            try:
                await c.write_gatt_char(CHAR_UUID, data_syn(syn_n), response=False)
                await asyncio.sleep(1.2)
                await c.write_gatt_char(CHAR_UUID, q, response=False)
                await asyncio.sleep(args.dwell)
            except Exception as e:
                print(f"FAIL {str(e)[:50]}", flush=True)

        await c.stop_notify(CHAR_UUID)
        try:
            await c.disconnect()
        except Exception:
            pass
        log.close()
        print(f"\nRaw capture -> {out}", flush=True)

    asyncio.run(_run())


def cmd_decode(args):
    frames = _load_frames(args.input)
    data = decode_all(frames, date_guard=args.date_guard)
    if args.json:
        with open(args.json, "w") as f:
            json.dump(data, f, indent=1, default=str)
        print(f"Decoded -> {args.json}")
    else:
        print(json.dumps(data, indent=1, default=str))


def cmd_report(args):
    d = json.load(open(args.input))
    print("HEALTH REPORT\n" + "=" * 50)
    for day in d.get("steps", []):
        prof = " ".join(str(i["step"]) if i["step"] else "." for i in day["items"][6:22])
        print(f"{day['date']}  steps={day['steps']} kcal={day['calories']} dist={day['dist_m']/1000:.2f}km  [{prof}]")
    for burst in d.get("sleep", []):
        for r in burst:
            print(f"SLEEP {r['start']} -> {r['end']}  {r['total_min']} min")
    for r in d.get("hr", []):
        v = [x["bpm"] for x in r["readings"] if 30 <= x["bpm"] <= 220]
        if v:
            print(f"HR   {r['date']}: n={len(v)} min={min(v)} max={max(v)} avg={sum(v)//len(v)}")


def main():
    ap = argparse.ArgumentParser(prog="goqii", description="GOQii Smart O2 BLE data extractor")
    sub = ap.add_subparsers(dest="cmd", required=True)

    s = sub.add_parser("scan", help="scan for the watch")
    s.set_defaults(func=cmd_scan)

    y = sub.add_parser("sync", help="pull all data types -> raw .hex")
    y.add_argument("--addr", default="00:4C:16:18:1B:11")
    y.add_argument("--out")
    y.add_argument("--dwell", type=float, default=8.0, help="seconds to wait per type")
    y.set_defaults(func=cmd_sync)

    d = sub.add_parser("decode", help="decode raw .hex capture -> JSON")
    d.add_argument("--in", dest="input", required=True)
    d.add_argument("--json")
    d.add_argument("--date-guard", action="store_true",
                   help="drop units with implausible date headers (same as the web app)")
    d.set_defaults(func=cmd_decode)

    r = sub.add_parser("report", help="human-readable report from JSON")
    r.add_argument("--in", dest="input", required=True)
    r.set_defaults(func=cmd_report)

    args = ap.parse_args()
    args.func(args)


if __name__ == "__main__":
    main()
