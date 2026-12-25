/* GOQii Smart O2 — decode core (shared, dependency-free).
 *
 * This module is the SINGLE SOURCE OF TRUTH for the browser (JS) decoders.
 * It is loaded by web/index.html via a <script> tag AND imported by the
 * Node/CI tests (tests/decode.test.mjs). Every decode here mirrors the Python
 * decoder in goqii/protocol.py 1:1; the cross-language parity test
 * (tests/parity) fails if they ever drift.
 *
 * Exposed:
 *   GQ.buffer()       -> a write-only raw-byte accumulator for RX frames
 *   GQ.push({bytes})  -> feed one raw RX frame (mirrors the page's onFrame)
 *   GQ.decodeSteps()  -> [{date, y, mo, d, steps, cal, dist, prof[]}, ...]
 *   GQ.decodeSleep()  -> [{start, end, total, segs[], light, deep, rem, awake}]
 *   GQ.decodeHR()     -> [{date, n, min, max, avg}]
 */
(function (root, factory) {
  const GQ = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = GQ; // Node/CI
  else root.GQ = GQ;                                                     // browser
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const MARK = [254, 254, 254, 254, 254];

  function toHex(b) {
    return Array.from(b).map(x => (x & 0xff).toString(16).padStart(2, "0")).join("");
  }
  function hexInt(b, i, n) {
    return parseInt(toHex(b.subarray(i, i + n)), 16) || 0;
  }
  // Accumulate with an explicit destination offset — NEVER drop the second arg
  // to TypedArray.set, or the appended bytes overwrite the buffer start
  // (this was the "only today decodes" bug).
  function cat(a, b) {
    const r = new Uint8Array(a.length + b.length);
    r.set(a);
    r.set(b, a.length);
    return r;
  }
  function markerAt(b, i) {
    for (let k = 0; k < 5; k++) if (i + k >= b.length || (b[i + k] & 0xff) !== MARK[k]) return false;
    return true;
  }
  function splitUnits(blob) {
    const out = []; let cur = []; let i = 0;
    while (i < blob.length) {
      if (markerAt(blob, i)) { if (cur.length) out.push(new Uint8Array(cur)); cur = []; i += 5; }
      else { cur.push(blob[i]); i++; }
    }
    if (cur.length) out.push(new Uint8Array(cur));
    return out;
  }
  // 5-byte varint safe: Math.pow, NOT 32-bit << (which overflows on 5-byte deltas).
  function zigzagV(v) { return (v % 2 === 0) ? v / 2 : -((v + 1) / 2); }
  function getVarint(b, i) {
    let j = i;
    while (j < b.length && (b[j] & 0x80) !== 0) j++;
    if (j >= b.length) return [j, 0];
    if (i === j) return [j, zigzagV(b[i])];
    let v = 0;
    for (let k = i; k <= j; k++) v += (b[k] & 0x7f) * Math.pow(2, 7 * (k - i));
    return [j, zigzagV(v)];
  }
  function dumpDate(y, mo, d) {
    if (y < 1999 || y > 2100 || mo < 1 || mo > 12 || d < 1 || d > 31) return null;
    return `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  }

  // ── raw-byte accumulator ──
  const blobs = {};
  function push(buffer) {
    const b = new Uint8Array(buffer);
    if (b.length < 4) return;
    if (b[0] !== 0x55) return;
    if (b.length > 9 && b[1] === 4) {
      const sub = b[2];
      const payload = b.subarray(7, b.length - 1);
      blobs[sub] = blobs[sub] ? cat(blobs[sub], payload) : new Uint8Array(payload);
    }
  }
  function clear() { for (const k in blobs) delete blobs[k]; }

  function decodeSteps() {
    const b = blobs[0x82]; if (!b) return [];
    const days = [];
    for (const u of splitUnits(b)) {
      if (u.length < 5) continue;
      const y = 2000 + u[0], mo = u[1], d = u[2];
      const date = dumpDate(y, mo, d); if (!date) continue;
      const body = u.subarray(5), prof = [];
      let steps = 0, cal = 0, dist = 0;
      const n = Math.floor(body.length / 6);
      for (let k = 0; k < n; k++) {
        const s = hexInt(body, k * 6, 2), c = hexInt(body, k * 6 + 2, 2), ds = hexInt(body, k * 6 + 4, 2);
        steps += s; cal += c; dist += ds; prof.push(s);
      }
      days.push({ date, y, mo, d, steps, cal, dist, prof });
    }
    return days.sort((a, b) => a.y - b.y || a.mo - b.mo || a.d - b.d);
  }

  function decodeSleep() {
    const b = blobs[0x83]; if (!b) return [];
    const nights = [];
    for (const u of splitUnits(b)) {
      let ds = 1;
      while (ds < u.length - 1) {
        const sy = 2000 + u[ds], sm = u[ds + 1], sd = u[ds + 2], sh = u[ds + 3], smi = u[ds + 4];
        const ey = 2000 + u[ds + 5], em = u[ds + 6], ed = u[ds + 7], eh = u[ds + 8], emi = u[ds + 9];
        const sdt = dumpDate(sy, sm, sd), edt = dumpDate(ey, em, ed);
        if (!sdt || !edt) { ds += 16; continue; }
        const total = hexInt(u, ds + 10, 4); const n = hexInt(u, ds + 14, 2); ds += 16;
        const st_sum = {}; const segs = [];
        for (let k = 0; k < n && ds + 5 <= u.length; k++) {
          const st = u[ds], t = hexInt(u, ds + 1, 4); ds += 5;
          segs.push({ st, t }); st_sum[st] = (st_sum[st] || 0) + t;
        }
        nights.push({
          start: `${sdt} ${String(sh).padStart(2, "0")}:${String(smi).padStart(2, "0")}`,
          end: `${edt} ${String(eh).padStart(2, "0")}:${String(emi).padStart(2, "0")}`,
          total, segs,
          light: (st_sum[2] || 0) / 60, deep: (st_sum[3] || 0) / 60,
          rem: (st_sum[6] || 0) / 60, awake: (st_sum[12] || 0) / 60,
        });
      }
    }
    return nights.sort((a, b) => a.start.localeCompare(b.start)).reverse();
  }

  function decodeHR() {
    const b = blobs[0x84]; if (!b) return [];
    const days = [];
    for (const u of splitUnits(b)) {
      if (u.length < 7) continue;
      const y = 2000 + u[0], mo = u[1], d = u[2];
      const date = dumpDate(y, mo, d); if (!date) continue;
      const hr0 = u[6]; const vals = [hr0]; let ds = 7, hr = hr0;
      while (ds < u.length) {
        let [j, dv] = getVarint(u, ds); ds = j + 1; if (ds >= u.length) break;
        let [k, dh] = getVarint(u, ds); ds = k + 1;
        hr += dh; vals.push(hr);
      }
      const v = vals.filter(x => x >= 30 && x <= 220);   // physiological filter
      if (!v.length) continue;
      days.push({
        date, y, mo, d, n: v.length,
        min: Math.min(...v), max: Math.max(...v),
        avg: Math.round(v.reduce((a, x) => a + x, 0) / v.length),
      });
    }
    return days.sort((a, b) => a.y - b.y || a.mo - b.mo || a.d - b.d);
  }

  function decodeAll() {
    return { steps: decodeSteps(), sleep: decodeSleep(), hr: decodeHR() };
  }

  // helpers for CSV export / inspection
  function getBlob(sub) { return blobs[sub] || null; }
  function markerSplit(blob) { return splitUnits(blob); }
  function varint(b, i) { return getVarint(b, i); }

  return { toHex, hexInt, cat, splitUnits, getBlob, markerSplit, varint, getVarint,
           push, clear, decodeSteps, decodeSleep, decodeHR, decodeAll };
});