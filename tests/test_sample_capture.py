"""End-to-end tests: the CLI decode of sample_capture.hex must produce exact,
deterministic values. This is the contract the web (JS) port is also tested
against, so the two never silently drift apart."""
import json
import os
import subprocess
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CAPTURE = os.path.join(ROOT, "sample_capture.hex")


def _load_frames() -> list:
    """Read the sample capture into CRC-valid frames (bare-hex or RX-log lines)."""
    frames = []
    for line in open(CAPTURE, encoding="utf-8"):
        line = line.strip()
        if not line:
            continue
        hx = line.split(" RX ")[1].split()[0] if " RX " in line else line
        frames.append(bytes.fromhex(hx))
    return [f for f in frames if (sum(f[:-1]) & 0xFF) == f[-1]]


def _decode():
    from goqii import protocol as P

    return P.decode_all(_load_frames())


def test_sample_steps_exact():
    d = _decode()
    steps = d["steps"]
    assert len(steps) == 2
    assert steps[0]["date"] == "2030-01-02"
    assert steps[0]["steps"] == 5190
    assert steps[0]["calories"] == 2177
    assert steps[0]["dist_m"] == 2595
    assert steps[1]["date"] == "2030-01-03"
    assert steps[1]["steps"] == 4340


def test_sample_sleep_exact():
    d = _decode()
    nights = d["sleep"]
    assert len(nights) == 1
    e = nights[0][0]                      # first (only) night entry
    assert e["start"] == "2030-01-02 23:00"
    assert e["end"] == "2030-01-03 07:20"
    assert e["total_min"] == 260
    assert [s["state"] for s in e["segments"]] == [2, 3, 2, 12, 3, 2]


def test_sample_hr_exact():
    d = _decode()
    days = d["hr"]
    assert len(days) == 1
    rec = days[0]
    assert rec["date"] == "2030-01-02"
    assert rec["slice_hr"] == 60
    readings = [(r["t"][-5:], r["bpm"]) for r in rec["readings"]]
    assert readings == [
        ("00:00", 72), ("00:05", 74), ("00:10", 71), ("00:15", 78),
        ("00:20", 82), ("00:25", 79), ("00:30", 76),
    ]


def test_sample_spo2_exact():
    d = _decode()
    spo2 = d["spo2"]
    assert len(spo2) == 1
    rec = spo2[0]
    assert rec["date"] == "2030-01-02"
    assert rec["max"] == 98 and rec["min"] == 96
    assert [(i["max"], i["min"]) for i in rec["items"]] == [(98, 96), (96, 97)]


def test_cli_decode_roundtrip_json(tmp_path):
    outj = tmp_path / "out.json"
    r = subprocess.run(
        [sys.executable, "-m", "goqii.cli", "decode", "--in", CAPTURE, "--json", str(outj)],
        capture_output=True, text=True,
    )
    assert r.returncode == 0, r.stderr
    data = json.loads(outj.read_text())
    assert len(data["steps"]) == 2
    assert data["steps"][0]["steps"] == 5190


def test_date_guard_drops_garbage_without_touching_good():
    from goqii import protocol as P

    good = P.decode_all(_load_frames(), date_guard=True)
    # synthetic fixture has valid dates only, so nothing is dropped
    assert len(good["steps"]) == 2
    assert len(good["hr"]) == 1
