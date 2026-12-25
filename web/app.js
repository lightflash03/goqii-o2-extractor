/* Signal · app.js — orchestration: Bluetooth, state, rendering.
 *
 * Separation of concerns:
 *   decode.js — pure protocol decoding (shared with tests, never touches DOM)
 *   ui.js     — pure presentation components (charts, icons, toast, tabs)
 *   app.js    — BLE session lifecycle, single-authority state machine,
 *               view rendering. No decoder logic, no chart internals.
 *
 * Actions live in exactly ONE place each:
 *   Connect  — the header's primary button (console hero is informational)
 *   Sync     — the header's primary button (becomes active when connected)
 *   Export   — header menu
 *   Clear    — header icon, confirms first
 */
import { num, pad, hm, MONTHS, DOW, icon, initTabs, barChart, lineChart, hypnogram, stageName, toast } from "./ui.js";

/* ── wire constants ─────────────────────────────────────────────────── */
const SVC = "0000180f-0000-1000-8000-00805f9b34fb";
const CHR = "00002a19-0000-1000-8000-00805f9b34fb";
const SYNC_TYPES = [
  ["steps", 1, [0x55, 4, 0x02]],
  ["sleep", 2, [0x55, 4, 0x03]],
  ["hr", 3, [0x55, 4, 0x04]],
  ["spo2", 6, [0x55, 4, 0x0c]],
  ["stress", 7, [0x55, 4, 0x0f]],
  ["hrv2", 9, [0x55, 4, 0x13]],
];
const INFO_Q = [[0x55, 1, 2], [0x55, 1, 3], [0x55, 1, 7]];

/* ── session state ──────────────────────────────────────────────────── */
let device = null, server = null, char = null;
let rawFrames = [], rawCount = 0, lastFrameAt = 0;
let stepDayIdx = -1, hrDayIdx = -1;
let lastState = "down";

/* ── frame builders (mirror com.blesdk.CmdManager) ──────────────────── */
function crc(b) { let s = 0; for (const x of b) s += x; return s & 0xFF; }
function getFrame(a) { a[4] = a.length - 5; const o = a.slice(); o.push(crc(o)); return new Uint8Array(o); }
function query(c) { return getFrame([c[0], c[1], c[2], 0, 2, 0, 0]); }
function dataSyn(n) { return getFrame([0x55, 4, 1, 0, 3, 0, 0, n]); }

/* ── decode wrappers ────────────────────────────────────────────────── */
const decodeSteps = () => GQ.decodeSteps();
const decodeSleep = () => GQ.decodeSleep();
const decodeHR = () => GQ.decodeHR();
const hasData = () => GQ.decodeSteps().length > 0 || GQ.decodeHR().length > 0 || GQ.decodeSleep().length > 0;

/* ── the single status/sync surface ─────────────────────────────────── */
const $ = id => document.getElementById(id);

function setState(st) {
  lastState = st;
  const connected = (st === "conn" || st === "sync" || st === "done");
  document.body.classList.toggle("is-connected", connected);
  refreshHeader();
  refreshConsole();
}

function refreshHeader() {
  const connected = (lastState === "conn" || lastState === "sync" || lastState === "done");
  const amt = (lastState === "search" || lastState === "sync");

  // status pill — the ONE place connection status is shown
  const pill = $("statusPill");
  const label = {
    down: "Disconnected",
    search: "Searching…",
    conn: "Connected",
    sync: "Syncing…",
    done: "Connected",
    err: "Connection error",
    unsupported: "Bluetooth unavailable",
  }[lastState] || "—";
  pill.dataset.state = lastState;
  pill.querySelector(".pill-label").textContent = device ? `${device.name || "Watch"} · ${label}` : label;

  // primary action: Connect when idle, Sync when connected — never both
  const primary = $("primaryBtn");
  if (connected) {
    primary.hidden = false;
    primary.innerHTML = `${icon("refresh", 15)}<span>${lastState === "sync" ? "Syncing…" : "Sync"}</span>`;
    primary.disabled = lastState === "sync";
  } else {
    primary.hidden = false;
    primary.innerHTML = `${icon("watch", 15)}<span>${amt ? "Searching…" : (lastState === "err" ? "Retry" : "Connect watch")}</span>`;
    primary.disabled = amt;
  }
  $("exportBtn").disabled = !(rawCount > 0 || hasData());
  $("clearBtn").hidden = !(rawCount > 0 || hasData());
}

