# GOQii Smart O2 — BLE Protocol Notes

Recovered by decompiling the official GOQii Android app (`com.betaout.GOQii`)
with jadx and verifying every command live against the hardware via bleak.
All framing/parsing below reproduces the app's own logic (`com.blesdk`
package) so the decoded values match what the vendor app would show.

## Transport

- Service `0000180f` (Battery), characteristic `00002a19`
  (write-without-response + notify). This battery char doubles as the data
  channel. Constants live in `com.blesdk.ble.helper.BleConstants`.
- Watch connects anonymously; no pairing required.

## Frame format

Every frame begins `0x55` (CMD_START):

```
TX : 55 grp cmd 00 len 00 00 [payload ...] checksum
RX : 55 grp sub len_hi len_lo flag_hi flag_lo [payload ...] checksum
checksum = (sum of all preceding bytes) & 0xFF
```

- Group byte (`[1]`): 1 = base, 2 = set, 3 = control, 4 = data-sync, 14 = extend.
- `query()` wraps a 3-byte command into `{c0,c1,c2, 0, 2, 0, 0}` + checksum.
- RX flag bit 15 = continuation (more frames follow for this record).

## Device-info queries (verified)

| query                         | meaning       |
|-------------------------------|---------------|
| `55 01 02 00 02 00 00 xx`     | get device    |
| `55 01 03 00 02 00 00 xx`     | get power     |
| `55 01 0c 00 02 00 00 xx`     | bind state    |
| `55 01 07 00 02 00 00 xx`     | MAC           |
| `55 02 41 00 02 00 00 xx`     | time          |
| `55 01 15 00 02 00 00 xx`     | function list |

## Data sync

Per datatype: send `syn(N)` (`55 04 01 00 03 00 00 N xx`), wait for the
`55 04 81` ack (sub 129), then send the query. Data streams in with sub
130..134 and continuation flags; payload merges across frames split on the
`fe fe fe fe fe` start marker, then date + records.

| Data      | syn | query    | rx sub | notes                        |
|-----------|-----|----------|--------|------------------------------|
| steps     | 1   | `04 02`  | 0x82   | 5-byte date + 24×6-byte items|
| sleep     | 2   | `04 03`  | 0x83   | per-night stage segments     |
| heart rate| 3   | `04 04`  | 0x84   | first bpm + zigzag varint    |
| GPS/sport | 5   | `04 06`  | 0x86   | complex; captured, not fully decoded |
| SpO2      | 6   | `04 0c`  | 0x90 | ack works; empty until measured |
| stress    | 7   | `04 0f`  | 0x8f   | 8-byte records, same caveat  |
| HR v2     | 9   | `04 13`  | 0x92   |                              |

## Decoder details

**Steps** (`0x82`): `fe*5` marker + 5-byte date (YY+2000, Mo, D, H, Mi) + 24
items of 6 bytes `[step:2, cal:2, dist_m:2]` read as hex-string big-endian
(`bytesToInt` semantics — NOT little-endian). Day totals = sum of slots.

**Sleep** (`0x83`): per-night entries
`start(5) end(5) total_min(4) nitems(2)` then `n × [state:1, minutes:4]`.
The stored `total_min` should equal the segment sum; on some nights the
watch's own total is ~20 min off the true span (device-side quirk).
States: 2 = light, 3 = deep, 12 = awake, 6 = REM (inferred).

**Heart rate** (`0x84`): date(5) + slice_hr(1) + first bpm(1), then varint
pairs. `(deltaT, deltaHR)` are gold-miner varints (7-bit groups, hi-bit
terminator), zigzag-decoded. `next_min += deltaT`; `next_bpm += deltaHR`.

```python
def get_varint(b, i):
    j = i
    while j < len(b) and (b[j] & 0x80) != 0:
        j += 1
    if i == j:
        return j, zigzag(b[i])
    return j, zigzag(v)  # v = 7-bit LE groups over b[i:j+1]
```

## Notable gotchas

- The watch stops advertising after an idle timeout — wake it before syncing.
- `bytesToInt` parses hex strings (big-endian), which is easier to get wrong
  than little-endian. `7d 00` = 0x7d00 = 32000, not 125.
- UPI/recurring/authopay information is not part of this device protocol.