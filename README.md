<div align="center">

# ⌚ GOQii Smart O2 — BLE Data Extractor

Pull raw health data (steps, sleep, heart rate, SpO2) straight off a GOQii
Smart O2 watch over Bluetooth — **no phone, no app, no cloud, no data leaving
your device.**

Mit · Python CLI · Web Bluetooth dashboard

</div>

---

**GOQii Smart O2** appears in no mainstream open wearable-support project
(Gadgetbridge's supported-devices list doesn't include it), so the BLE protocol
here was recovered by **decompiling the official GOQii Android app
(`com.betaout.GOQii`)** and verifying every command live against the hardware.
It's built for a simple purpose: **your body data belongs to you.**

- **CLI** (`goqii`) — scan, sync raw frames, decode to JSON, human-readable report
- **Web app** — 100% in-browser reader over Web Bluetooth, hosted on GitHub Pages
- **Cross-language verified** — the Python and JavaScript decoders are byte-for-byte identical and tested against each other, so they can never silently drift

---

## ✨ Features

|                                      | |
|--------------------------------------|-|
| Steps (per-hour buckets, totals)     | ✅ decoded |
| Sleep (stage-segmented nights)       | ✅ decoded |
| Heart rate (5-min readings, ~288/day)| ✅ decoded |
| SpO2 / stress / HRV                  | ⚠️ ack works; empty unless measured |
| GPS sport sessions                   | ⚠️ captured raw; per-session decode in progress |
| Device info / MAC / power / time     | ✅ |
| **Export** JSON · CSV · raw hex       | ✅ |

---

## 🖥️ Quick start

Requires **Python 3.10+** and a BLE adapter (an external USB dongle is more
dependable than a built-in laptop radio).

```bash
# install
pip install -e ".[dev]"

# 1. find the watch (wake it first — raise wrist / tap screen)
goqii scan

# 2. pull all data types to a raw capture
goqii sync --addr 00:4C:16:18:1B:11 --out mydata.hex --dwell 8

# 3. decode to JSON
goqii decode --in mydata.hex --json mydata.json

# 4. human-readable report
goqii report --in mydata.json
```

> `--dwell` = seconds to wait per datatype (default 8). The watch must be
> awake and near the adapter.

Without installing, `python -m goqii.cli ...` works the same way.

---

## 🌐 Web app (Web Bluetooth)

No Python, no install — a browser talks to the watch directly over Web
Bluetooth. **All processing happens in your browser; no data leaks to any
server.**

**https://lightflash03.github.io/goqii-o2-extractor/**

- Requires **Chrome / Edge** on desktop or Android (Web Bluetooth needs HTTPS,
  which GitHub Pages provides).
- *Connect watch* → approve the picker → *Sync all data* → a polished dark
  dashboard shows steps (with per-day hourly bars), sleep hypnograms, and HR
  history, plus **Export ▾** (JSON / CSV / raw hex).
- Source lives in `web/`; the deploy copy in `docs/` (kept identical by CI).

---

## 📐 Architecture

```
┌─ goqii/  (Python package) ─────────────────────────────┐
│  protocol.py   pure frame-builders & decoders           │
│  cli.py        argparse CLI: scan / sync / decode / report │
├─ tests/  (pytest + Node parity) ───────────────────────┤
│  test_protocol.py       framing primitives              │
│  test_sample_capture.py end-to-end deterministic decode │
│  decode.test.mjs       JS-vs-Python parity (THE drift guard) │
├─ docs/ + web/  (browser app) ──────────────────────────┤
│  decode.js    the shared JS decode core (single truth)  │
│  index.html   dashboard UI (loads decode.js)            │
├─ PROTOCOL.md  full recovered wire protocol             │
├─ make_demo.py deterministic synthetic fixture generator │
└─ .github/workflows/ci.yml  pytest · ruff · parity · build │
```

**The important decision:** Python (`goqii/protocol.py`) and JavaScript
(`web/decode.js`) contain the *same decode logic, written twice*. The
cross-language parity test (`tests/decode.test.mjs`) feeds the same capture
through both and fails loudly if they diverge — this is what catches porting
bugs (it already caught the "only today decodes" buffer-concat bug).

---

## 🧪 Development

```bash
make fixture   # regenerate sample_capture.hex
make lint      # ruff check .
make test      # pytest + node parity test
make sync-pages# copy web/ -> docs/
make build     # everything
```

`sample_capture.hex` contains **deterministic synthetic data** (all dates/values
fake) so tests and CI run hermetically without touching a real watch.

---

## 📄 Protocol

Full recovered wire protocol — frame format, sync handshake, per-datatype
encodings and the varint/zigzag math — is documented in **[PROTOCOL.md](PROTOCOL.md)**.

---

## ⚖️ License & ethics

**MIT License.** For use on devices you own.

The wire protocol was derived from the official GOQii Android application and
verified live against the hardware, for **interoperability and data-ownership
purposes**. No proprietary assets are redistributed.

---

## 🙌 Acknowledgements

- The `com.blesdk` / `com.goqii.tracker.sdk` libraries in the official app
  shaped the recovered framing (CmdManager, AbstractSynDataHandler, etc.)
- Reverse-engineering methodology: wearfit-pro-ble, reverse-engineering-ble-
  devices.readthedocs.io, and the general device RE community.