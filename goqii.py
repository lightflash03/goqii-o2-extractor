#!/usr/bin/env python3
"""
GOQii Smart O2 — BLE data extractor.

Pulls the GOQii Smart O2 smartwatch's data straight off its Bluetooth radio —
no phone, no app, no cloud. Recovered by reverse-engineering the GOQii Android
app (com.betaout.GOQii); see PROTOCOL.md for the full protocol.

MIT License. Use on devices you own.

Quick start:
    pip install bleak
    python goqii.py scan                # find the watch
    python goqii.py sync  --out raw.hex # pull steps/sleep/hr/gps => raw.hex
    python goqii.py decode --in raw.hex --json out.json   # decode
    python goqii.py report --in out.json                  # human-readable report
"""
import argparse
import datetime
import json
import sys

def bc(b, i, n):
    """Hex-string (big-endian) int read — matches the app's bytesToInt."""
    return int(b[i:i + n].hex(), 16)

# ────────────────────────── BLE frame building ──────────────────────────

def crc(b):
    return sum(b) & 0xFF

def get(b):
    """CmdManager.get(): set b[4]=len-5, copy, append checksum of all bytes."""
    b[4] = len(b) - 5
    out = list(b) + [0]
    out[-1] = crc(out[:-1])
    return bytes(out)

def query(cmd3):
    """CmdManager.query(): 7-byte body {cmd0,cmd1,cmd2,0,2,0,0} -> get()."""
    return get([cmd3[0], cmd3[1], cmd3[2], 0, 2, 0, 0])

def data_syn(n):
    """getCmdDataSyn(n): {0x55,4,1,0,3,0,0,n} -> get()."""
    return get([0x55, 4, 1, 0, 3, 0, 0, n])

# Each datatype: (syn_arg, query_cmd, rx_sub)
SYNC_TYPES = [
    ("steps",   1, query([0x55, 4, 0x02]), 0x82),
    ("sleep",   2, query([0x55, 4, 0x03]), 0x83),
    ("hr",      3, query([0x55, 4, 0x04]), 0x84),
    ("gps",     5, query([0x55, 4, 0x06]), 0x86),
    ("spo2",    6, query([0x55, 4, 0x0c]), 0x90),
    ("stress",  7, query([0x55, 4, 0x0f]), 0x8f),
    ("hrv2",    9, query([0x55, 4, 0x13]), 0x92),
]

INFO_QUERIES = {
    "device": query([0x55, 1, 2]),
    "power":  query([0x55, 1, 3]),
    "bind":   query([0x55, 1, 12]),
    "mac":    query([0x55, 1, 7]),
    "time":   query([0x55, 2, 65]),
    "fns":    query([0x55, 1, 21]),
}

# ────────────────────────── Scan / connect ──────────────────────────────
def device_name():
    from bleak import BleakScanner
    return BleakScanner

# ────────────────────────── Decoders ────────────────────────────────────
def split_units(blob, marker=b"\xfe\xfe\xfe\xfe\xfe"):
    units, cur = [], bytearray()
    i = 0
    while i < len(blob):
        if blob[i:i + 5] == marker:
            if cur:
                units.append(bytes(cur))
            cur = bytearray()
            i += 5
        else:
            cur.append(blob[i]); i += 1
    if cur:
        units.append(bytes(cur))
    return units

def zigzag(v):
    return (v >> 1) ^ -(v & 1)

def get_varint(b, i):
    j = i
    while j < len(b) and (b[j] & 0x80) != 0:
        j += 1
    if j >= len(b):
        return j, 0
    if i == j:
        return j, zigzag(b[i])
    chunk = b[i:j + 1]
    v = 0
    for k, x in enumerate(chunk):
        v |= (x & 0x7f) << (7 * k)
    return j, zigzag(v)

def decode_steps(blob):
    days = []
    for u in split_units(blob):
        if len(u) < 5:
            continue
        y, mo, d = 2000 + u[0], u[1], u[2]
        body = u[5:]
        items = []
        n = len(body) // 6
        for k in range(n):
            items.append({
                "h": k,
                "step": bc(body, k * 6, 2),
                "cal": bc(body, k * 6 + 2, 2),
                "dist_m": bc(body, k * 6 + 4, 2),
            })
        days.append({
            "date": f"{y:04d}-{mo:02d}-{d:02d}",
            "steps": sum(i["step"] for i in items),
            "calories": sum(i["cal"] for i in items),
            "dist_m": sum(i["dist_m"] for i in items),
            "items": items,
        })
    return days

def decode_sleep(blob):
    rows = []
    for u in split_units(blob):
        try:
            ds = 1
            entries = []
            while ds < len(u) - 1:
                sy, sm, sd = 2000 + u[ds], u[ds + 1], u[ds + 2]
                sh, smi = u[ds + 3], u[ds + 4]
                ey, em, ed = 2000 + u[ds + 5], u[ds + 6], u[ds + 7]
                eh, emi = u[ds + 8], u[ds + 9]
                total = bc(u, ds + 10, 4)
                n = bc(u, ds + 14, 2)
                ds += 16
                segments = []
                for _ in range(n):
                    st = u[ds]; t = bc(u, ds + 1, 4); ds += 5
                    segments.append({"state": st, "min": t})
                entries.append({
                    "start": f"{sy:04d}-{sm:02d}-{sd:02d} {sh:02d}:{smi:02d}",
                    "end": f"{ey:04d}-{em:02d}-{ed:02d} {eh:02d}:{emi:02d}",
                    "total_min": total,
                    "segments": segments,
                })
            rows.append(entries)
        except Exception:
            pass
    return rows

