#!/usr/bin/env python3
"""Generate a small synthetic demo capture (all dates/values fake) so the
repo ships with a runnable decode example that leaks no real data."""
import random

def crc(b):
    return sum(b) & 0xFF

def get(b):
    b[4] = len(b) - 5
    out = list(b) + [0]
    out[-1] = crc(out[:-1])
    return bytes(out)

def steps_frame(yy, mo, d, hourly):
    # fe marker + 5-byte date + 24 x 6-byte (step:2 cal:2 dist_m:2) big-endian
    body = bytearray(b"\xfe\xfe\xfe\xfe\xfe")
    body += bytes([yy, mo, d, 0, 0])
    for s in hourly:
        body += bytes([(s >> 8) & 0xFF, s & 0xFF, 0, 0, 0, 0])  # step only, cal/dist 0
    f = bytearray([0x55, 0x04, 0x82, 0x00, len(body) - 1, 0x00, 0x00]) + body
    f.append(crc(f))
    return bytes(f)

def hr_frame(yy, mo, d, bpm_list):
    # fe + date(5) + slice(1) + first bpm(1) + varint (dt_min*60 pairs) — simplified:
    body = bytearray(b"\xfe\xfe\xfe\xfe\xfe")
    body += bytes([yy, mo, d, 0, 5, 60, bpm_list[0]])  # 00:05 start
    for i in range(1, len(bpm_list)):
        body += bytes([0x04])               # +1 min -> delta 1*60? keep tiny: +1 min
        body += bytes([(bpm_list[i] - bpm_list[i - 1]) & 0xFF])
    f = bytearray([0x55, 0x04, 0x84, 0x00, len(body) - 1, 0x00, 0x00]) + body
    f.append(crc(f))
    return bytes(f)

def frame_line(t, data):
    return f"+{t:7.2f} RX {data.hex()}\n"

random.seed(7)
lines = []
t = 0.0
# device info acks to exercise parsing paths
for sub in (0x81, 0x81, 0x81, 0x81):
    f = get([0x55, 4, sub, 0, 3, 0, 0, 0, 7])
    lines.append(frame_line(t, f)); t += 0.5
# one steps day (fake date 2030-01-02)
hourly = [0, 0, 0, 0, 0, 0, 0, 120, 340, 900, 1100, 720, 0, 0, 60, 210, 540, 800, 300, 100, 0, 0, 0, 0]
lines.append(frame_line(t, steps_frame(30, 1, 2, hourly))); t += 1.0
# one short HR chunk (fake 2030-01-02, 6 readings)
bpm = [72, 74, 71, 78, 82, 79]
lines.append(frame_line(t, hr_frame(30, 1, 2, bpm))); t += 1.0

with open("sample_capture.hex", "w") as fh:
    fh.writelines(lines)
print(f"wrote sample_capture.hex ({len(lines)} frames) — all data synthetic/fake")