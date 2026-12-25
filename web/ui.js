/* Signal · ui.js — presentation-only components.
 *
 * Pure DOM/visual helpers. No Bluetooth, no decoding, no app state.
 * Consumed by app.js. Stays small and dependency-free so external
 * contributors can read it top to bottom.
 */

/* ── format helpers ─────────────────────────────────────────────── */
export const num = n => (n || 0).toLocaleString("en-IN");
export const pad = n => String(n).padStart(2, "0");
// minutes -> "8h 15m"
export const hm = m => {
  m = Math.round(m || 0);
  const h = Math.floor(m / 60), mm = m % 60;
  return h ? `${h}h ${mm}m` : `${mm}m`;
};

export const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/* ── toast ──────────────────────────────────────────────────────── */
let toastTimer;
export function toast(msg) {
  const el = document.getElementById("toast");
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), 2400);
}

/* ── icons (inline SVG, stroke-based, consistent) ───────────────── */
const ICONS = {
  watch:  '<path d="M6 8h12v9a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2z"/><path d="M9 5h6"/><path d="M9 22h6"/>',
  pulse:  '<path d="M3 12h4l3 8 4-16 3 8h4"/>',
  moon:   '<path d="M20 13.5A8 8 0 0 1 10.5 4 8 8 0 1 0 20 13.5z"/>',
  steps:  '<path d="M4 9h4l2-4 3 8 2-3h5"/><path d="M4 16h16"/>',
  code:   '<path d="M9 7l-5 5 5 5"/><path d="M15 7l5 5-5 5"/>',
  download:'<path d="M12 3v12"/><path d="M7 10l5 5 5-5"/><path d="M5 21h14"/>',
  trash:  '<path d="M4 7h16"/><path d="M9 7V5h6v2"/><path d="M6 7l1 13h10l1-13"/>',
  refresh:'<path d="M20 12a8 8 0 1 1-2.3-5.7"/><path d="M20 4v4h-4"/>',
  check:  '<path d="M4 12.5l5 5L20 6.5"/>',
  alert:  '<path d="M12 4L2.5 20h19z"/><path d="M12 10v4"/><path d="M12 17v.5"/>',
  chevL:  '<path d="M15 5l-7 7 7 7"/>',
  chevR:  '<path d="M9 5l7 7-7 7"/>',
  clear:  '<path d="M6 6l12 12M18 6L6 18"/>',
};
export function icon(name, size = 16) {
  const d = ICONS[name] || "";
  return `<svg class="ico" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none"
      stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
}

/* ── tabs ───────────────────────────────────────────────────────── */
export function initTabs(onShow) {
  const tabs = document.querySelectorAll(".tab");
  tabs.forEach(btn => btn.addEventListener("click", () => {
    tabs.forEach(t => t.setAttribute("aria-selected", t === btn ? "true" : "false"));
    document.querySelectorAll(".view").forEach(v => v.classList.remove("active"));
    document.getElementById("view-" + btn.dataset.view).classList.add("active");
    // charts need a nonzero width once visible
    requestAnimationFrame(() => onShow(btn.dataset.view));
  }));
}

/* ── SVG chart primitives ───────────────────────────────────────── */
const SVG_NS = "http://www.w3.org/2000/svg";
function el(tag, attrs) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const k in attrs) node.setAttribute(k, attrs[k]);
  return node;
}

/**
 * Bar chart. items: array of numbers. Returns nothing.
 */
export function barChart(host, items, { height = 160, color = "var(--teal)", unit = "", label = null } = {}) {
  host.innerHTML = "";
  if (!items || !items.length) { host.innerHTML = '<div class="empty sm">No data yet.</div>'; return; }
  const max = Math.max(...items, 1);
  const padB = 22, padT = 10;
  const width = host.clientWidth || 560, H = height;
  const bw = width / items.length;
  const svg = el("svg", { viewBox: `0 0 ${width} ${H}`, preserveAspectRatio: "none", width, height: H, role: "img" });
  for (let g = 0; g <= 3; g++) {
    const y = padT + g * (H - padB - padT) / 3;
    svg.appendChild(el("line", { x1: 0, y1: y, x2: width, y2: y, stroke: "rgba(226,233,244,.05)" }));
  }
  svg.appendChild(el("text", { x: 0, y: padT - 4, "font-size": 9, fill: "var(--faint)" })).textContent = unit;
  items.forEach((value, i) => {
    const h = Math.max(2, value / max * (height - padB - padT));
    const bar = el("rect", {
      x: i * bw + bw * 0.16, y: height - padB - h, width: bw * 0.68, height: h,
      rx: Math.min(3, bw * 0.2), fill: color,
    });
    bar.style.opacity = value ? (value === max ? 1 : .8) : .12;
    const tip = tooltip(host, `${unit ? unit + " " : ""}${num(value)}`);
    bar.addEventListener("mouseenter", () => tip.show());
    bar.addEventListener("mousemove", ev => tip.follow(ev, host));
    bar.addEventListener("mouseleave", () => tip.hide());
    svg.appendChild(bar);
    if (label) {
      svg.appendChild(el("text", {
        x: i * bw + bw / 2, y: height - 6, anchor: "middle", "font-size": 8.5, fill: "var(--faint)",
      })).textContent = label(i);
    }
  });
  host.appendChild(svg);
}

/**
 * Line/area chart. series: [{x, y}]. x is an hour-of-day float.
 */
export function lineChart(host, series, { height = 170, color = "var(--amber)", domain = [0, 24], unit = "", ticks = [0, 6, 12, 18, 24], fill = true } = {}) {
  host.innerHTML = "";
  if (!series || !series.length) { host.innerHTML = '<div class="empty sm">No data yet.</div>'; return; }
  const vals = series.map(p => p.y);
  const mn = Math.min(...vals), mx = Math.max(...vals, mn + 1);
  const padL = 32, padR = 10, padT = 12, padB = 20;
  const width = host.clientWidth || 560, H = height;
  const xOf = x => padL + (x - domain[0]) / (domain[1] - domain[0]) * (width - padL - padR);
  const yOf = y => padT + (1 - (y - mn) / (mx - mn)) * (H - padT - padB);
  const svg = el("svg", { viewBox: `0 0 ${width} ${H}`, preserveAspectRatio: "none", width, height: H, role: "img" });

  // horizontal grid + y labels
  for (let g = 0; g <= 4; g++) {
    const y = padT + g * (H - padT - padB) / 4;
    svg.appendChild(el("line", { x1: padL, y1: y, x2: width - padR, y2: y, stroke: "rgba(226,233,244,.05)" }));
    const lab = el("text", { x: padL - 6, y: y + 3, anchor: "end", "font-size": 8.5, fill: "var(--faint)", "font-variant-numeric": "tabular-nums" });
    lab.textContent = Math.round(mn + (4 - g) * (mx - mn) / 4);
    svg.appendChild(lab);
  }
  // vertical grid + x labels
  ticks.forEach(v => {
    const x = xOf(v);
    svg.appendChild(el("line", { x1: x, y1: padT, x2: x, y2: H - padB, stroke: "rgba(226,233,244,.05)" }));
    const lab = el("text", { x, y: H - 6, anchor: "middle", "font-size": 8.5, fill: "var(--faint)", "font-variant-numeric": "tabular-nums" });
    lab.textContent = v + (v === 24 ? "" : "h");
    svg.appendChild(lab);
  });

  const pts = series.map(p => `${xOf(p.x)},${yOf(p.y)}`);
  if (fill && pts.length > 1) {
    const d = `M ${xOf(series[0].x)} ${H - padB} L ${pts.join(" L ")} L ${xOf(series[series.length - 1].x)} ${H - padB} Z`;
    svg.appendChild(el("path", { d, fill: color, opacity: .1 }));
  }
  svg.appendChild(el("polyline", {
    points: pts.join(" "), fill: "none", stroke: color, "stroke-width": 1.8,
    "stroke-linejoin": "round", "stroke-linecap": "round",
  }));
  // hover crosshair + tooltip
  const tip = tooltip(host, "");
  svg.addEventListener("mousemove", ev => {
    const r = host.getBoundingClientRect();
    const frac = Math.max(0, Math.min(1, (ev.clientX - r.left - padL) / (width - padL - padR)));
    const i = Math.min(series.length - 1, Math.round(frac * (series.length - 1)));
    const p = series[i];
    tip.show(`${p.y} ${unit || ""}`);
    tip.follow(ev, host);
  });
  svg.addEventListener("mouseleave", () => tip.hide());
  host.appendChild(svg);
}

/* ── tooltip helper ─────────────────────────────────────────────── */
function tooltip(host, text) {
  const el = document.createElement("div");
  el.className = "tip";
  el.textContent = text;
  host.style.position = "relative";
  host.appendChild(el);
  return {
    show(t) { if (t) el.textContent = t; el.style.opacity = 1; },
    hide() { el.style.opacity = 0; },
    follow(ev, container) {
      const r = container.getBoundingClientRect();
      el.style.left = Math.max(0, Math.min(ev.clientX - r.left + 10, r.width - 90)) + "px";
      el.style.top = (ev.clientY - r.top - 26) + "px";
    },
  };
}

/* ── sleep hypnogram (small reusable renderer) ──────────────────── */
export function hypnogram(host, segs, startMin, totalMin, { height = 40 } = {}) {
  const ran = Math.max(totalMin, 1);
  let html = "";
  for (const s of segs) {
    const cls = s.st === 2 ? "s-light" : s.st === 3 ? "s-deep" : s.st === 6 ? "s-rem" : s.st === 12 ? "s-awake" : "s-unk";
    html += `<div class="sg ${cls}" title="${stageName(s.st)}: ${hm(s.t)}" style="width:${Math.max(.4, s.t / ran * 100)}%"></div>`;
  }
  host.innerHTML = `<div class="hypno" style="height:${height}px">${html}</div>`;
}
export function stageName(st) {
  return st === 2 ? "light" : st === 3 ? "deep" : st === 6 ? "REM" : st === 12 ? "awake" : "unknown";
}