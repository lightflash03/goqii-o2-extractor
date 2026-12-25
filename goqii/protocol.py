"""GOQii Smart O2 — BLE protocol primitives: frame construction and payload
decoders, ported 1:1 from the decompiled vendor app (com.blesdk).

Everything here is pure (no I/O) so it is independently testable and shared
by the CLI, the serializers and the web (JS) port.
"""
from __future__ import annotations

from typing import Iterator, List, Sequence


# Hex-string big-endian read — matches the app's ByteConvertUtil.bytesToInt.
def bc(b: Sequence[int], i: int, n: int) -> int:
    return int(bytes(b[i:i + n]).hex(), 16)


# ── Frame building (mirror com.blesdk.CmdManager) ──────────────────────────
def crc(b: Sequence[int]) -> int:
    return sum(b) & 0xFF


def _get(b: list[int]) -> bytes:
    """CmdManager.get(): set b[4]=len-5, copy, append checksum of all bytes."""
    b[4] = len(b) - 5
    out = list(b) + [0]
    out[-1] = crc(out[:-1])
    return bytes(out)


def query(cmd3: Sequence[int]) -> bytes:
    """CmdManager.query(): 7-byte body {c0,c1,c2,0,2,0,0} -> get()."""
    return _get([cmd3[0], cmd3[1], cmd3[2], 0, 2, 0, 0])


def data_syn(n: int) -> bytes:
    """getCmdDataSyn(n): {0x55,4,1,0,3,0,0,n} -> get()."""
    return _get([0x55, 4, 1, 0, 3, 0, 0, n])


# Each datatype: (name, syn_arg, query_cmd3, rx_sub)
SYNC_TYPES: List[tuple[str, int, Sequence[int], int]] = [
    ("steps",   1, [0x55, 4, 0x02], 0x82),
    ("sleep",   2, [0x55, 4, 0x03], 0x83),
    ("hr",      3, [0x55, 4, 0x04], 0x84),
    ("gps",     5, [0x55, 4, 0x06], 0x86),
    ("spo2",    6, [0x55, 4, 0x0c], 0x90),
    ("stress",  7, [0x55, 4, 0x0f], 0x8f),
    ("hrv2",    9, [0x55, 4, 0x13], 0x92),
]

INFO_QUERIES = {
    "device": query([0x55, 1, 2]),
    "power":  query([0x55, 1, 3]),
    "bind":   query([0x55, 1, 12]),
    "mac":    query([0x55, 1, 7]),
    "time":   query([0x55, 2, 65]),
    "fns":    query([0x55, 1, 21]),
}

_MARKER = b"\xfe\xfe\xfe\xfe\xfe"


def split_units(blob: bytes, marker: bytes = _MARKER) -> List[bytes]:
    """Split a payload blob on the fe-fe-fe-fe-fe start marker."""
    units: List[bytes] = []
    cur = bytearray()
    i = 0
    while i < len(blob):
        if blob[i:i + 5] == marker:
            if cur:
                units.append(bytes(cur))
            cur = bytearray()
            i += 5
        else:
            cur.append(blob[i])
            i += 1
    if cur:
        units.append(bytes(cur))
    return units


def zigzag(v: int) -> int:
    return (v >> 1) ^ -(v & 1)


def get_varint(b: Sequence[int], i: int) -> tuple[int, int]:
    """Varint with hi-bit terminator. Returns (next_index, zigzag value)."""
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


# ── Decoders ───────────────────────────────────────────────────────────────
def decode_steps(blob: bytes):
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


def decode_sleep(blob: bytes):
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
                    st = u[ds]
                    t = bc(u, ds + 1, 4)
                    ds += 5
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


def decode_hr(blob: bytes):
    import datetime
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
            ds2, dv = get_varint(u, ds)
            ds = ds2 + 1
            if ds >= len(u):
                break
            ds3, dh = get_varint(u, ds)
            ds = ds3 + 1
            t += dv * 60
            hr += dh
            readings.append({
                "t": datetime.datetime.fromtimestamp(t).strftime("%Y-%m-%d %H:%M"),
                "bpm": hr,
            })
        days.append({"date": f"{y:04d}-{mo:02d}-{d:02d}", "slice_hr": slice_hr, "readings": readings})
    return days


def decode_spo2v2(blob: bytes):
    days = []
    for u in split_units(blob):
        if len(u) < 9:
            continue
        y, mo, d = 2000 + u[0], u[1], u[2]
        mx, mn = u[7], u[8]
        ds = 9
        items = []
        for k in range((len(u) - ds) // 2):
            items.append({"max": u[ds], "min": u[ds + 1]})
            ds += 2
        days.append({"date": f"{y:04d}-{mo:02d}-{d:02d}", "max": mx, "min": mn, "items": items})
    return days


def group_stream(frames: Sequence[bytes], sub: int) -> Iterator[bytes]:
    """Reassemble fragmented (continuation-flag) frames of a given sub into
    complete payload groups. Each yielded group is one contiguous record."""
    group: List[bytes] = []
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


DECODERS = {
    "steps": (0x82, decode_steps),
    "sleep": (0x83, decode_sleep),
    "hr":    (0x84, decode_hr),
    "spo2":  (0x94, decode_spo2v2),
}


def decode_all(frames: Sequence[bytes], date_guard: bool = False) -> dict:
    """Decode a list of raw RX frames into per-datatype records.

    ``date_guard`` drops units with implausible 5-byte date headers (the web
    port always enables this; the CLI keeps raw fidelity by default).
    """
    out = {}
    for name, (sub, fn) in DECODERS.items():
        blob = b"".join(group_stream(frames, sub))
        if not blob:
            continue
        data = fn(blob)
        if date_guard and name == "steps":
            data = [d for d in data if 2000 <= int(d["date"][:4]) <= 2100]
        if date_guard and name == "hr":
            data = [d for d in data if 2000 <= int(d["date"][:4]) <= 2100]
        if data:
            out[name] = data
    return out
