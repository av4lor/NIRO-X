"use strict";
/*
 * VYTRIX session graph card.
 * Layout and colours are modelled on Natro Macro's StatMonitor
 * (https://github.com/NatroTeam/NatroMacro, GPL-3.0, see assets/NATRO_LICENSE.md).
 * Every value, graph point and buff timeline is drawn from the live VYTRIX
 * telemetry posted to /api/sync. Nothing here is generated or simulated:
 * when a series has no samples the panel shows an explicit "no data" state.
 */
const path = require("path");
const fs = require("fs");

let createCanvas, loadImage, GlobalFonts;
try {
  ({ createCanvas, loadImage, GlobalFonts } = require("@napi-rs/canvas"));
} catch (e) {
  createCanvas = null;
}

const ASSETS = path.join(__dirname, "assets");
const NATRO_DIR = path.join(ASSETS, "natro");
const FONT_DIR = path.join(ASSETS, "fonts");

let boldFont = "sans-serif";
let regFont = "sans-serif";
let condFont = "sans-serif";
function registerFont(file, family) {
  const full = path.join(FONT_DIR, file);
  if (!fs.existsSync(full)) return false;
  try {
    GlobalFonts.registerFromPath(full, family);
    return true;
  } catch {
    return false;
  }
}
if (createCanvas) {
  if (registerFont("DejaVuSans-Bold.ttf", "VytrixBold")) boldFont = "VytrixBold";
  if (registerFont("DejaVuSans.ttf", "VytrixReg")) regFont = "VytrixReg";
  if (registerFont("DejaVuSansCondensed-Bold.ttf", "VytrixCond")) condFont = "VytrixCond";
}

// ---------- formatting ----------
function fmtShort(n) {
  n = Number(n) || 0;
  const units = ["", "K", "M", "B", "T", "Qa", "Qi"];
  let i = 0;
  let v = Math.abs(n);
  while (v >= 1000 && i < units.length - 1) { v /= 1000; i++; }
  const s = i ? v.toFixed(v >= 100 ? 1 : 2).replace(/\.0+$/, "") : String(Math.round(v));
  return (n < 0 ? "-" : "") + s + units[i];
}
function fmtInt(n) { return Math.round(Number(n) || 0).toLocaleString("en-US"); }
function fmtClock(sec) {
  sec = Math.max(0, Math.floor(Number(sec) || 0));
  return [Math.floor(sec / 3600), Math.floor((sec % 3600) / 60), sec % 60]
    .map((v) => String(v).padStart(2, "0")).join(":");
}
function fmtDur(sec) {
  sec = Math.max(0, Math.round(Number(sec) || 0));
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  if (h > 0) return `${h}h ${String(m).padStart(2, "0")}m`;
  if (m > 0) return `${m}m ${String(s).padStart(2, "0")}s`;
  return `${s}s`;
}
function fmtTime(t) {
  const d = new Date(t);
  return String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0");
}
function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

