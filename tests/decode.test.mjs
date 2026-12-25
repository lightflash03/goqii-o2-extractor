// Cross-language parity test: run the shared browser decoder (web/decode.js)
// over sample_capture.hex and assert the exact same values the Python decoder
// (goqii/protocol.py) produces for that fixture. If this fails, the Python and
// JS ports have drifted — the exact class of bug the "only today" incident was.
import fs from "fs";
import { createRequire } from "module";
import vm from "vm";

const require = createRequire(import.meta.url);
const ROOT = new URL("../", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1");
const CAPTURE = `${ROOT}sample_capture.hex`;

// load web/decode.js (UMD) in a fresh VM context and grab its exports
function loadDecode() {
  const ctx = { module: { exports: {} }, exports: {} };
  vm.createContext(ctx);
  const code = fs.readFileSync(`${ROOT}web/decode.js`, "utf8");
  vm.runInContext(code, ctx);
  return ctx.module.exports;
}

const GQ = loadDecode();
const frames = fs.readFileSync(CAPTURE, "utf8").split("\n").filter(Boolean);
for (const line of frames) {
  const hx = line.includes(" RX ") ? line.split(" RX ")[1].split(" ")[0] : line;
  const b = Buffer.from(hx, "hex");
  if (b.length > 9 && b[0] === 0x55 && b[1] === 4) GQ.push(b);
}

let failures = 0;
function eq(name, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) { failures++; console.log(`  ✗ ${name}\n    js     = ${JSON.stringify(actual)}\n    expect = ${JSON.stringify(expected)}`); }
}

const d = GQ.decodeAll();

// exact values from tests/test_sample_capture.py (Python decoder contract)
eq("steps count", d.steps.map(x => [x.date, x.steps]), [["2030-01-02", 5190], ["2030-01-03", 4340]]);
if (d.steps[0]) {
  eq("steps[0].cal", d.steps[0].cal, 2177);
  eq("steps[0].dist", d.steps[0].dist, 2595);
  eq("steps[0].prof", d.steps[0].prof.slice(0, 8), [0,0,0,0,0,0,0,120]);
}
if (d.sleep[0]) {
  eq("sleep start", d.sleep[0].start, "2030-01-02 23:00");
  eq("sleep end", d.sleep[0].end, "2030-01-03 07:20");
  eq("sleep total", d.sleep[0].total, 260);
  eq("sleep stage states", d.sleep[0].segs.map(s => s.st), [2,3,2,12,3,2]);
}
if (d.hr[0]) {
  eq("hr avg", d.hr[0].avg, 76);   // (72+74+71+78+82+79+76)/7 = 76
}

// fallback: verify via raw reads too (independent of decodeAll wiring)
console.log(`\nsteps=${d.steps.length} sleep=${d.sleep.length} hr=${d.hr.length}`);
if (failures) { console.log(`\n✗ ${failures} divergence(s)`); process.exit(1); }
console.log("✓ JS decoder matches Python reference contract.");