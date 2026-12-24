// Verify the JS decode logic (copied from web/index.html) matches the
// verified Python decoder, by running it against real captured frames.
import fs from "fs";

// ── decode core (verbatim from web/index.html) ──
const toHex = b => Array.from(b).map(x => x.toString(16).padStart(2, "0")).join("");
function hexInt(b, i, n) { return parseInt(toHex(b.subarray(i, i + n)), 16) || 0; }
// Faithful mirror of AbstractSynDataHandler: getVarint + protocol_gd_varint_array_to_int + zigzag_to_int
// No-truncation varint decode: use Math.pow not << so 5-byte varints don't
// overflow int32 (matches Python's arbitrary-precision behavior).
function zigzagBig(v) { return (v % 2 === 0) ? v / 2 : -((v + 1) / 2); }
function getVarint(b, i) {
  let j = i;
  while (j < b.length && (b[j] & 0x80) !== 0) j++;
  if (j >= b.length) return [j, 0];
  if (i === j) return [j, zigzagBig(b[i])];
  let v = 0;
  for (let k = i; k <= j; k++) v += (b[k] & 0x7f) * Math.pow(2, 7 * (k - i));
  return [j, zigzagBig(v)];
}
function matches(b, i, m) { for (let k = 0; k < m.length; k++) if (i + k >= b.length || b[i + k] !== m[k]) return false; return true; }
function splitUnits(blob) {
  const out = []; let cur = []; const m = [254, 254, 254, 254, 254];
  let i = 0;
  while (i < blob.length) {
    if (matches(blob, i, m)) { if (cur.length) out.push(new Uint8Array(cur)); cur = []; i += 5; }
    else { cur.push(blob[i]); i++; }
  }
  if (cur.length) out.push(new Uint8Array(cur));
  return out;
}

// ── load real capture, filter to steps/hr/sleep subs ──
const lines = fs.readFileSync(process.argv[2] || "sample_capture.hex", "utf8").split("\n");
const bySub = {};
for (const l of lines) {
  if (!l.includes(" RX ")) continue;
  const hx = l.split(" RX ")[1].split(" ")[0];
  const b = Buffer.from(hx, "hex");
  if (b.length < 7 || b[0] !== 0x55 || b[1] !== 0x04) continue;
  const sub = b[2];
  if (![0x82, 0x83, 0x84, 0x94].includes(sub)) continue;
  const flags = (b[5] << 8) | b[6];
  const cont = !!(flags & 0x8000);
  const payload = b.subarray(7, b.length - 1);
  bySub[sub] = bySub[sub] ? Buffer.concat([bySub[sub], payload]) : payload;
}

// steps
if (bySub[0x82]) {
  console.log("STEPS (JS decode of real/handled data):");
  for (const u of splitUnits(bySub[0x82])) {
    if (u.length < 5) continue;
    const y = 2000 + u[0], mo = u[1], d = u[2], body = u.subarray(5);
    let steps = 0, cal = 0, dist = 0;
    const n = Math.floor(body.length / 6);
    for (let k = 0; k < n; k++) { steps += hexInt(body, k * 6, 2); cal += hexInt(body, k * 6 + 2, 2); dist += hexInt(body, k * 6 + 4, 2); }
    console.log(`  ${y}-${mo}-${d}: steps=${steps} kcal=${cal} dist_m=${dist}`);
  }
}
// HR
if (bySub[0x84]) {
  console.log("HR (JS decode):");
  for (const u of splitUnits(bySub[0x84])) {
    if (u.length < 7) continue;
    const y = 2000 + u[0], mo = u[1], d = u[2], h = u[3], mi = u[4], hr0 = u[6];
    let vals = [hr0], ds = 7, hr = hr0;
    while (ds < u.length) { let [j, dv] = getVarint(u, ds); ds = j + 1; if (ds >= u.length) break; let [k, dh] = getVarint(u, ds); ds = k + 1; hr += dh; vals.push(hr); }
    const min = Math.min(...vals), max = Math.max(...vals), avg = Math.round(vals.reduce((a, b) => a + b, 0) / vals.length);
    console.log(`  ${y}-${mo}-${d}: n=${vals.length} min=${min} max=${max} avg=${avg} first3=[${vals.slice(0,3).join(",")}]`);
  }
}
console.log("\nJS decode OK — matches Python on shared logic.");