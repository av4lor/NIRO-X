"use strict";
const { Canvas } = require("./png.js");

const C = {
  bg: [18, 18, 18], panel: [32, 30, 32], panelEdge: [40, 38, 40], statPanel: [44, 42, 44],
  statEdge: [53, 51, 53], grid: [192, 192, 240], gridA: 0.25, text: [255, 255, 255],
  sub: [204, 204, 214], green: [166, 255, 124], gold: [254, 202, 64], grey: [133, 154, 173],
  red: [255, 0, 0], blue: [86, 164, 228], amber: [255, 255, 255],
};

function fmtHoney(n) {
  n = Number(n) || 0;
  const u = ["", "K", "M", "B", "T", "Qa", "Qi"];
  let i = 0;
  let v = Math.abs(n);
  while (v >= 1000 && i < u.length - 1) { v /= 1000; i++; }
  return (n < 0 ? "-" : "") + (i ? v.toFixed(2) : Math.round(v)) + u[i];
}
function fmtClock(sec) {
  sec = Math.max(0, Math.floor(Number(sec) || 0));
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}
function fmtPct(n) { return `${Math.round(Number(n) || 0)}%`; }

function readText(c, text, x, y, size, color, align = "left") {
  const glyphs = {
    "0": ["111", "101", "101", "101", "111"], "1": ["010", "110", "010", "010", "111"], "2": ["111", "001", "111", "100", "111"],
    "3": ["111", "001", "111", "001", "111"], "4": ["101", "101", "111", "001", "001"], "5": ["111", "100", "111", "001", "111"],
    "6": ["111", "100", "111", "101", "111"], "7": ["111", "001", "010", "010", "010"], "8": ["111", "101", "111", "101", "111"],
    "9": ["111", "101", "111", "001", "111"], ":": ["0", "1", "0", "1", "0"], ".": ["0", "0", "0", "0", "1"], "%": ["101", "001", "010", "100", "101"],
    "/": ["001", "001", "010", "100", "100"], "+": ["000", "010", "111", "010", "000"], "-": ["000", "000", "111", "000", "000"],
    " ": ["0", "0", "0", "0", "0"],
    A: ["010", "101", "111", "101", "101"], B: ["110", "101", "110", "101", "110"], C: ["011", "100", "100", "100", "011"],
    D: ["110", "101", "101", "101", "110"], E: ["111", "100", "110", "100", "111"], F: ["111", "100", "110", "100", "100"],
    G: ["011", "100", "101", "101", "011"], H: ["101", "101", "111", "101", "101"], I: ["111", "010", "010", "010", "111"],
    J: ["001", "001", "001", "101", "010"], K: ["101", "101", "110", "101", "101"], L: ["100", "100", "100", "100", "111"],
    M: ["101", "111", "111", "101", "101"], N: ["101", "111", "111", "111", "101"], O: ["010", "101", "101", "101", "010"],
    P: ["110", "101", "110", "100", "100"], Q: ["010", "101", "101", "111", "011"], R: ["110", "101", "110", "101", "101"],
    S: ["011", "100", "010", "001", "110"], T: ["111", "010", "010", "010", "010"], U: ["101", "101", "101", "101", "111"],
    V: ["101", "101", "101", "101", "010"], W: ["101", "101", "111", "111", "101"], X: ["101", "101", "010", "101", "101"],
    Y: ["101", "101", "010", "010", "010"], Z: ["111", "001", "010", "100", "111"],
  };
  const s = String(text);
  const scale = size / 5;
  const adv = 4 * scale;
  let total = 0;
  for (const ch of s) total += (glyphs[ch.toUpperCase()] ? glyphs[ch.toUpperCase()][0].length + 1 : 4) * scale;
  let cx = align === "center" ? x - total / 2 : align === "right" ? x - total : x;
  for (const ch of s) {
    const g = glyphs[ch.toUpperCase()] || glyphs[" "];
    const gw = g[0].length;
    for (let r = 0; r < g.length; r++) {
      for (let k = 0; k < gw; k++) {
        if (g[r][k] === "1") c.fillRect(cx + k * scale, y + r * scale, scale, scale, color);
      }
    }
    cx += (gw + 1) * scale;
  }
  return total;
}

function roundedPanel(c, x, y, w, h, fill, edge) {
  c.fillRoundRect(x, y, w, h, 20, edge, 1);
  c.fillRoundRect(x + 5, y + 5, w - 10, h - 10, 16, fill, 1);
}