def decode_hr(blob):
    days = []
    for u in split_units(blob):
        if len(u) < 7:
            continue
        y, mo, d, h, mi = 2000 + u[0], u[1], u[2], u[3], u[4]
        slice_hr, hr0 = u[5], u[6]
        base = datetime.datetime(y, mo, d, h, mi)
        readings = [{"t": base.strftime("%Y-%m-%d %H:%M"), "bpm": hr0}]
        ds, t, hr = 7, int(base.timestamp()), hr0
        while ds < len(u):
            ds2, dv = get_varint(u, ds); ds = ds2 + 1
            if ds >= len(u):
                break
            ds3, dh = get_varint(u, ds); ds = ds3 + 1
            t += dv * 60; hr += dh
            readings.append({
                "t": datetime.datetime.fromtimestamp(t).strftime("%Y-%m-%d %H:%M"),
                "bpm": hr,
            })
        days.append({"date": f"{y:04d}-{mo:02d}-{d:02d}", "slice_hr": slice_hr, "readings": readings})
    return days

def decode_spo2v2(blob):
    days = []
    for u in split_units(blob):
        if len(u) < 9:
            continue
        y, mo, d = 2000 + u[0], u[1], u[2]
        mx, mn = u[7], u[8]
        ds = 9
        items = []
        for k in range((len(u) - ds) // 2):
            items.append({"max": u[ds], "min": u[ds + 1]}); ds += 2
        days.append({"date": f"{y:04d}-{mo:02d}-{d:02d}", "max": mx, "min": mn, "items": items})
    return days

def decode_all(data):
    out = {}
    decoders = {
        "steps": (0x82, decode_steps),
        "sleep": (0x83, decode_sleep),
        "hr":    (0x84, decode_hr),
        "spo2":  (0x94, decode_spo2v2),
    }
    for name, (sub, fn) in decoders.items():
        blob = b"".join(group_stream(data, sub))
        if blob:
            out[name] = fn(blob)
    return out

# data = list of raw RX frames loaded from a capture file
def group_stream(frames, sub):
    parts, group = [], []
    for f in frames:
        if len(f) < 9 or f[0] != 0x55 or f[1] != 0x04 or f[2] != sub:
            continue
        flags = f[5] | (f[6] << 8)
        cont = bool(flags & 0x8000)
        group.append(f[7:-1])
        if not cont:
            yield b"".join(group)
            group = []
    if group:
        yield b"".join(group)

# ────────────────────────── CLI commands ────────────────────────────────

def cmd_scan(args):
    import asyncio
    from bleak import BleakScanner

    async def _run():
        print("Scanning ~12s ... (wake the watch if needed)", flush=True)
        found = {}
        def cb(d, adv):
            found[d.address] = adv.local_name or d.name or d.address
        s = BleakScanner(detection_callback=cb)
        await s.start(); await asyncio.sleep(12); await s.stop()
        if not found:
            print("No BLE devices found.", flush=True)
            return
        for a, n in found.items():
            print(f"  {a}  {n}", flush=True)
    asyncio.run(_run())

def cmd_sync(args):
    import asyncio
    import time
    from bleak import BleakScanner, BleakClient

    ADDR = args.addr
    CHAR = "00002a19-0000-1000-8000-00805f9b34fb"

    async def _run():
        dev = None
        for i in range(20):
            dev = await BleakScanner.find_device_by_address(ADDR, timeout=8)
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
            log.write(line + "\n"); log.flush()
            if len(d) >= 7 and d[0] == 0x55:
                print(f"{line}  grp={d[1]} sub={d[2]} len={d[3]:02x}{d[4]:02x} flags={d[5]:02x}{d[6]:02x}", flush=True)
            else:
                print(line, flush=True)

        await c.start_notify(CHAR, on_rx)

        # device info
        for name, b in INFO_QUERIES.items():
            try:
                await c.write_gatt_char(CHAR, b, response=False)
                await asyncio.sleep(0.8)
            except Exception as e:
                print(f"[TX {name}] FAIL {str(e)[:40]}", flush=True)

        # per-type data sync
        for name, syn_n, q, sub in SYNC_TYPES:
            print(f"\n=== sync {name} ===", flush=True)
            try:
                await c.write_gatt_char(CHAR, data_syn(syn_n), response=False)
                await asyncio.sleep(1.2)
                await c.write_gatt_char(CHAR, q, response=False)
                await asyncio.sleep(args.dwell)
            except Exception as e:
                print(f"FAIL {str(e)[:50]}", flush=True)

        await c.stop_notify(CHAR)
        try:
            await c.disconnect()
        except Exception:
            pass
        log.close()
        print(f"\nRaw capture -> {out}", flush=True)
    asyncio.run(_run())

def cmd_decode(args):
    frames = []
    for l in open(args._in, encoding="utf-8", errors="replace"):
        if " RX " not in l:
            continue
        hx = l.split(" RX ")[1].split()[0]
        try:
            frames.append(bytes.fromhex(hx))
        except ValueError:
            pass
    frames = [f for f in frames if len(f) >= 2 and (sum(f[:-1]) & 0xFF) == f[-1]]
    data = decode_all(frames)
    txt = json.dumps(data, indent=1, default=str)
    if args.json:
        with open(args.json, "w") as f:
            f.write(txt)
        print(f"Decoded -> {args.json}")
    else:
        print(txt)

def cmd_report(args):
    d = json.load(open(args._in))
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
    d.add_argument("--in", dest="_in", required=True)
    d.add_argument("--json")
    d.set_defaults(func=cmd_decode)
    r = sub.add_parser("report", help="human-readable report from JSON")
    r.add_argument("--in", dest="_in", required=True)
    r.set_defaults(func=cmd_report)
    args = ap.parse_args()
    args.func(args)

if __name__ == "__main__":
    main()