function refreshConsole() {
  const hero = $("hero");
  const strip = $("connectedStrip");
  const connected = (lastState === "conn" || lastState === "sync" || lastState === "done");
  hero.hidden = connected;
  strip.hidden = !connected;
  if (!connected) {
    // hero: informational; the ACTION lives in the header (one authority)
    const iconName = lastState === "unsupported" ? "alert" : lastState === "err" ? "alert" : "watch";
    const title = {
      down: "Extract your watch data",
      search: "Watching for your device",
      conn: "Connected",
      sync: "Syncing",
      done: "Done",
      err: "Couldn't connect",
      unsupported: "Web Bluetooth unavailable",
    }[lastState] || "Extract your watch data";
    const detail = {
      down: "Connect your GOQii Smart O2 and pull raw health records — steps, heart rate and sleep — straight off the watch into this dashboard.",
      search: "A device picker appeared in your browser. Choose your GOQii Smart O2 to continue.",
      err: "Check the watch is awake and nearby, make sure Bluetooth is on, then try again from the button above.",
      unsupported: "Open this page in Chrome or Edge (desktop or Android) to use Bluetooth.",
    }[lastState] || "";
    $("heroTitle").textContent = title;
    $("heroText").textContent = detail;
    $("heroIcon").innerHTML = icon(iconName, 34);
    $("heroSteps").style.display = lastState === "down" ? "" : "none";
  } else {
    $("stripName").textContent = device ? device.name || "GOQii Smart O2" : "GOQii Smart O2";
    $("stripDetail").textContent = lastState === "sync" ? "Reading records from the watch…" : "Ready · data stays in your browser";
    const syncing = lastState === "sync";
    $("syncing").hidden = !syncing;
    $("doneMark").hidden = syncing;
  }
}

/* ── BLE ────────────────────────────────────────────────────────────── */
async function connect() {
  if (!navigator.bluetooth) { setState("unsupported"); return; }
  if (server && device && device.gatt.connected) { syncData(); return; }
  setState("search");
  try {
    device = await navigator.bluetooth.requestDevice({ filters: [{ namePrefix: "GOQii" }], optionalServices: [SVC] });
    device.addEventListener("gattserverdisconnected", () => { setState("down"); toast("Watch disconnected."); });
    server = await device.gatt.connect();
    const srv = await server.getPrimaryService(SVC);
    char = await srv.getCharacteristic(CHR);
    await char.startNotifications();
    char.addEventListener("characteristicvaluechanged", e => onFrame(new Uint8Array(e.target.value.buffer)));
    setState("conn");
    for (const q of INFO_Q) {
      try { const f = query(q); await char.writeValue(f); logTx(f); } catch (e) { /* ignore info queries */ }
      await sleep(200);
    }
  } catch (e) {
    if (e && e.name === "NotFoundError") { setState("down"); toast("No watch selected."); }
    else { setState("err"); }
  }
}

async function syncData() {
  if (!char) return;
  setState("sync");
  for (const [name, syn, cmd3] of SYNC_TYPES) {
    logTx('── ' + name.toUpperCase() + ' ──');
    try {
      await char.writeValue(dataSyn(syn));
      await sleep(1200);
      const before = lastFrameAt;
      const f = query(cmd3);
      await char.writeValue(f); logTx(f);
      await sleep(4200);
      if (lastFrameAt === before) console.warn(name + ": no data received");
    } catch (e) { console.warn(name, e); }
  }
  await sleep(2400);
  renderAll();
  setState("done");
  toast("Sync complete");
}

function onFrame(buf) {
  if (!buf || buf.length < 4) return;
  lastFrameAt = Date.now();
  rawFrames.push(GQ.toHex(buf)); rawCount++;
  if (buf.length > 9 && buf[0] === 0x55 && buf[1] === 4) GQ.push(buf);
  logRx(GQ.toHex(buf));
}

/* ── raw log (single stream in the Raw view) ────────────────────────── */
function logRaw(kind, hex) {
  const el = document.createElement("span");
  el.className = kind;
  el.textContent = (kind === "tx" ? "↑ " : "↓ ") + hex + "\n";
  $("rawStream").appendChild(el);
  const s = $("rawStream"); if (s) s.scrollTop = s.scrollHeight;
  $("rawFrameCount").textContent = rawCount + " frames";
}
const logRx = hex => logRaw("rx", hex);
const logTx = hex => logRaw("tx", hex);
const sleep = ms => new Promise(r => setTimeout(r, ms));

