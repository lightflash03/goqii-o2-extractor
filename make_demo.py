#!/usr/bin/env python3
"""Generate a deterministic synthetic BLE capture (sample_capture.hex).

ALL dates/values here are fake; the file exists so the repo ships with a
runnable decode example, test data, and CI input that leaks no real user data.
The frames follow the real GOQii Smart O2 wire protocol (PROTOCOL.md) so the
decoders — Python and JS alike — are exercised end to end.

Regenerate with:  python make_demo.py
"""
from __future__ import annotations

# Dates are encoded as (year - 2000). Following real-data conventions:
#  steps = 24 hourly [step:2, cal:2, dist_m:2] big-endian
#  sleep = nested [start(5) end(5) total(4) nitems(2) seg(state,min)*]
#  hr    = [start(5) slice firstBpm varint(dtMin*60, dHr)*]
#  spo2  = [date(3,?) max min items]

DAYS = [
    # (date, hourly_steps)  — 24 hourly step counts
    ("2030-01-02", [0,0,0,0,0,0,0,120,340,900,1100,720,0,0,60,210,540,800,300,100,0,0,0,0]),
    ("2030-01-03", [0,0,0,0,0,40,300,900,1200,500,0,0,0,100,400,700,200,0,0,0,0,0,0,0]),
]

def crc(b):
    return sum(b) & 0xFF

def get(b):
    b[4] = len(b) - 5
    out = list(b) + [0]
    out[-1] = crc(out[:-1])
    return bytes(out)

def be2(v):
    return bytes([(v >> 8) & 0xFF, v & 0xFF])

def be4(v):
    return bytes([(v >> 24) & 0xFF, (v >> 16) & 0xFF, (v >> 8) & 0xFF, v & 0xFF])

def date5(y, mo, d, h, mi):
    return bytes([y - 2000, mo, d, h, mi])

def encode_varint_zigzag(value):
    # zigzag encode then 7-bit varint with hi-bit continuation
    zz = (value << 1) if value >= 0 else ((-value << 1) - 1)
    out = bytearray()
    while True:
        b7 = zz & 0x7F
        zz >>= 7
        if zz:
            out.append(b7 | 0x80)
        else:
            out.append(b7)
            break
    return bytes(out)

def steps_frame(y, mo, d, hourly):
    body = bytearray(b"\xfe\xfe\xfe\xfe\xfe")
    body += date5(y, mo, d, 0, 0)
    for s in hourly:
        # 6 bytes per hour: step(2) cal(2) dist_m(2). dist ~ steps * 0.5m, cal ~ steps * 0.04
        cal = int(s * 0.42)
        dist = int(s * 0.5)
        body += be2(s) + be2(cal) + be2(dist)
    f = bytearray([0x55, 0x04, 0x82, 0x00, len(body) - 1, 0x00, 0x00]) + body
    f.append(crc(f))
    return bytes(f)

def sleep_night(y_min, start, end, total_min, stages):
    """stages = list of (state, minutes). Order preserved; totals must sum ~ total.
    Unit layout (matches verified decoder): [1 lead byte][start(5)][end(5)]
    [total_min(4)][nitems(2)] then [state:1, minutes:4]*. Decoder skips unit[0]."""
    body = bytearray(b"\xfe\xfe\xfe\xfe\xfe")
    body += bytes([0])                                 # unit[0] lead byte (skipped by decoder)
    sy, sm, sd, sh, smi = start
    ey, em, ed, eh, emi = end
    body += date5(sy, sm, sd, sh, smi)
    body += date5(ey, em, ed, eh, emi)
    body += be4(total_min)
    body += be2(len(stages))
    for st, t in stages:
        body += bytes([st]) + be4(t)
    f = bytearray([0x55, 0x04, 0x83, 0x00, len(body) - 1, 0x00, 0x00]) + body
    f.append(crc(f))
    return bytes(f)

def hr_frame(y, mo, d, hour, minute, slice_hr, first_bpm, pairs):
    """pairs = list of (dt_min, dHr). Encoded as varint(dt_min) then varint(dHr).
    Matches verified decoder: `t += dv * 60` where dv is MINUTES."""
    body = bytearray(b"\xfe\xfe\xfe\xfe\xfe")
    body += date5(y, mo, d, hour, minute)
    body += bytes([slice_hr, first_bpm])
    for dt, dh in pairs:
        body += encode_varint_zigzag(dt)
        body += encode_varint_zigzag(dh)
    f = bytearray([0x55, 0x04, 0x84, 0x00, len(body) - 1, 0x00, 0x00]) + body
    f.append(crc(f))
    return bytes(f)

def spo2_frame(y, mo, d, mx, mn):
    # decoder: u[0..2]=date, u[7]=max u[8]=min, items from u[9+] (9-byte header)
    body = bytearray(b"\xfe\xfe\xfe\xfe\xfe")
    body += bytes([y - 2000, mo, d])      # u[0..2]
    body += bytes([0, 0, 0, 0])           # u[3..6]
    body += bytes([mx, mn])               # u[7]=max, u[8]=min
    body += bytes([98, 96, 96, 97])       # sample item pairs (max,min) as single bytes
    f = bytearray([0x55, 0x04, 0x94, 0x00, len(body) - 1, 0x00, 0x00]) + body
    f.append(crc(f))
    return bytes(f)


def make_capture():
    lines = []
    t = 0.0
    # device-info acks (sub 0x81 handshake) — exercise parse paths
    for _ in range(4):
        f = get([0x55, 4, 0x81, 0, 3, 0, 0, 0, 7])
        lines.append(f"+{t:7.2f} RX {f.hex()}")
        t += 0.5

    # steps: 2 days
    for (ds, hourly) in DAYS:
        y, mo, d = map(int, ds.split("-"))
        f = steps_frame(y, mo, d, hourly)
        lines.append(f"+{t:7.2f} RX {f.hex()}")
        t += 1.0

    # sleep: one night with explicit stages
    stages = [(2, 60), (3, 30), (2, 60), (12, 10), (3, 45), (2, 55)]
    total = sum(s[1] for s in stages)  # 260
    f = sleep_night(2030, (2030, 1, 2, 23, 0), (2030, 1, 3, 7, 20), total, stages)
    lines.append(f"+{t:7.2f} RX {f.hex()}")
    t += 1.0

    # hr: 5-min cadence for ~30 min starting 00:00
    bpm_seq = [72, 74, 71, 78, 82, 79, 76]
    pairs = [(5, b-a) for a, b in zip(bpm_seq[:-1], bpm_seq[1:])]
    f = hr_frame(2030, 1, 2, 0, 0, 60, bpm_seq[0], pairs)
    lines.append(f"+{t:7.2f} RX {f.hex()}")
    t += 1.0

    # spo2 sample
    f = spo2_frame(2030, 1, 2, 98, 96)
    lines.append(f"+{t:7.2f} RX {f.hex()}")
    t += 1.0

    with open("sample_capture.hex", "w") as fh:
        fh.writelines(line + "\n" for line in lines)
    print(f"wrote sample_capture.hex: {len(lines)} frames")


if __name__ == "__main__":
    make_capture()