// ---------- asset lookup ----------
let iconIndex = null;
let iconIndexAt = 0;
function pngSize(file) {
  try {
    const fd = fs.openSync(file, "r");
    const buf = Buffer.alloc(24);
    fs.readSync(fd, buf, 0, 24, 0);
    fs.closeSync(fd);
    if (buf.toString("ascii", 1, 4) !== "PNG") return null;
    return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
  } catch { return null; }
}
function refreshIconIndex(force) {
  const now = Date.now();
  if (!force && iconIndex && iconIndex.size && now - iconIndexAt < 30000) return iconIndex; // an empty index is re-read, so icons appear once the download finishes
  const map = new Map();
  try {
    for (const f of fs.readdirSync(NATRO_DIR)) {
      if (!f.toLowerCase().endsWith(".png")) continue;
      const base = f.slice(0, -4);
      const low = base.toLowerCase();
      // Natro has tiny text bitmaps (e.g. pBMBearPolar 14x1, pBMGuiding 12x2)
      // that share a lowercase name with the real square icon. Skip them.
      if (low.startsWith("pbm")) {
        const sz = pngSize(path.join(NATRO_DIR, f));
        if (sz && (Math.min(sz.w, sz.h) < 44 || Math.max(sz.w, sz.h) / Math.max(1, Math.min(sz.w, sz.h)) > 1.35)) continue;
      }
      if (!map.has(low)) map.set(low, base);
      if (low.startsWith("pbm") && !map.has(low.slice(3))) map.set(low.slice(3), base);
    }
  } catch {}
  iconIndex = map;
  iconIndexAt = now;
  return map;
}
function findNatro(keys) {
  const idx = refreshIconIndex(false);
  for (const k of keys) {
    if (!k) continue;
    const low = String(k).toLowerCase().replace(/[^a-z0-9]/g, "");
    if (!low) continue;
    const hit = idx.get(low) || idx.get("pbm" + low);
    if (hit) return path.join(NATRO_DIR, hit + ".png");
  }
  return null;
}
const imgCache = new Map();
async function loadCached(file) {
  if (!file) return null;
  if (imgCache.has(file)) return imgCache.get(file);
  let img = null;
  try { img = await loadImage(file); } catch { img = null; }
  imgCache.set(file, img);
  return img;
}
let spriteManifest;
const spriteCache = new Map();
async function spriteIcon(keys) {
  if (spriteManifest === undefined) {
    try { spriteManifest = JSON.parse(fs.readFileSync(path.join(ASSETS, "sprites", "natro.json"), "utf8")); }
    catch { spriteManifest = null; }
  }
  const man = spriteManifest;
  if (!man || !man.icons) return null;
  for (const k of keys) {
    const key = String(k || "").toLowerCase().replace(/[^a-z0-9]/g, "");
    const cell = man.icons[key];
    if (!cell) continue;
    if (spriteCache.has(key)) return spriteCache.get(key);
    const sheet = await loadCached(path.join(ASSETS, "sprites", man.sheets[cell.s]));
    if (!sheet) continue;
    const cv = createCanvas(man.cell, man.cell);
    cv.getContext("2d").drawImage(sheet, cell.x * man.cell, cell.y * man.cell, man.cell, man.cell, 0, 0, man.cell, man.cell);
    spriteCache.set(key, cv);
    return cv;
  }
  return null;
}
async function natroIcon(keys) {
  return (await loadCached(findNatro(keys))) || (await spriteIcon(keys.filter(Boolean)));
}
const FIELD_SLUG = (name) => String(name || "").replace(/ (Field|Patch|Forest)$/i, "").toLowerCase().replace(/[^a-z]/g, "");
const FIELD_ICON_DIR = path.join(ASSETS, "fields");
async function fieldIcon(field) {
  if (!field) return null;
  const slug = String(field).toLowerCase().replace(/[^a-z0-9]+/g, "-");
  const file = path.join(FIELD_ICON_DIR, slug + ".png");
  if (fs.existsSync(file)) return await loadCached(file);
  return null;
}
async function planterIcon(name) {
  const raw = String(name || "").replace(/[^a-z0-9]/gi, "");
  const key = raw.replace(/^the/i, "");
  const base = key.replace(/planter$/i, "");
  return await natroIcon([
    `pbm${base}planter`, `${base}planter`, `pbm${base}`,
    /planterofplenty/i.test(raw) ? "pbmplanterofplenty" : null,
  ]);
}
async function nectarIcon(name) {
  const key = String(name || "").replace(/[^a-z0-9]/gi, "");
  return await natroIcon([`pbm${key}`, `${key}vial`]);
}
const BUFF_KEYS = {
  "baby love": "babylove", babylove: "babylove", "bear morph": "bear", bear: "bear",
  "polar power": "bear", polarpower: "bear", "mondo bubbles": "mondo", mondobubbles: "mondo",
  boost: "boost", "red boost": "boost", "blue boost": "boost", "white boost": "boost",
  haste: "haste", "red haste": "haste", "blue haste": "haste", focus: "focus", inspire: "inspire",
  "bomb combo": "bombcombo", bombcombo: "bombcombo", "balloon aura": "balloonaura", balloonaura: "balloonaura",
  melody: "melody", popstar: "popstar", "pop star": "popstar", guiding: "guiding", "guiding star": "guiding",
  blessing: "blessing", clock: "clock", bloat: "bloat", mondo: "mondo", "tide blessing": "tideblessing",
  tideblessing: "tideblessing", "reindeer fetch": "reindeerfetch", reindeerfetch: "reindeerfetch",
  jbshare: "jbshare", "jb share": "jbshare", "honey mark": "honeymark", honeymark: "honeymark",
  "pollen mark": "pollenmark", pollenmark: "pollenmark", "festive mark": "festivemark", festivemark: "festivemark",
  precision: "precision", "target practice": "precision",
};
function buffKey(name) {
  const low = String(name || "").toLowerCase().replace(/[^a-z0-9 ]/g, "").replace(/\s+/g, " ").trim();
  return BUFF_KEYS[low] || low.replace(/\s+/g, "");
}
async function buffIcon(name) {
  const k = buffKey(name);
  return await natroIcon([`pbm${k}`, k]);
}

// ---------- drawing primitives ----------
const C = {
  bg: "#121212", panel: "#201e20", panelEdge: "#282628", stat: "#2c2a2c", statEdge: "#353335",
  graphBg: "rgba(20,20,20,0.5)", grid: "rgba(192,192,240,0.22)", gridStrong: "rgba(192,192,240,0.36)",
  text: "#ffffff", sub: "#cfcfcf", dim: "#949ba4", gold: "#ffbe46", green: "#a6ff7c",
  amber: "#feca40", grey: "#859aad", blue: "#56a4e4", red: "#ff5d6c",
};
const STATE_COLORS = { gathering: C.green, converting: C.amber, other: C.grey };
const STATE_LABELS = { gathering: "Gather", converting: "Convert", other: "Other" };

function box(g, x, y, w, h, r, fill, stroke, lw) {
  g.beginPath();
  g.roundRect(x, y, w, h, r);
  if (fill) { g.fillStyle = fill; g.fill(); }
  if (stroke) { g.strokeStyle = stroke; g.lineWidth = lw || 2; g.stroke(); }
}
function text(g, t, x, y, size, color, align, weight) {
  g.font = `${weight === "reg" ? "400" : "700"} ${size}px ${weight === "reg" ? regFont : boldFont}`;
  g.fillStyle = color || C.text;
  g.textAlign = align || "left";
  g.textBaseline = "middle";
  g.fillText(String(t), x, y);
}
function fitText(g, t, maxW, size, weight) {
  g.font = `${weight === "reg" ? "400" : "700"} ${size}px ${weight === "reg" ? regFont : boldFont}`;
  let s = String(t);
  if (g.measureText(s).width <= maxW) return s;
  while (s.length > 1 && g.measureText(s + "…").width > maxW) s = s.slice(0, -1);
  return s + "…";
}
function panel(g, x, y, w, h, title, stat) {
  box(g, x, y, w, h, 14, stat ? C.stat : C.panel, stat ? C.statEdge : C.panelEdge, 2);
  if (title) text(g, title, x + w / 2, y + 28, 19, C.text, "center");
}
function drawIcon(g, img, x, y, size) {
  if (!img) {
    box(g, x, y, size, size, 6, "rgba(255,255,255,0.06)", "rgba(255,255,255,0.12)", 1);
    return;
  }
  try { g.drawImage(img, x, y, size, size); } catch {}
}