/* ── HR per-reading series (same decode as decode.js, shared primitives) ── */
function hrSeriesFor(day) {
  const blob = GQ.getBlob(0x84); if (!blob) return [];
  for (const u of GQ.markerSplit(blob)) {
    const y = 2000 + u[0], mo = u[1], d = u[2];
    if (`${y}-${pad(mo)}-${pad(d)}` !== day.date) continue;
    const out = []; let hr = u[6], min = u[3] * 60 + u[4];
    out.push({ x: u[3] + u[4] / 60, y: hr });
    let ds = 7;
    while (ds < u.length) {
      const [j, dv] = GQ.varint(u, ds); ds = j + 1; if (ds >= u.length) break;
      const [k, dh] = GQ.varint(u, ds); ds = k + 1; min += dv; hr += dh;
      if (hr >= 30 && hr <= 220) out.push({ x: (min % 1440) / 60, y: hr });
    }
    return out;
  }
  return [];
}

/* ── renderers ──────────────────────────────────────────────────────── */
function renderOverview() {
  const steps = decodeSteps(), hr = decodeHR(), sleep = decodeSleep();
  const lastHr = hr[hr.length - 1], lastNight = sleep[0];
  const totalSteps = steps.reduce((a, d) => a + d.steps, 0);
  const activeDays = steps.filter(d => d.steps > 0).length;

  $("ovStepsVal").textContent = steps.length ? num(totalSteps) : "—";
  $("ovStepsSub").textContent = steps.length ? `${activeDays} active day(s) · latest ${steps[steps.length - 1].date}` : "No steps synced";
  $("ovHrVal").textContent = lastHr ? lastHr.avg : "—";
  $("ovHrSub").textContent = lastHr ? `avg of ${hr.reduce((a, d) => a + d.n, 0)} readings` : "No heart rate synced";
  $("ovSleepVal").textContent = lastNight ? hm(lastNight.total) : "—";
  $("ovSleepSub").textContent = lastNight ? `${lastNight.start.split(" ")[1]} → ${lastNight.end.split(" ")[1]}` : "No sleep synced";
  $("ovOpenVal").textContent = rawCount ? String(rawCount) : "—";
  $("ovOpenSub").textContent = rawCount ? "BLE frames received" : "Session data";

  $("ovStepCount").textContent = `${steps.length} day(s)`;
  barChart($("ovStepChart"), steps.map(d => d.steps), { height: 150, unit: "steps/day", color: "var(--teal)", label: i => steps[i] ? steps[i].date.slice(5) : "" });
  $("ovHrTitle").textContent = lastHr ? `${lastHr.date} · ${lastHr.avg} avg` : "";
  const hrS = lastHr ? hrSeriesFor(lastHr) : [];
  lineChart($("ovHrChart"), hrS, { height: 150, color: "var(--amber)", unit: "bpm" });
  renderOvSleep(lastNight);
}

function renderOvSleep(n) {
  const el = $("ovSleep");
  if (!n) { el.innerHTML = '<div class="empty sm" style="margin-top:6px">No sleep synced yet.</div>'; return; }
  hypnogram(el, n.segs, 0, n.total, { height: 34 });
}

function renderSteps() {
  const days = decodeSteps();
  const sel = $("stepDay");
  sel.innerHTML = "";
  if (!days.length) { $("stepChart").innerHTML = '<div class="empty sm">No step records synced yet.</div>'; $("stepTableCount").textContent = "0 records"; return; }
  days.forEach((d, i) => { const o = document.createElement("option"); o.value = i; o.textContent = d.date; sel.appendChild(o); });
  if (stepDayIdx < 0 || stepDayIdx >= days.length) stepDayIdx = days.length - 1;
  sel.value = stepDayIdx;
  const cur = days[stepDayIdx];
  barChart($("stepChart"), Array.from({ length: 24 }, (_, h) => cur.prof[h] || 0), { unit: "steps", color: "var(--teal)", label: h => h % 3 === 0 ? String(h) : "" });
  $("stepTableCount").textContent = `${days.length} record(s)`;
  let rows = "";
  for (const d of days) {
    const act = d.prof.filter(v => v > 0).length, mx = Math.max(...d.prof, 1);
    rows += `<tr><td><b>${d.date}</b></td><td class="num">${num(d.steps)}</td><td class="num">${act}h</td>
      <td class="num">${(d.dist / 1000).toFixed(2)} km</td><td class="num">${num(d.cal)} kcal</td></tr>`;
  }
  $("stepTbl").querySelector("tbody").innerHTML = rows;
}