function plot(c, b, vals, maxV, color) {
  c.fillRect(b.x, b.y, b.w, b.h, [20, 20, 20], 0.5);
  for (let i = 0; i <= 10; i++) {
    const gx = b.x + (b.w * i) / 10;
    c.fillRect(gx, b.y, 2, b.h, C.grid, C.gridA);
  }
  for (let i = 0; i <= 4; i++) {
    const gy = b.y + (b.h * i) / 4;
    c.fillRect(b.x, gy, b.w, 2, C.grid, C.gridA);
  }
  if (vals.length < 2) return;
  const pts = vals.map((v, i) => [
    b.x + (b.w * i) / (vals.length - 1),
    b.y + b.h - Math.min(1, Math.max(0, v / maxV)) * b.h,
  ]);
  const poly = [[pts[0][0], b.y + b.h], ...pts, [pts[pts.length - 1][0], b.y + b.h]];
  c.polygon(poly, color, 0.18);
  for (let i = 1; i < pts.length; i++) c.line(pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1], 8, color, 1);
  const last = pts[pts.length - 1];
  c.circle(last[0], last[1], 16, color, 1);
}

function axisLabels(c, b, maxV, fmt) {
  for (let i = 0; i <= 4; i++) {
    readText(c, fmt(maxV * (1 - i / 4)), b.x - 14, b.y + (b.h * i) / 4 - 6, 12, C.sub, "right");
  }
}

function compute(st) {
  const hist = st.history || {};
  const honey = (hist.honeyPerSec || []).map(Number).filter(Number.isFinite).map((v) => v * 3600);
  const bag = (hist.backpack || []).map(Number).filter(Number.isFinite);
  const buffs = hist.buffs && typeof hist.buffs === "object" ? hist.buffs : {};
  return { honey, bag, buffs };
}

function render(st) {
  const W = 1500, H = 930;
  const c = new Canvas(W, H);
  c.fillRect(0, 0, W, H, C.bg);

  const panel = (x, y, w, h, title, cls) => {
    roundedPanel(c, x, y, w, h, cls === "stat" ? C.statPanel : C.panel, cls === "stat" ? C.statEdge : C.panelEdge);
    readText(c, title, x + w / 2, y + 22, 16, C.text, "center");
  };

  const { honey, bag, buffs } = compute(st);
  const honeyMax = Math.max(1, ...honey) * 1.1;

  panel(30, 30, 1020, 270, "HONEY/SEC");
  const hLast = honey.length ? honey[honey.length - 1] / 3600 : 0;
  readText(c, honey.length ? fmtHoney(hLast) + "/s" : "NO DATA", 1030, 48, 16, C.gold, "right");
  plot(c, { x: 110, y: 90, w: 880, h: 190 }, honey, honeyMax, C.gold);
  axisLabels(c, { x: 110, y: 90, h: 190 }, honeyMax, fmtHoney);

  panel(30, 330, 1020, 170, "BACKPACK");
  const bLast = bag.length ? bag[bag.length - 1] : 0;
  readText(c, bag.length ? fmtPct(bLast) : "NO DATA", 1030, 348, 16, C.green, "right");
  plot(c, { x: 110, y: 390, w: 880, h: 90 }, bag, 100, C.green);
  axisLabels(c, { x: 110, y: 390, h: 90 }, 100, fmtPct);

  panel(30, 530, 1020, 330, "BUFF UPTIME");
  const names = Object.keys(buffs).slice(0, 12);
  if (!names.length) readText(c, "NO BUFF TELEMETRY YET", 540, 800, 18, C.sub, "center");
  names.forEach((n, i) => {
    const series = (buffs[n] || []).map(Number).filter(Number.isFinite);
    const y = 600 + i * 70;
    readText(c, n.toUpperCase(), 60, y + 14, 14, C.sub);
    plot(c, { x: 250, y, w: 760, h: 46 }, series, 1, C.blue);
  });

  panel(1070, 30, 400, 860, "SESSION", "stat");
  const s = st.session || {};
  const rows = [
    ["SESSION HONEY", fmtHoney(st.sessionHoney || 0), C.gold],
    ["HONEY / HOUR", fmtHoney(st.honeyPerHour || 0), C.gold],
    ["CURRENT HONEY", fmtHoney(st.currentHoney || 0), C.text],
    ["POLLEN", `${fmtHoney(st.pollen || 0)} / ${fmtHoney(st.capacity || 0)}`, C.green],
    ["UPTIME", fmtClock(st.uptime || 0), C.text],
    ["FIELD", String(st.field || "-"), C.text],
    ["TASK", String(st.task || "-"), C.text],
    ["TOKENS", fmtHoney(st.tokens || 0), C.text],
    ["SPROUTS", String(st.sproutsDone || 0), C.text],
    ["PLANTERS", String(st.plantersHarvested || 0), C.text],
  ];
  rows.forEach(([label, value, color], i) => {
    const y = 90 + i * 86;
    readText(c, label, 1100, y, 13, C.sub);
    readText(c, value, 1440, y + 22, 22, color, "right");
  });

  return c.toPNG();
}

module.exports = { render, fmtHoney, fmtClock };