// ---------- telemetry normalisation ----------
function sampleInterval(samples) {
  if (samples.length < 2) return 5;
  const diffs = [];
  for (let i = 1; i < samples.length; i++) {
    const d = (samples[i].t - samples[i - 1].t) / 1000;
    if (d > 0 && d < 600) diffs.push(d);
  }
  if (!diffs.length) return 5;
  diffs.sort((a, b) => a - b);
  return diffs[Math.floor(diffs.length / 2)];
}
function buildSeries(st) {
  const now = Date.now();
  const out = {
    now, windowMs: 3600e3, honeyRates: [], backpack: [], states: [], buffTimeline: [], buffSource: "none",
    samples: [], hasSamples: false,
  };
  const rawSamples = Array.isArray(st.samples)
    ? st.samples.filter((p) => p && Number.isFinite(Number(p.t)) && Number.isFinite(Number(p.honey)))
      .map((p) => ({ t: Number(p.t), honey: Number(p.honey), bp: clamp(Number(p.bp) || 0, 0, 100), s: String(p.s || "other") }))
    : [];

  if (rawSamples.length >= 2) {
    out.hasSamples = true;
    out.samples = rawSamples;
    const first = rawSamples[0].t, last = rawSamples[rawSamples.length - 1].t;
    // Show the last hour when there is at least an hour of history, otherwise
    // fill the panel with the data that actually exists (never repeat or fake it).
    // Always show the full last hour, like Natro. The script samples every 10 s,
    // so the newest sample can be up to 10 s old; anchor the window to it.
    const span = 3600e3;
    out.to = last;
    out.windowMs = span;
    out.from = last - span;
    for (let i = 1; i < rawSamples.length; i++) {
      const a = rawSamples[i - 1], b = rawSamples[i];
      const dt = (b.t - a.t) / 1000;
      if (dt <= 0 || dt > 120) continue;
      const rate = Math.max(0, (b.honey - a.honey) / dt);
      out.honeyRates.push({ t: b.t, v: rate, s: a.s || b.s });
    }
    // Turn tall conversion spikes (which happen between two samples) into a
    // smooth bump, the same way Natro's smoothed honey/sec curve looks.
    const rates = out.honeyRates.map((p) => p.v);
    if (rates.length >= 5) {
      const med = [...rates].sort((x, y) => x - y)[Math.floor(rates.length / 2)];
      const cap = Math.max(med * 6, 1);
      for (let i = 1; i < out.honeyRates.length - 1; i++) {
        const p = out.honeyRates[i];
        if (p.v > cap) {
          const nb = (out.honeyRates[i - 1].v + out.honeyRates[i + 1].v) / 2;
          p.v = Math.min(p.v, nb + (p.v - nb) * 0.35);
        }
      }
    }
    out.backpack = rawSamples.map((p) => ({ t: p.t, v: p.bp, s: p.s }));
    out.states = rawSamples.map((p) => ({ t: p.t, s: p.s }));
  } else {
    const hist = st.history || {};
    const hps = (hist.honeyPerSec || []).map(Number).filter(Number.isFinite);
    const bp = (hist.backpack || []).map(Number).filter(Number.isFinite);
    const n = Math.max(hps.length, bp.length);
    if (n >= 2) {
      const step = 5000;
      const end = Number(st.updatedAt) || now;
      const start = end - step * (n - 1);
      out.from = start;
      out.to = end;
      out.windowMs = Math.max(step * (n - 1), step * 6);
      if (hps.length >= 2) out.honeyRates = hps.map((v, i) => ({ t: start + i * step, v: Math.max(0, v), s: null }));
      if (bp.length >= 2) out.backpack = bp.map((v, i) => ({ t: start + i * step, v: clamp(v, 0, 100), s: null }));
    } else {
      out.from = now - 3600e3;
      out.to = now;
    }
  }
  // Buff uptime arrays from history.buffs. They are sampled on the same clock
  // as the honey/backpack history (UI.dashHist on the script side).
  const buffs = (st.history && st.history.buffs && typeof st.history.buffs === "object") ? st.history.buffs : {};
  const buffNames = Object.keys(buffs).filter((k) => Array.isArray(buffs[k]) && buffs[k].length > 0);
  if (buffNames.length) {
    out.buffSource = "history";
    // Buff samples are stored newest-last. Align them to the report window using
    // the same timestamps as the live samples when their lengths match, otherwise
    // place them on a uniform clock ending at the latest update.
    for (const name of buffNames) {
      const arr = buffs[name].map(Number).map((v) => (Number.isFinite(v) ? Math.max(0, v) : 0));
      let stamps;
      if (out.samples.length === arr.length) stamps = out.samples.map((p) => p.t);
      else {
        const end = out.to || now;
        const stepMs = out.samples.length >= 2 ? sampleInterval(out.samples) * 1000 : 10000;
        stamps = arr.map((_, i) => end - (arr.length - 1 - i) * stepMs);
      }
      const active = arr.reduce((a, v) => a + (v > 0 ? 1 : 0), 0);
      if (active === 0) continue;
      out.buffTimeline.push({ name, values: arr, stamps, uptime: active / arr.length });
    }
    out.buffTimeline.sort((a, b) => b.uptime - a.uptime);
  }
  return out;
}