function renderHR() {
  const days = decodeHR();
  const sel = $("hrDay");
  sel.innerHTML = "";
  if (!days.length) { $("hrChart").innerHTML = '<div class="empty sm">No heart-rate records synced yet.</div>'; $("hrTableCount").textContent = "0 records"; return; }
  days.forEach((d, i) => { const o = document.createElement("option"); o.value = i; o.textContent = d.date; sel.appendChild(o); });
  if (hrDayIdx < 0 || hrDayIdx >= days.length) hrDayIdx = days.length - 1;
  sel.value = hrDayIdx;
  lineChart($("hrChart"), hrSeriesFor(days[hrDayIdx]), { height: 200, color: "var(--amber)", unit: "bpm" });
  $("hrTableCount").textContent = `${days.length} record(s)`;
  let rows = "";
  for (const d of days) {
    rows += `<tr><td><b>${d.date}</b></td><td class="num">${d.n}</td><td class="num">${d.min}</td>
      <td class="num"><b>${d.avg}</b> bpm</td><td class="num">${d.max}</td></tr>`;
  }
  $("hrTbl").querySelector("tbody").innerHTML = rows;
}

function renderSleep() {
  const nights = decodeSleep();
  const list = $("sleepList");
  if (!nights.length) { list.innerHTML = '<div class="empty sm">No sleep records synced yet.</div>'; return; }
  let html = "";
  for (const n of nights.slice(0, 7)) {
    const [syy, smo, sdd] = n.start.split(" ")[0].split("-").map(Number);
    const [sh, sm] = n.start.split(" ")[1].split(":").map(Number);
    const startMin = sh * 60 + sm, ran = Math.max(n.total, 1);
    const endClock = (startMin + ran) % (24 * 60);
    const dateLabel = `${DOW[new Date(syy, smo - 1, sdd).getDay()]} ${sdd} ${MONTHS[smo - 1]}`;
    let hypno = "";
    for (const s of n.segs) {
      const cls = s.st === 2 ? "s-light" : s.st === 3 ? "s-deep" : s.st === 6 ? "s-rem" : s.st === 12 ? "s-awake" : "s-unk";
      hypno += `<div class="sg ${cls}" title="${stageName(s.st)}: ${hm(s.t)}" style="width:${Math.max(.4, s.t / ran * 100)}%"></div>`;
    }
    html += `<details class="night"${n === nights[0] ? " open" : ""}>
      <summary>
        <div class="date-m"><div class="a">${dateLabel}</div><div class="b">${n.start.slice(0, 10)}</div></div>
        <div class="meta"><div class="dur">${hm(n.total)}</div>
          <div class="span">${n.start.split(" ")[1]} → ${n.end.split(" ")[1]}</div></div>
        <span class="seg-n">${n.segs.length} segs</span>
      </summary>
      <div class="sum">
        <div class="hypno">${hypno}</div>
        <div class="timeaxis"><span>${pad(Math.floor(startMin / 60))}:${pad(startMin % 60)}</span>
          <span>midnight</span><span>${pad(Math.floor(endClock / 60))}:${pad(endClock % 60)}</span></div>
        <div class="breakdown">
          ${n.light ? `<span class="blk b-light"><i>light</i> ${hm(n.light * 60)}</span>` : ""}
          ${n.deep ? `<span class="blk b-deep"><i>deep</i> ${hm(n.deep * 60)}</span>` : ""}
          ${n.rem ? `<span class="blk b-rem"><i>REM</i> ${hm(n.rem * 60)}</span>` : ""}
          ${n.awake ? `<span class="blk b-awake"><i>awake</i> ${hm(n.awake * 60)}</span>` : ""}
        </div>
      </div></details>`;
  }
  list.innerHTML = html;
}

function renderRaw() {
  const steps = decodeSteps(), hr = decodeHR(), sleep = decodeSleep();
  const meta = [
    ["Data channel", "0x180F / 0x2A19"],
    ["Steps days", steps.length],
    ["HR days", hr.length],
    ["Sleep nights", sleep.length],
    ["Frames received", rawCount],
    ["Device", "GOQii Smart O2 (BLE)"],
    ["Processing", "in-browser · no cloud"],
  ];
  $("rawMeta").innerHTML = meta.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join("");
  $("rawFrameCount").textContent = rawCount + " frames";
}

function renderAll() {
  renderOverview();
  renderSteps();
  renderHR();
  renderSleep();
  renderRaw();
  refreshHeader();
}

