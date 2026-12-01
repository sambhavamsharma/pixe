/**
 * The files written next to every analysis script in the sandbox.
 *
 * `pixe-data.cjs` is the library the analyst's code calls: load a CSV as
 * objects with numbers already numbers, the usual statistics, charts, and
 * `result()` - the one way a script reports figures. Charts are drawn here, in
 * code, never hand-written by the model: an SVG a model writes is a picture of
 * numbers it made up; one drawn from the data cannot disagree with it.
 *
 * `nonet.cjs` is preloaded with `--require`: Node 24's permission model blocks
 * the file system outside the run folder, child processes and workers, but not
 * the network, so every way out is replaced with a function that throws.
 * Defence in depth, not a boundary of its own - the permission flags are.
 */

export const NO_NETWORK_PRELOAD = `"use strict";
const deny = () => { throw new Error("network access is disabled in the analysis sandbox"); };
globalThis.fetch = async () => deny();
for (const m of ["net", "tls", "http", "https", "http2", "dgram", "dns", "dns/promises"]) {
  try {
    const mod = require(m);
    for (const k of Object.keys(mod)) if (typeof mod[k] === "function" && /connect|request|^get$|createConnection|createSocket|lookup|resolve/i.test(k)) mod[k] = deny;
  } catch {}
}
try { require("net").Socket.prototype.connect = deny; } catch {}
delete globalThis.WebSocket; delete globalThis.EventSource;
`;