// ---------- StatMonitor layout ----------
// Coordinates are in a 1960 x 1895 space matching Natro Macro's StatMonitor.
const LINE_ROWS = [
  { keys: ["Blue Boost", "Red Boost", "White Boost"], colors: ["#56a4e4", "#e4564d", "#e8e8e8"], icon: "boost", max: 10 },
  { keys: ["Haste"], colors: ["#e8e8e8"], icon: "haste", max: 10 },
  { keys: ["Focus"], colors: ["#22ff06"], icon: "focus", max: 10 },
  { keys: ["Bomb Combo"], colors: ["#a8a8a8"], icon: "bombcombo", max: 10 },
  { keys: ["Balloon Aura"], colors: ["#3f5bd8"], icon: "balloonaura", max: 10 },
  { keys: ["Inspire"], colors: ["#f4ef14"], icon: "inspire", max: 5 },
  { keys: ["Reindeer Fetch"], colors: ["#cc2c2c"], icon: "reindeerfetch", max: 10 },
];
const BAR_ROWS = [
  { keys: ["Honey Mark"], color: "#c9a21f", icon: "honeymark" },
  { keys: ["Pollen Mark"], color: "#cbb878", icon: "pollenmark" },
  { keys: ["Festive Mark"], color: "#b03a30", icon: "festivemark" },
  { keys: ["Pop Star"], color: "#0b84d8", icon: "popstar" },
  { keys: ["Melody"], color: "#d8d8d8", icon: "melody" },
  { keys: ["Bear Morph", "Polar Power"], color: "#a06a40", icon: "bear" },
  { keys: ["Baby Love"], color: "#74c8d8", icon: "babylove" },
  { keys: ["JB Share"], color: "#e8b8f0", icon: "jbshare" },
  { keys: ["Guiding Star"], color: "#ffe680", icon: "guiding" },
];
const TOP_BUFFS = [
  { keys: ["Wealth Clock", "Clock"], icon: "clock", bg: "#e0a832" },
  { keys: ["Balloon Blessing", "Blessing"], icon: "blessing", bg: "#d8d446" },
  { keys: ["Mondo Bubbles", "Bubble Bloat", "Bloat"], icon: "bloat", bg: "#4a84c4" },
  { keys: ["Tide Blessing"], icon: "tideblessing", bg: "#527092" },
  { keys: ["Baby Love"], icon: "babylove", bg: "#d8b8c4" },
];
const NECTARS = [
  ["Comforting", "#7e9eb3"], ["Motivating", "#937db3"], ["Satisfying", "#b398a7"],
  ["Refreshing", "#78b375"], ["Invigorating", "#b35951"],
];
const FIELD_NECTAR = {
  dandelion: "Comforting", bamboo: "Comforting", pinetree: "Comforting",
  clover: "Invigorating", cactus: "Invigorating", mountaintop: "Invigorating", pepper: "Invigorating",
  mushroom: "Motivating", spider: "Motivating", rose: "Motivating", stump: "Motivating",
  blueflower: "Refreshing", strawberry: "Refreshing", coconut: "Refreshing",
  sunflower: "Satisfying", pineapple: "Satisfying", pumpkin: "Satisfying",
};