/* ── export ──────────────────────────────────────────────────────────── */
function download(name, content, mime) {
  const b = new Blob([content], { type: mime });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(b); a.download = name; a.click(); URL.revokeObjectURL(a.href);
}
function exportHRDetail() {
  const b = GQ.getBlob(0x84); if (!b) return [];
  const rows = [];
  for (const u of GQ.markerSplit(b)) {
    const y = 2000 + u[0], mo = u[1], d = u[2];
    if (y < 1999 || y > 2100 || mo < 1 || mo > 12 || d < 1 || d > 31) continue;
    let hr = u[6], min = u[3] * 60 + u[4];
    rows.push({ t: `${y}-${pad(mo)}-${pad(d)} ${pad(u[3])}:${pad(u[4])}`, bpm: hr });
    let ds = 7;
    while (ds < u.length) {
      const [j, dv] = GQ.varint(u, ds); ds = j + 1; if (ds >= u.length) break;
      const [k, dh] = GQ.varint(u, ds); ds = k + 1; min += dv; hr += dh;
      if (hr >= 30 && hr <= 220) {
        const hh = Math.floor(min / 60) % 24, mm = min % 60;
        rows.push({ t: `${y}-${pad(mo)}-${pad(d)} ${pad(hh)}:${pad(mm)}`, bpm: hr });
      }
    }
  }
  return rows;
}
function exportSleepDetail() {
  const nights = decodeSleep(), rows = [];
  for (const n of nights) for (const s of n.segs) rows.push({ start: n.start, end: n.end, state: s.st, min: s.t });
  return rows;
}
function buildExport(fmt) {
  const ts = new Date().toISOString().slice(0, 19).replace(/:/g, "-").replace("T", "_");
  if (fmt === "json") {
    download(`goqii_data_${ts}.json`, JSON.stringify({ steps: decodeSteps(), sleep: decodeSleep(), hr: decodeHR() }, null, 1), "application/json");
  } else if (fmt === "csv") {
    let out = "— Steps/day —\ndate,steps,kcal,dist_km,hourly\n";
    for (const d of decodeSteps()) out += `${d.date},${d.steps},${d.cal},${(d.dist / 1000).toFixed(2)},${d.prof.join(" ")}\n`;
    out += "\n— Heart rate (per reading) —\ntime,bpm\n";
    for (const r of exportHRDetail()) out += `${r.t},${r.bpm}\n`;
    out += "\n— Sleep (per segment) —\nstart,end,state,minute\n";
    for (const r of exportSleepDetail()) out += `"${r.start}","${r.end}",${r.state},${r.min}\n`;
    download(`goqii_full_${ts}.csv`, out, "text/csv");
  } else if (fmt === "raw") {
    download(`goqii_raw_${ts}.hex`, rawFrames.join("\n") || "(no frames captured)", "text/plain");
  }
  toast("Download started");
  closeMenu();
}

/* ── wiring ──────────────────────────────────────────────────────────── */
let menuOpen = false;
function closeMenu() { menuOpen = false; $("exportMenu").hidden = true; }

function init() {
  initTabs(view => {
    if (view === "overview") renderOverview();
    else if (view === "steps") renderSteps();
    else if (view === "heart") renderHR();
    else if (view === "sleep") renderSleep();
    else if (view === "raw") renderRaw();
  });

  $("primaryBtn").addEventListener("click", () => {
    if (lastState === "conn" || lastState === "sync" || lastState === "done") syncData();
    else connect();
  });

  $("exportBtn").addEventListener("click", e => {
    e.stopPropagation();
    menuOpen = !menuOpen;
    $("exportMenu").hidden = !menuOpen;
  });
  document.addEventListener("click", closeMenu);
  document.querySelectorAll("#exportMenu button").forEach(b =>
    b.addEventListener("click", () => buildExport(b.dataset.fmt)));

  $("clearBtn").addEventListener("click", () => {
    if (!confirm("Clear all extracted data from this session?")) return;
    GQ.clear(); rawFrames = []; rawCount = 0;
    $("rawStream").innerHTML = ""; $("rawFrameCount").textContent = "0 frames";
    renderAll();
    setState(lastState === "down" ? "down" : "done");
    toast("Session cleared");
  });

  $("stepDay").addEventListener("change", e => { stepDayIdx = +e.target.value; renderSteps(); });
  $("hrDay").addEventListener("change", e => { hrDayIdx = +e.target.value; renderHR(); });

  // raw HEX / Annotations toggle (presentation only)
  document.querySelectorAll("[data-m]").forEach(b => b.addEventListener("click", () => {
    document.querySelectorAll("[data-m]").forEach(x => x.setAttribute("aria-selected", x === b ? "true" : "false"));
  }));

  setState("down");
  renderAll();
}

document.addEventListener("DOMContentLoaded", init);

/* Debug / QA surface (additionally useful for contributors):
 * lets page automation drive the state machine without a real watch.
 * Not used by the UI itself. */
window.Signal = { setState, refreshHeader, refreshConsole, renderAll, hasData };