export const DATA_HELPERS = `"use strict";
const fs = require("fs");
const path = require("path");
const DATA = process.env.PIXE_DATA_DIR;
const OUT = process.env.PIXE_OUT_DIR;

function parseCsv(text) {
  const rows = []; let row = []; let f = ""; let q = false;
  const s = text.replace(/^\\uFEFF/, "");
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) { if (c === '"') { if (s[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; continue; }
    if (c === '"' && f === "") q = true;
    else if (c === ",") { row.push(f); f = ""; }
    else if (c === "\\n" || c === "\\r") { if (c === "\\r" && s[i + 1] === "\\n") i++; row.push(f); rows.push(row); row = []; f = ""; }
    else f += c;
  }
  if (f !== "" || row.length) { row.push(f); rows.push(row); }
  return rows.filter((r) => r.some((x) => x.trim() !== ""));
}

function toNumber(v) {
  if (typeof v !== "string") return v;
  const t = v.trim().replace(/^[$€£]/, "").replace(/,/g, "");
  if (/^-?\\d*\\.?\\d+(e-?\\d+)?%$/i.test(t)) return Number(t.slice(0, -1)) / 100;
  if (/^-?\\d*\\.?\\d+(e-?\\d+)?$/i.test(t)) return Number(t);
  return v.trim();
}

/** The data files: name -> rows. */
function files() { return fs.readdirSync(DATA).filter((f) => f.endsWith(".csv")); }

/** A CSV as an array of objects; numbers, currency and percentages already numbers. */
function load(name) {
  const file = path.join(DATA, path.basename(name));
  const [header, ...body] = parseCsv(fs.readFileSync(file, "utf8"));
  const keys = header.map((h, i) => (h.trim() || "column_" + (i + 1)));
  return body.map((r) => Object.fromEntries(keys.map((k, i) => [k, toNumber(r[i] ?? "")])));
}

const nums = (xs) => xs.map(Number).filter((n) => Number.isFinite(n));
const sum = (xs) => nums(xs).reduce((a, b) => a + b, 0);
const mean = (xs) => { const n = nums(xs); return n.length ? sum(n) / n.length : NaN; };
const median = (xs) => { const n = nums(xs).sort((a, b) => a - b); if (!n.length) return NaN; const m = n.length >> 1; return n.length % 2 ? n[m] : (n[m - 1] + n[m]) / 2; };
const min = (xs) => Math.min(...nums(xs));
const max = (xs) => Math.max(...nums(xs));
const round = (n, d = 2) => Math.round(n * 10 ** d) / 10 ** d;
const pluck = (rows, key) => rows.map((r) => r[key]);
function groupBy(rows, key) { const g = {}; for (const r of rows) (g[r[key]] ??= []).push(r); return g; }
/** { group: aggregate(rows of that group) } */
function aggregate(rows, key, fn) { return Object.fromEntries(Object.entries(groupBy(rows, key)).map(([k, rs]) => [k, fn(rs)])); }

let reported = {};
/** Report the figures the answer will quote. Call once at the end; values must be numbers or strings. */
function result(obj) {
  reported = { ...reported, ...obj };
  console.log("PIXE_RESULT " + JSON.stringify(reported));
}

const PALETTE = ["#4f46e5", "#0d9488", "#ea580c", "#db2777", "#65a30d", "#0284c7", "#ca8a04", "#7c3aed"];
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const fmt = (n) => Math.abs(n) >= 1e6 ? round(n / 1e6, 1) + "M" : Math.abs(n) >= 1e4 ? round(n / 1e3, 1) + "k" : String(round(n, 2));

let chartCount = 0;
/**
 * Draw a chart to an SVG file and return its name.
 *   { type: "bar" | "line" | "pie" | "scatter", title, labels, values }       one series
 *   { type: "line" | "bar", title, labels, series: { name: values[] } }       several
 *   { type: "scatter", title, points: [[x, y], ...], xLabel, yLabel }
 */
function chart(spec) {
  const W = 640, H = 360, L = 56, R = 16, T = 40, B = 56;
  const type = spec.type || "bar";
  const title = esc(spec.title || "");
  let body = "";
  const series = spec.series ? Object.entries(spec.series) : [[spec.name || "value", spec.values || []]];
  const labels = (spec.labels || []).map(String);
  if (type === "pie") {
    const vals = nums(series[0][1]); const total = sum(vals) || 1;
    let a = -Math.PI / 2; const cx = 200, cy = 200, r = 130;
    vals.forEach((v, i) => {
      const b = a + (v / total) * Math.PI * 2;
      const large = b - a > Math.PI ? 1 : 0;
      body += '<path d="M' + cx + " " + cy + " L" + (cx + r * Math.cos(a)) + " " + (cy + r * Math.sin(a)) + " A" + r + " " + r + " 0 " + large + " 1 " + (cx + r * Math.cos(b)) + " " + (cy + r * Math.sin(b)) + ' Z" fill="' + PALETTE[i % PALETTE.length] + '"/>';
      body += '<rect x="370" y="' + (70 + i * 22) + '" width="12" height="12" fill="' + PALETTE[i % PALETTE.length] + '"/><text x="390" y="' + (80 + i * 22) + '" font-size="12">' + esc(labels[i] ?? i) + " (" + round((v / total) * 100, 1) + "%)</text>";
      a = b;
    });
  } else {
    let xs = [], ys = [];
    if (type === "scatter") { xs = (spec.points || []).map((p) => Number(p[0])); ys = (spec.points || []).map((p) => Number(p[1])); }
    else ys = series.flatMap(([, v]) => nums(v));
    const yMin = Math.min(0, ...ys), yMax = Math.max(...ys, 1);
    const xMin = xs.length ? Math.min(...xs) : 0, xMax = xs.length ? Math.max(...xs) : 1;
    const y = (v) => T + (H - T - B) * (1 - (v - yMin) / (yMax - yMin || 1));
    const x = (v) => L + (W - L - R) * ((v - xMin) / (xMax - xMin || 1));
    for (let i = 0; i <= 4; i++) { const v = yMin + ((yMax - yMin) * i) / 4; body += '<line x1="' + L + '" x2="' + (W - R) + '" y1="' + y(v) + '" y2="' + y(v) + '" stroke="#e5e7eb"/><text x="' + (L - 6) + '" y="' + (y(v) + 4) + '" font-size="11" text-anchor="end" fill="#6b7280">' + fmt(v) + "</text>"; }
    const n = labels.length || Math.max(...series.map(([, v]) => v.length));
    const slot = (W - L - R) / Math.max(n, 1);
    if (type === "scatter") {
      xs.forEach((xv, i) => { body += '<circle cx="' + x(xv) + '" cy="' + y(ys[i]) + '" r="3.5" fill="' + PALETTE[0] + '" fill-opacity="0.7"/>'; });
    } else if (type === "line") {
      series.forEach(([, v], s) => { const pts = nums(v).map((val, i) => (L + slot * (i + 0.5)) + "," + y(val)).join(" "); body += '<polyline points="' + pts + '" fill="none" stroke="' + PALETTE[s % PALETTE.length] + '" stroke-width="2"/>'; });
    } else {
      const bw = (slot * 0.8) / series.length;
      series.forEach(([, v], s) => nums(v).forEach((val, i) => { const top = y(Math.max(val, 0)), bottom = y(Math.min(val, 0)); body += '<rect x="' + (L + slot * i + slot * 0.1 + bw * s) + '" y="' + top + '" width="' + bw + '" height="' + Math.max(bottom - top, 0.5) + '" fill="' + PALETTE[s % PALETTE.length] + '"/>'; }));
    }
    if (type !== "scatter") labels.forEach((lab, i) => { if (n <= 16 || i % Math.ceil(n / 16) === 0) body += '<text x="' + (L + slot * (i + 0.5)) + '" y="' + (H - B + 16) + '" font-size="11" text-anchor="middle" fill="#374151">' + esc(lab.length > 12 ? lab.slice(0, 11) + "…" : lab) + "</text>"; });
    if (series.length > 1) series.forEach(([name], s) => { body += '<rect x="' + (L + s * 120) + '" y="' + (H - 18) + '" width="10" height="10" fill="' + PALETTE[s % PALETTE.length] + '"/><text x="' + (L + s * 120 + 14) + '" y="' + (H - 9) + '" font-size="11">' + esc(name) + "</text>"; });
    if (spec.xLabel) body += '<text x="' + ((L + W - R) / 2) + '" y="' + (H - 22) + '" font-size="11" text-anchor="middle" fill="#6b7280">' + esc(spec.xLabel) + "</text>";
    if (spec.yLabel) body += '<text x="12" y="' + (T - 10) + '" font-size="11" fill="#6b7280">' + esc(spec.yLabel) + "</text>";
  }
  chartCount += 1;
  const file = (spec.file ? path.basename(String(spec.file)).replace(/[^A-Za-z0-9_-]/g, "_").replace(/\\.svg$/, "") : "chart-" + chartCount) + ".svg";
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + W + " " + H + '" font-family="system-ui, sans-serif"><rect width="100%" height="100%" fill="#ffffff"/><text x="' + L + '" y="24" font-size="15" font-weight="600" fill="#111827">' + title + "</text>" + body + "</svg>";
  fs.writeFileSync(path.join(OUT, file), svg);
  console.log("PIXE_CHART " + file);
  return file;
}

module.exports = { files, load, sum, mean, median, min, max, round, pluck, groupBy, aggregate, result, chart };
`;