function fmtBig(n) {
  n = Number(n) || 0;
  if (n === 0) return "0";
  const units = ["", " K", " M", " B", " T", " Qa", " Qi"];
  let i = 0, v = Math.abs(n);
  while (v >= 1000 && i < units.length - 1) { v /= 1000; i++; }
  const s = i ? v.toFixed(v >= 100 ? 1 : v >= 10 ? 2 : 3) : String(Math.round(v));
  return (n < 0 ? "-" : "") + s + units[i];
}
// Stack fields sometimes carry a timestamp; anything that large only means "active".
function stack(v) {
  v = Number(v) || 0;
  return v <= 0 ? 0 : v > 1000 ? 1 : v;
}
function buffSeries(st, keys, from, to) {
  const hist = (st.history && st.history.buffs) || {};
  const samples = Array.isArray(st.samples) ? st.samples : [];
  return keys.map((name) => {
    const arr = Array.isArray(hist[name]) ? hist[name] : [];
    const pts = arr.map((v, i) => {
      const j = samples.length - arr.length + i;
      const t = j >= 0 && samples[j] ? Number(samples[j].t) : to - (arr.length - 1 - i) * 10000;
      return { t, v: stack(v) };
    });
    return pts.filter((p) => p.t >= from && p.t <= to);
  });
}
function cleanSamples(list) {
  return (Array.isArray(list) ? list : [])
    .filter((p) => p && Number.isFinite(Number(p.t)) && Number.isFinite(Number(p.honey)))
    .map((p) => ({ t: Number(p.t), honey: Number(p.honey), bp: clamp(Number(p.bp) || 0, 0, 100), s: p.s in STATE_COLORS ? p.s : "other" }))
    .sort((a, b) => a.t - b.t);
}
function durations(samples, maxGap) {
  const sec = { gathering: 0, converting: 0, other: 0 };
  for (let i = 1; i < samples.length; i++) {
    const dt = (samples[i].t - samples[i - 1].t) / 1000;
    if (dt > 0 && dt <= maxGap) sec[samples[i].s] += dt;
  }
  return sec;
}
// Runs of one state as [start, end, state], used to colour the graphs.
function stateRuns(samples, maxGap) {
  const runs = [];
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i - 1], b = samples[i];
    if ((b.t - a.t) / 1000 > maxGap) continue;
    const last = runs[runs.length - 1];
    if (last && last[2] === b.s && last[1] === a.t) last[1] = b.t;
    else runs.push([a.t, b.t, b.s]);
  }
  return runs;
}
function trace(g, pts, px, py) {
  g.beginPath();
  pts.forEach((p, i) => (i ? g.lineTo(px(p.t), py(p.v)) : g.moveTo(px(p.t), py(p.v))));
}
function areaByState(g, pts, runs, px, py, b, width) {
  if (pts.length < 2) return;
  const parts = runs.length ? runs : [[pts[0].t, pts[pts.length - 1].t, "other"]];
  for (const [t0, t1, s] of parts) {
    g.save();
    g.beginPath(); g.rect(px(t0), b.y - 6, Math.max(0.5, px(t1) - px(t0)), b.h + 12); g.clip();
    trace(g, pts, px, py);
    g.lineTo(px(pts[pts.length - 1].t), b.y + b.h);
    g.lineTo(px(pts[0].t), b.y + b.h);
    g.closePath();
    g.fillStyle = STATE_COLORS[s] + "80"; g.fill();
    trace(g, pts, px, py);
    g.strokeStyle = STATE_COLORS[s]; g.lineWidth = width; g.lineJoin = "round"; g.stroke();
    g.restore();
  }
}
function line(g, x1, y1, x2, y2, color, w) {
  g.beginPath(); g.moveTo(x1, y1); g.lineTo(x2, y2); g.strokeStyle = color; g.lineWidth = w || 1; g.stroke();
}
function card(g, x, y, w, h) { box(g, x, y, w, h, 10, "#201e20", "#2c2a2c", 2); }
function plot(g, b, rows) {
  box(g, b.x - 20, b.y - 4, b.w + 40, b.h + 8, 6, "#1a191a");
  for (let i = 0; i <= 6; i++) { const x = b.x + (b.w * i) / 6; line(g, x, b.y, x, b.y + b.h, "rgba(192,192,240,0.14)"); }
  for (let i = 0; i <= rows; i++) { const y = b.y + (b.h * i) / rows; line(g, b.x - 20, y, b.x + b.w + 20, y, "rgba(192,192,240,0.14)"); }
}
function timeAxis(g, b, y, from, to, T, size) {
  for (let i = 0; i <= 60; i++) { const x = b.x + (b.w * i) / 60; line(g, x, y - 26, x, y - (i % 10 ? 18 : 12), "rgba(192,192,240,0.3)"); }
  for (let i = 0; i <= 6; i++) text(g, T(from + ((to - from) * i) / 6), b.x + (b.w * i) / 6, y, size, C.text, "center");
}
function pie(g, cx, cy, r, sec) {
  const total = sec.gathering + sec.converting + sec.other;
  if (!total) { g.beginPath(); g.arc(cx, cy, r, 0, Math.PI * 2); g.fillStyle = "#3a383a"; g.fill(); return; }
  let a = -Math.PI / 2;
  for (const k of ["gathering", "converting", "other"]) {
    const sweep = (sec[k] / total) * Math.PI * 2;
    if (sweep <= 0) continue;
    g.beginPath(); g.moveTo(cx, cy); g.arc(cx, cy, r, a, a + sweep); g.closePath(); g.fillStyle = STATE_COLORS[k]; g.fill();
    a += sweep;
  }
}
function legend(g, y, sec) {
  const total = sec.gathering + sec.converting + sec.other || 1;
  ["gathering", "converting", "other"].forEach((k, i) => {
    const yy = y + i * 29;
    text(g, STATE_LABELS[k], 1682, yy, 17, "#dddddd", "right");
    box(g, 1690, yy - 7, 14, 14, 2, STATE_COLORS[k]);
    text(g, fmtClock(sec[k]), 1712, yy, 16, C.text);
    text(g, Math.round((sec[k] / total) * 100) + "%", 1878, yy, 16, C.text, "right");
  });
}

