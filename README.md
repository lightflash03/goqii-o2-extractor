# GOQii Smart O2 — BLE Data Extractor

Pull the GOQii Smart O2 smartwatch's raw health data straight off its
Bluetooth radio — **no phone, no app, no cloud.** Steps, sleep, heart rate,
and (where stored) SpO2/GPS sport sessions, decoded and exported as JSON.

This device appears in no mainstream open wearable-support project
(Gadgetbridge's supported-devices list doesn't include it), so the BLE
protocol here was recovered by decompiling the official GOQii Android app
(`com.betaout.GOQii`) and verifying every command live against the hardware.

Built on a Windows host with a USB Bluetooth adapter (bleak / WinRT).

## Browser app (Web Bluetooth)

There's also a **100% in-browser reader** that talks to the watch directly over
Web Bluetooth — no Python, no install, no data leaving your machine:

**https://lightflash03.github.io/goqii-o2-extractor/**

- Requires Chrome/Edge on desktop or Android (Web Bluetooth needs a secure
  HTTPS context, which GitHub Pages provides).
- Click *Connect watch*, approve the Bluetooth picker, then *Sync all data* to
  see live raw frames on the left and decoded steps/sleep/HR on the right.
- Source: `web/index.html` (served from `docs/`). The decode logic is
  byte-for-byte the same as the Python CLI — validated in `verify_js.mjs`
  against a real capture.

## Status

| Data                | Status                                  |
|---------------------|-----------------------------------------|
| Steps               | ✅ decoded (24 hourly buckets/day)       |
| Sleep               | ✅ decoded (stage-segmented nights)       |
| Heart rate          | ✅ decoded (5-min readings, ~288/day)     |
| GPS sport sessions  | ⚠️ captured raw; per-session decode TOD   |
| SpO2 / stress / HRV | ⚠️ ack works; empty unless measured       |
| Device info / MAC / power / time | ✅                      |

## Install

Requires Python 3.10+ and a BLE-capable adapter (an external USB dongle is
more dependable than a built-in laptop radio).

```bash
pip install bleak
```

## Quick start

**1. Find the watch** (wake it first — raise your wrist or tap the screen):

```bash
python goqii.py scan
```

**2. Pull all data** from the watch to a raw capture:

```bash
python goqii.py sync --addr 00:4C:16:18:1B:11 --out mydata.hex --dwell 8
```

`--dwell` = seconds to wait per datatype (default 8). The watch must be awake
and near the adapter. Produces a `+t RX <hex>` log.

**3. Decode the capture to JSON:**

```bash
python goqii.py decode --in mydata.hex --json mydata.json
```

**4. Human-readable report:**

```bash
python goqii.py report --in mydata.json
```

## What the watch exposes

- USB is charge-only (no mass storage / serial / HID). All data is over BLE.
- GATT: `0x180F` Battery service → char `0x2A19` is the **real telemetry
  channel** (write-without-response + notify). A `0x9100` vendor service with
  char `0x9101` also exists but the data flows on `0x2A19`.
- The watch connects anonymously (no pairing) and answers on-demand data
  queries; it also streams a status frame every ~1.1s unprompted.

## Tool layout

| File          | Purpose                                   |
|---------------|-------------------------------------------|
| `goqii.py`    | single CLI: scan / sync / decode / report  |
| `PROTOCOL.md` | full recovered protocol + decoder details  |
| `sample_capture.hex` | a real demo capture (decoded in CI/docs) |

## License

MIT. For use on devices you own.

## Acknowledgements / a note on the protocol

The wire protocol was derived from the official GOQii Android application and
verified live against the hardware, for interoperability and data-ownership
purposes. No proprietary assets are redistributed.