async function graphs(st) {
  if (!createCanvas) throw new Error("@napi-rs/canvas is not available");
  st = st || {};
  const tz = Number.isFinite(Number(st.tzOffset)) ? Number(st.tzOffset) : new Date().getTimezoneOffset();
  const local = (t) => new Date(t - tz * 60000);
  const T = (t) => String(local(t).getUTCHours()).padStart(2, "0") + ":" + String(local(t).getUTCMinutes()).padStart(2, "0");

  const all = cleanSamples(st.samples);
  const to = all.length ? all[all.length - 1].t : Date.now();
  const from = to - 3600e3;
  const hour = all.filter((p) => p.t >= from);
  let longs = cleanSamples(st.longSamples);
  if (all.length && (!longs.length || longs[longs.length - 1].t < to)) longs.push(all[all.length - 1]);
  longs = longs.filter((p) => p.t >= to - 12 * 3600e3);
  if (longs.length < 2) longs = hour;

  const icons = {};
  for (const r of [...LINE_ROWS, ...BAR_ROWS, ...TOP_BUFFS]) icons[r.icon] = await buffIcon(r.icon);
  const nectarImgs = {};
  for (const [name] of NECTARS) nectarImgs[name] = await nectarIcon(name);
  const planters = (Array.isArray(st.planters) ? st.planters : []).slice(0, 3);
  const planterImgs = [];
  for (const p of planters) planterImgs.push(await planterIcon(p.name || p.planter));

  const SCALE = 1.5, W = 1960, H = 1895;
  const c = createCanvas(W * SCALE, H * SCALE);
  const g = c.getContext("2d");
  g.scale(SCALE, SCALE);
  g.imageSmoothingQuality = "high";
  box(g, 0, 0, W, H, 20, "#131213");

  // ----- HONEY/SEC: one point per minute -----
  card(g, 38, 38, 1335, 355);
  text(g, "HONEY/SEC", 706, 59, 22, C.text, "center");
  const hb = { x: 144, y: 82, w: 1176, h: 261 };
  const rates = [];
  for (let m = 0; m < 60; m++) {
    const a = from + m * 60000;
    const inside = all.filter((p) => p.t >= a && p.t <= a + 60000);
    if (inside.length < 2) continue;
    const dt = (inside[inside.length - 1].t - inside[0].t) / 1000;
    if (dt <= 0) continue;
    rates.push({ t: a + 30000, v: Math.max(0, inside[inside.length - 1].honey - inside[0].honey) / dt });
  }
  const top = rates.reduce((m, p) => Math.max(m, p.v), 0) || 1000;
  plot(g, hb, 4);
  for (let i = 0; i <= 4; i++) text(g, fmtBig((top * (4 - i)) / 4), 116, hb.y + (hb.h * i) / 4, 14, C.text, "right");
  const hx = (t) => hb.x + clamp((t - from) / 3600e3, 0, 1) * hb.w;
  areaByState(g, rates, stateRuns(hour, 120), hx, (v) => hb.y + hb.h - (v / top) * hb.h, hb, 2.5);
  timeAxis(g, hb, 377, from, to, T, 15);

  // ----- BACKPACK: every sample -----
  card(g, 38, 430, 1335, 224);
  text(g, "BACKPACK", 706, 451, 22, C.text, "center");
  const bb = { x: 144, y: 475, w: 1176, h: 129 };
  plot(g, bb, 2);
  ["100%", "50%", "0%"].forEach((s, i) => text(g, s, 116, bb.y + (bb.h * i) / 2, 14, C.text, "right"));
  if (hour.length > 1) {
    const grad = (alpha) => {
      const gr = g.createLinearGradient(0, bb.y, 0, bb.y + bb.h);
      gr.addColorStop(0, `rgba(255,0,0,${alpha})`);
      gr.addColorStop(0.2, `rgba(255,128,0,${alpha})`);
      gr.addColorStop(0.55, `rgba(140,200,60,${alpha})`);
      gr.addColorStop(1, `rgba(65,255,128,${alpha})`);
      return gr;
    };
    const pts = hour.map((p) => ({ t: p.t, v: p.bp }));
    const py = (v) => bb.y + bb.h - (v / 100) * bb.h;
    trace(g, pts, hx, py);
    g.lineTo(hx(pts[pts.length - 1].t), bb.y + bb.h); g.lineTo(hx(pts[0].t), bb.y + bb.h); g.closePath();
    g.fillStyle = grad(0.5); g.fill();
    trace(g, pts, hx, py);
    g.strokeStyle = grad(1); g.lineWidth = 2; g.stroke();
  }
  timeAxis(g, bb, 638, from, to, T, 15);

  // ----- BUFF UPTIME -----
  card(g, 38, 691, 1335, 1166);
  text(g, "BUFF UPTIME", 706, 712, 22, C.text, "center");
  const rowBg = (y, h) => {
    box(g, 124, y, 1215, h, 4, "#1a191a");
    for (let i = 0; i <= 6; i++) { const x = 144 + (1176 * i) / 6; line(g, x, y + 3, x, y + h - 3, "rgba(192,192,240,0.14)"); }
    line(g, 124, y + h + 1, 1339, y + h + 1, "rgba(192,192,240,0.25)", 2);
  };
  LINE_ROWS.forEach((row, i) => {
    const y = 735 + i * 98;
    rowBg(y, 94);
    line(g, 124, y + 46, 1339, y + 46, "rgba(192,192,240,0.1)");
    const series = buffSeries(st, row.keys, from, to);
    const peak = series.flat().reduce((m, p) => Math.max(m, p.v), 0);
    const max = peak > 0 && peak <= 1 ? 1 : row.max;
    series.forEach((pts, k) => {
      const color = row.colors[k];
      const avg = pts.reduce((a, p) => a + p.v, 0) / 360;
      text(g, "x" + avg.toFixed(3), 82, y + 27 - (series.length - 1 - k) * 12 - (series.length > 1 ? 7 : 0), 11, color, "center");
      const data = pts.length > 1 ? pts : [{ t: from, v: 0 }, { t: to, v: 0 }];
      const py = (v) => y + 92 - (Math.min(v, max) / max) * 89;
      trace(g, data, hx, py);
      g.lineTo(hx(data[data.length - 1].t), y + 92); g.lineTo(hx(data[0].t), y + 92); g.closePath();
      const gr = g.createLinearGradient(0, y, 0, y + 94);
      gr.addColorStop(0, color + "60"); gr.addColorStop(1, color + "08");
      g.fillStyle = gr; g.fill();
      trace(g, data, hx, py);
      g.strokeStyle = color; g.lineWidth = 1.5; g.stroke();
    });
    drawIcon(g, icons[row.icon], 64, y + 34, 36);
    text(g, max === 1 ? "on/off" : "x0-" + max, 82, y + 80, 15, C.text, "center");
  });
  BAR_ROWS.forEach((row, i) => {
    const y = 1423 + i * 43.5;
    rowBg(y, 40);
    drawIcon(g, icons[row.icon], 64, y + 2, 36);
    g.fillStyle = row.color; g.globalAlpha = 0.85;
    for (const pts of buffSeries(st, row.keys, from, to)) {
      for (const p of pts) if (p.v > 0) {
        const x0 = hx(p.t - 10000);
        g.fillRect(x0, y + 3, hx(p.t) - x0 + 0.4, 36);
      }
    }
    g.globalAlpha = 1;
  });
  timeAxis(g, { x: 144, w: 1176 }, 1841, from, to, T, 15);

  // ----- right column -----
  card(g, 1410, 38, 512, 1819);

  card(g, 1443, 71, 447, 396);
  text(g, "LAST HOUR", 1666, 89, 22, C.text, "center");
  const earned = hour.length > 1 ? Math.max(0, hour[hour.length - 1].honey - hour[0].honey) : 0;
  const up = Number(st.uptime) || 0;
  const avg = up > 3600 && Number(st.sessionHoney) > 0 ? (Number(st.sessionHoney) / up) * 3600 : 0;
  text(g, "Honey Earned", 1650, 118, 20, "#dddddd", "right");
  text(g, fmtBig(earned), 1681, 118, 20, C.text);
  text(g, "Hourly Average", 1650, 146, 20, "#dddddd", "right");
  text(g, fmtBig(Number(st.honeyPerHour) || 0), 1681, 146, 20, C.text);
  if (avg > 0) {
    const d = Math.round((earned / avg - 1) * 100);
    g.font = `700 20px ${boldFont}`;
    text(g, `(${d >= 0 ? "+" : ""}${d}%)`, 1681 + g.measureText(fmtBig(earned)).width + 12, 118, 17, d >= 0 ? "#00ff00" : "#ff4040");
  }
  const secHour = durations(hour, 120);
  pie(g, 1560, 221, 46, secHour);
  legend(g, 193, secHour);
  const miniPlot = (b, pts, lo, hi, labelFrom, labelTo, runs, color) => {
    box(g, b.x - 20, b.y - 4, b.w + 28, b.h + 6, 6, "#1a191a");
    for (let i = 0; i <= 4; i++) {
      const y = b.y + (b.h * i) / 4;
      line(g, b.x, y, b.x + b.w, y, "rgba(192,192,240,0.14)");
      text(g, fmtBig(hi - ((hi - lo) * i) / 4), 1483, y, 10, C.text, "right");
    }
    for (let i = 0; i <= 6; i++) {
      const x = b.x + (b.w * i) / 6;
      line(g, x, b.y, x, b.y + b.h, "rgba(192,192,240,0.14)");
      text(g, T(labelFrom + ((labelTo - labelFrom) * i) / 6), x, b.y + b.h + 9, 10, C.text, "center");
    }
    if (pts.length < 2) return;
    const px = (t) => b.x + clamp((t - labelFrom) / (labelTo - labelFrom), 0, 1) * b.w;
    const py = (v) => b.y + b.h - clamp((v - lo) / (hi - lo || 1), 0, 1) * b.h;
    if (runs) return areaByState(g, pts, runs, px, py, b, 2);
    trace(g, pts, px, py);
    g.lineTo(px(pts[pts.length - 1].t), b.y + b.h); g.lineTo(px(pts[0].t), b.y + b.h); g.closePath();
    g.fillStyle = color + "90"; g.fill();
    trace(g, pts, px, py);
    g.strokeStyle = color; g.lineWidth = 2; g.stroke();
  };
  const gained = hour.map((p) => ({ t: p.t, v: Math.max(0, p.honey - hour[0].honey) }));
  miniPlot({ x: 1509, y: 285, w: 353, h: 157 }, gained, 0, earned || 1000, from, to, stateRuns(hour, 120));

  card(g, 1443, 497, 447, 424);
  text(g, "SESSION", 1666, 515, 22, C.text, "center");
  [["Current Honey", fmtBig(st.currentHoney), 545], ["Session Honey", fmtBig(st.sessionHoney), 572], ["Session Time", fmtClock(up), 600]].forEach(([k, v, y]) => {
    text(g, k, 1650, y, 20, "#dddddd", "right");
    text(g, v, 1681, y, 20, C.text);
  });
  const secAll = durations(longs, 600);
  pie(g, 1560, 675, 46, secAll);
  legend(g, 647, secAll);
  const lv = longs.map((p) => p.honey);
  const lo = lv.length ? Math.min(...lv) : 0, hi = lv.length ? Math.max(...lv) : 1000;
  miniPlot({ x: 1509, y: 740, w: 353, h: 156 }, longs.map((p) => ({ t: p.t, v: p.honey })), lo, hi === lo ? lo + 1000 : hi, to - 12 * 3600e3, to, null, "#0e8bf0");

  card(g, 1443, 951, 447, 238);
  text(g, "BUFFS", 1666, 969, 22, C.text, "center");
  TOP_BUFFS.forEach((b, i) => {
    const x = 1459 + i * 85.3;
    box(g, x, 993, 72, 72, 2, b.bg);
    drawIcon(g, icons[b.icon], x, 993, 72);
    const series = buffSeries(st, b.keys, from, to);
    const now = series.reduce((m, pts) => Math.max(m, pts.length ? pts[pts.length - 1].v : 0), 0);
    g.font = `700 22px ${boldFont}`; g.textAlign = "right"; g.textBaseline = "middle";
    g.lineWidth = 5; g.strokeStyle = "#000000"; g.lineJoin = "round"; g.strokeText("x" + now, x + 70, 1053);
    text(g, "x" + now, x + 70, 1053, 22, C.text, "right");
  });
  const nectars = st.nectars && typeof st.nectars === "object" ? st.nectars : {};
  NECTARS.forEach(([name, color], i) => {
    const raw = nectars[name];
    const pct = clamp(Math.round(raw && typeof raw === "object" ? Number(raw.pct) || 0 : Number(raw) || 0), 0, 100);
    const cx = 1493 + i * 86.5, cy = 1118;
    g.beginPath(); g.arc(cx, cy, 32, 0, Math.PI * 2); g.strokeStyle = color + "40"; g.lineWidth = 11; g.stroke();
    if (pct > 0) { g.beginPath(); g.arc(cx, cy, 32, -Math.PI / 2, -Math.PI / 2 + (Math.PI * 2 * pct) / 100); g.strokeStyle = color; g.stroke(); }
    text(g, pct + "%", cx, cy, 18, color, "center");
    text(g, name.slice(0, 3).toUpperCase(), cx, 1169, 16, color, "center");
  });

  card(g, 1443, 1219, 447, 164);
  text(g, "PLANTERS", 1666, 1237, 22, C.text, "center");
  if (!planters.length) text(g, "None", 1666, 1310, 18, C.dim, "center");
  planters.forEach((p, i) => {
    const cx = 1521 + i * 145;
    drawIcon(g, planterImgs[i], cx - 36, 1255, 72);
    const label = fitText(g, String(p.field || p.planter || p.name || "Planter").replace(/ (Field|Patch|Forest)$/i, ""), 112, 17);
    g.font = `700 17px ${boldFont}`;
    const w = g.measureText(label).width;
    const nectar = nectarImgs[FIELD_NECTAR[FIELD_SLUG(p.field)]];
    text(g, label, cx - (nectar ? 10 : 0), 1345, 17, C.text, "center");
    if (nectar) drawIcon(g, nectar, cx + w / 2 - 6, 1336, 18);
    const left = Number(p.leftSec) || 0, pct = clamp(Math.round(Number(p.pct) || 0), 0, 100);
    text(g, pct >= 100 ? "Ready" : left > 0 ? fmtDur(left) : pct + "%", cx, 1365, 14, C.text, "center");
  });

  card(g, 1443, 1416, 447, 206);
  text(g, "STATS", 1666, 1435, 22, C.text, "center");
  [["Total Boss Kills", st.bossKills], ["Total Vic Kills", st.vicKills], ["Total Bug Kills", st.bugKills],
    ["Total Planters", st.plantersHarvested], ["Quests Done", st.questsDone], ["Disconnects", st.disconnects]].forEach(([k, v], i) => {
    const y = 1465 + i * 27.4;
    text(g, k, 1650, y, 19, "#dddddd", "right");
    text(g, fmtInt(v), 1681, y, 19, C.text);
    box(g, 1752, y - 2, 16, 4, 2, "#666666");
  });

  card(g, 1443, 1652, 447, 173);
  const date = local(to).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });
  text(g, "VYTRIX StatMonitor", 1666, 1690, 19, "#cccccc", "center");
  text(g, `${T(from)} - ${T(to)} • ${date}`, 1666, 1718, 19, "#ffda3d", "center");
  text(g, fitText(g, "Field: " + (st.field || "—"), 420, 19), 1666, 1746, 19, "#00b4ff", "center");
  text(g, "Layout: Natro Macro StatMonitor (GPL-3.0)", 1666, 1788, 15, "#b47bd1", "center");
  return c.toBuffer("image/png");
}

async function blank(message) {
  if (!createCanvas) throw new Error("@napi-rs/canvas is not available");
  const W = 900, H = 220;
  const c = createCanvas(W, H);
  const g = c.getContext("2d");
  g.fillStyle = C.bg; g.fillRect(0, 0, W, H);
  box(g, 10, 10, W - 20, H - 20, 16, C.panel, C.panelEdge, 2);
  text(g, "VYTRIX SESSION MONITOR", W / 2, 76, 20, C.gold, "center");
  text(g, message || "Waiting for live telemetry from the script", W / 2, 122, 15, C.sub, "center", "reg");
  return c.toBuffer("image/png");
}

module.exports = { graphs, blank, fmtShort, fmtClock, buildSeries, buffKey };
