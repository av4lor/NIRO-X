const http = require("http");
const https = require("https");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const statCard = require("./statcard.js");
let report = null;
try { report = require("./report.js"); } catch (e) { console.log("report renderer unavailable: " + (e && e.message)); }

const PORT = process.env.PORT || 3000;
const DASHBOARD_CANDIDATES = ["NIRO-X-dashboard.html", "NIRO-X-dashboard.html"];
const DASHBOARD_FILE = path.join(__dirname, DASHBOARD_CANDIDATES.find(n => fs.existsSync(path.join(__dirname, n))) || DASHBOARD_CANDIDATES[0]);
const LOGO_FILE = path.join(__dirname, "NIRO-X_Logo.webp");
const DATA_FILE = path.join(__dirname, "relay_data.json");
const NATRO_DIR = path.join(__dirname, "assets", "natro");
const DASHBOARD_URL = process.env.NIROX_DASHBOARD_URL || "https://niro-x.onrender.com/";
const NATRO_REPO = "NatroTeam/NatroMacro";
const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
let natroState = { status: "idle", icons: 0, error: null };
const ONLINE_WINDOW_MS = 15000;
const RETAIN_MS = 12 * 60 * 60 * 1000;

function retained(st) {
  const t = Math.max(st.lastScriptContact || 0, st.updatedAt || 0);
  return t > 0 && Date.now() - t <= RETAIN_MS;
}

function httpGetText(url, redirectsLeft = 3) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers: { "User-Agent": "niro-relay/1.0", Accept: "application/vnd.github+json" } }, (resp) => {
      if (resp.statusCode >= 300 && resp.statusCode < 400 && resp.headers.location && redirectsLeft > 0) {
        resp.resume();
        return resolve(httpGetText(resp.headers.location, redirectsLeft - 1));
      }
      if (resp.statusCode !== 200) { resp.resume(); return reject(new Error("HTTP " + resp.statusCode + " for " + url)); }
      let data = "";
      resp.setEncoding("utf8");
      resp.on("data", (c) => { data += c; });
      resp.on("end", () => resolve(data));
    });
    req.on("error", reject);
    req.setTimeout(20000, () => req.destroy(new Error("timeout")));
  });
}

function countNatroIcons() {
  try { return fs.readdirSync(NATRO_DIR).filter((f) => f.endsWith(".png")).length; } catch { return 0; }
}

let natroPromise = null;
let natroLastTry = 0;
const NATRO_MIN_ICONS = 300;

async function listNatroBitmapFiles() {
  try {
    const repo = JSON.parse(await httpGetText(`https://api.github.com/repos/${NATRO_REPO}`));
    const branch = repo.default_branch || "main";
    const tree = JSON.parse(await httpGetText(`https://api.github.com/repos/${NATRO_REPO}/git/trees/${branch}?recursive=1`));
    const files = (tree.tree || []).map((e) => e.path).filter((p) => /^nm_image_assets\/[^/]+\/bitmaps\.ahk$/.test(p));
    if (files.length) return { branch, files };
  } catch (e) {
    console.log("GitHub file list failed (" + String(e.message || e) + "), trying jsDelivr");
  }
  const flat = JSON.parse(await httpGetText(`https://data.jsdelivr.com/v1/package/gh/${NATRO_REPO}@main/flat`));
  const files = (flat.files || []).map((f) => String(f.name || "").replace(/^\//, "")).filter((p) => /^nm_image_assets\/[^/]+\/bitmaps\.ahk$/.test(p));
  if (!files.length) throw new Error("No bitmap files found in " + NATRO_REPO);
  return { branch: "main", files };
}

async function fetchNatroBitmapFile(branch, f) {
  const urls = [
    `https://raw.githubusercontent.com/${NATRO_REPO}/${branch}/${f}`,
    `https://cdn.jsdelivr.net/gh/${NATRO_REPO}@${branch}/${f}`,
  ];
  let lastErr = null;
  for (const url of urls) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try { return await httpGetText(url); } catch (e) { lastErr = e; }
    }
  }
  throw lastErr || new Error("download failed: " + f);
}

function syncNatroAssets() {
  if (natroPromise) return natroPromise;
  natroLastTry = Date.now();
  natroState = { status: "loading", icons: countNatroIcons(), error: null };
  natroPromise = (async () => {
    try {
      fs.mkdirSync(NATRO_DIR, { recursive: true });
      const { branch, files } = await listNatroBitmapFiles();
      let failed = 0;
      const pat = /(bitmaps\["([A-Za-z0-9_]+)"\]|(pBM[A-Za-z0-9_]+))\s*:=\s*Gdip_BitmapFromBase64\("([A-Za-z0-9+\/=]+)"\)/g;
      for (const f of files) {
        try {
          const txt = await fetchNatroBitmapFile(branch, f);
          for (const m of txt.matchAll(pat)) {
            const name = m[2] || m[3];
            const file = path.join(NATRO_DIR, name + ".png");
            if (fs.existsSync(file)) continue;
            const data = Buffer.from(m[4], "base64");
            if (data.subarray(0, 8).equals(PNG_SIG)) fs.writeFileSync(file, data);
          }
        } catch (e) { failed++; console.log("Natro file skipped (" + f + "): " + String(e.message || e)); }
      }
      natroIndex = null;
      natroState = { status: "ready", icons: countNatroIcons(), error: failed ? failed + " bitmap files failed" : null };
      console.log(`Natro icons ready: ${natroState.icons}`);
    } catch (e) {
      natroState = { status: "error", icons: countNatroIcons(), error: String(e.message || e) };
      console.log("Natro icon sync failed: " + natroState.error);
    } finally {
      natroPromise = null;
    }
  })();
  return natroPromise;
}

function ensureNatroAssets() {
  if (natroPromise) return natroPromise;
  if (countNatroIcons() >= NATRO_MIN_ICONS) return null;
  if (Date.now() - natroLastTry < 5 * 60 * 1000) return null;
  return syncNatroAssets();
}

async function waitForNatro(maxMs) {
  const p = ensureNatroAssets() || natroPromise;
  if (!p) return;
  await Promise.race([p, new Promise((r) => setTimeout(r, maxMs))]);
}

function blankState() {
  return {
    online: false,
    updatedAt: null,
    username: "",
    userId: null,
    avatarUrl: "",
    currentHoney: 0,
    sessionHoney: 0,
    honeyPerHour: 0,
    honeyPerSec: 0,
    pollen: 0,
    capacity: 0,
    uptime: 0,
    field: "",
    task: "",
    balloonPollen: 0,
    balloonBlessing: 0,
    ticketCost: 0,
    ticketsPurchased: 0,
    amulets: [],
    hive: [],
    blender: null,
    guidingStar: [],
    planters: [],
    nectars: {},
    itemsDelta: {},
    sessionItems: [],
    inventory: {},
    bondBuffs: { moonAmulet: 0, giftedPuppy: false, reindeerAntlers: 0 },
    history: { honeyPerSec: [], backpack: [] },
    theme: { am: "#ffbe46", am2: "#9b5cff", bg0: "#0b0912", pn: "#151024", tx: "#f4f1ff" },
    logs: [],
  };
}

let userStates = {};
try {
  if (fs.existsSync(DATA_FILE)) {
    const raw = JSON.parse(fs.readFileSync(DATA_FILE, "utf8"));
    if (raw && typeof raw === "object") userStates = raw;
  }
} catch {
  userStates = {};
}

let saveTimer = null;
function scheduleSave() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    try { fs.writeFileSync(DATA_FILE, JSON.stringify(userStates)); } catch {}
  }, 20000);
}

const thumbCache = new Map();

// Upright (non-rotated) 5-point 3D star matching the Session tab SVG
const STAR_D = "M0-70l16 46 48-2-38 30 14 46-40-27-40 27 14-46-38-30 48 2z";
const LOGO_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-72 -78 148 148" width="256" height="256"><path transform="translate(5 7)" d="${STAR_D}" fill="#8e8e96"/><path d="${STAR_D}" fill="#f2f2f3"/></svg>`;

// High-resolution transparent Tabby Bee face SVG (preserves forehead stripes & features on Event Bee green background)
const TABBY_FACE_SVG =
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128">` +
  `<rect x="33" y="-6" width="11" height="31" rx="5.5" fill="#9ca3af"/>` +
  `<rect x="58" y="-6" width="12" height="36" rx="6" fill="#9ca3af"/>` +
  `<rect x="84" y="-6" width="11" height="31" rx="5.5" fill="#9ca3af"/>` +
  `<path d="M24 44 C35 37 49 41 53 49 C50 58 37 60 25 57 C21 54 21 47 24 44 Z" fill="#ffffff"/>` +
  `<path d="M104 44 C93 37 79 41 75 49 C78 58 91 60 103 57 C107 54 107 47 104 44 Z" fill="#ffffff"/>` +
  `<path d="M-2 60 L44 68" stroke="#ffffff" stroke-width="5.2" stroke-linecap="round"/>` +
  `<path d="M-2 77 L44 74" stroke="#ffffff" stroke-width="5.2" stroke-linecap="round"/>` +
  `<path d="M130 60 L84 68" stroke="#ffffff" stroke-width="5.2" stroke-linecap="round"/>` +
  `<path d="M130 77 L84 74" stroke="#ffffff" stroke-width="5.2" stroke-linecap="round"/>` +
  `<path d="M55 68 Q64 73 73 68 Q68 74 64 78 Q60 74 55 68 Z" fill="#ffffff"/>` +
  `<path d="M64 77 L64 85" stroke="#ffffff" stroke-width="5" stroke-linecap="round"/>` +
  `<path d="M47 84 C50 93 60 93 64 85 C68 93 78 93 81 84" fill="none" stroke="#ffffff" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>` +
  `</svg>`;
const TABBY_FACE_BUF = Buffer.from(TABBY_FACE_SVG, "utf8");

let natroIndex = null;
let natroIndexAt = 0;

// ---- Sprite sheets ----
const SPRITE_DIR = path.join(__dirname, "assets", "sprites");
const HIVE_FACE_DIR = path.join(__dirname, "assets", "hivefaces");
const spriteManifests = {};
const spriteCellCache = new Map();
function loadSpriteManifest(name) {
  if (spriteManifests[name] !== undefined) return spriteManifests[name];
  let man = null;
  try { man = JSON.parse(fs.readFileSync(path.join(SPRITE_DIR, name + ".json"), "utf8")); } catch { man = null; }
  spriteManifests[name] = man;
  return man;
}
async function spriteCell(manifestName, key) {
  if (!key) return null;
  const cacheKey = manifestName + ":" + key;
  if (spriteCellCache.has(cacheKey)) return spriteCellCache.get(cacheKey);
  const p = (async () => {
    try {
      const man = loadSpriteManifest(manifestName);
      const cell = man && man.icons && man.icons[key];
      if (!cell) return null;
      const file = path.join(SPRITE_DIR, man.sheets[cell.s]);
      if (!fs.existsSync(file)) return null;
      const { createCanvas, loadImage } = require("@napi-rs/canvas");
      const sheet = await loadImage(file);
      const cv = createCanvas(man.cell, man.cell);
      const g = cv.getContext("2d");
      g.drawImage(sheet, cell.x * man.cell, cell.y * man.cell, man.cell, man.cell, 0, 0, man.cell, man.cell);
      return cv.toBuffer("image/png");
    } catch { return null; }
  })();
  spriteCellCache.set(cacheKey, p);
  return p;
}
async function spriteLookupNatro(name, kind) {
  const clean = String(name || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  if (!clean) return null;
  const keys = [clean, "pbm" + clean];
  if (kind === "nectar") {
    const b = clean.replace(/nectar$/, "");
    keys.push("pbm" + b, b);
  }
  if (kind === "planter") {
    const b = clean.replace(/planter$/, "");
    keys.push("pbm" + b + "planter", "pbm" + clean.replace(/^the/, ""));
  }
  if (kind === "buff") {
    const b = clean.replace(/buff$/, "");
    const alias = BUFF_ALIAS[b];
    if (alias) keys.push("pbm" + alias, alias);
  }
  for (const k of keys) {
    const buf = await spriteCell("natro", k);
    if (buf) return buf;
  }
  return null;
}

function resolveLocalAssetFallback(name) {
  const clean = String(name || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const subdirs = ["planters", "nectars", "fields"];
  for (const sub of subdirs) {
    const dir = path.join(__dirname, "assets", sub);
    if (!fs.existsSync(dir)) continue;
    for (const file of fs.readdirSync(dir)) {
      if (!file.toLowerCase().endsWith(".png")) continue;
      const base = file.slice(0, -4).toLowerCase().replace(/[^a-z0-9]/g, "");
      if (base === clean) return path.join(dir, file);
    }
  }
  return null;
}

const FIELD_SLUGS = ["sunflower", "dandelion", "mushroom", "blueflower", "clover", "spider", "strawberry", "bamboo", "pineapple", "stump", "cactus", "pumpkin", "pinetree", "rose", "mountaintop", "pepper", "coconut"];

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
const BUFF_ALIAS = {
  polarpower: "bear", bearmorph: "bear", blueboost: "boost", redboost: "boost", whiteboost: "boost",
  mondobubbles: "mondo", guidingstar: "guiding", popstar: "popstar", tidblessing: "tideblessing",
  babylove: "babylove", balloonaura: "balloonaura", bombcombo: "bombcombo", reindeerfetch: "reindeerfetch",
  honeymark: "honeymark", pollenmark: "pollenmark", festivemark: "festivemark",
};
function natroLookup(name, kind) {
  const now = Date.now();
  if (!natroIndex || now - natroIndexAt > 30000) {
    natroIndex = new Map();
    try {
      for (const f of fs.readdirSync(NATRO_DIR)) {
        if (!f.endsWith(".png")) continue;
        const base = f.slice(0, -4);
        const low = base.toLowerCase();
        if (low.startsWith("pbm")) {
          const sz = pngSize(path.join(NATRO_DIR, f));
          if (sz && (Math.min(sz.w, sz.h) < 44 || Math.max(sz.w, sz.h) / Math.max(1, Math.min(sz.w, sz.h)) > 1.35)) continue;
        }
        const compact = low.replace(/[^a-z0-9]/g, "");
        natroIndex.set(compact, base);
        if (compact.startsWith("pbm") && !natroIndex.has(compact.slice(3))) natroIndex.set(compact.slice(3), base);
      }
    } catch {}
    natroIndexAt = now;
  }
  const low = String(name).toLowerCase().replace(/[^a-z0-9]/g, "");
  if (!low) return null;
  const get = (...keys) => {
    for (const k of keys) {
      if (!k) continue;
      const hit = natroIndex.get(k) || natroIndex.get("pbm" + k);
      if (hit) return hit;
    }
    return null;
  };
  if (kind === "item") {
    const base = low.replace(/(token|icon)$/, "");
    return get(base + "b", "mm" + base + "1", "mm" + base + "2");
  }
  if (kind === "planter") {
    const base = low.replace(/planter$/, "");
    const plain = low.replace(/^the/, "");
    return get("pbm" + base + "planter", base + "planter", "pbm" + base, base, "pbm" + plain, plain);
  }
  if (kind === "nectar" || kind === "buff") {
    const base = low.replace(/nectar$/, "").replace(/buff$/, "");
    if (kind === "buff") {
      const alias = BUFF_ALIAS[base];
      if (alias) return get("pbm" + alias, alias);
    }
    return get("pbm" + base, base + "vial", "pbm" + base + "vial", base);
  }
  if (kind === "field" || kind === "bee" || FIELD_SLUGS.includes(low)) return null;
  const found = natroIndex.get(low) || natroIndex.get("pbm" + low);
  if (found) return found;
  for (const suffix of ["nectar", "planter", "field", "patch", "forest", "bee"]) {
    if (low.endsWith(suffix) && low.length > suffix.length) {
      const trimmed = low.slice(0, -suffix.length);
      const hit = natroIndex.get(trimmed) || natroIndex.get("pbm" + trimmed);
      if (hit) return hit;
    }
  }
  return null;
}

function sendJson(res, code, data) {
  res.writeHead(code, {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type, x-api-key",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  });
  res.end(JSON.stringify(data));
}

function readBody(req) {
  return new Promise((resolve) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
      if (body.length > 5e6) req.destroy();
    });
    req.on("end", () => {
      try { resolve(JSON.parse(body || "{}")); }
      catch { resolve({}); }
    });
  });
}

function newKey() {
  return "n1ro_" + crypto.randomBytes(3).toString("hex");
}

function isValidKeyFormat(k) {
  return typeof k === "string" && /^n1ro_[a-f0-9]{6}$/i.test(k.trim());
}

function getKeyFromReq(req, fullUrl, body) {
  return String(
    req.headers["x-api-key"] ||
    (fullUrl && fullUrl.searchParams.get("key")) ||
    (body && body.key) ||
    ""
  ).trim().toLowerCase();
}

function fetchJson(targetUrl) {
  return new Promise((resolve, reject) => {
    const req = https.get(targetUrl, { headers: { "User-Agent": "NIRO-X-Dashboard/1.0" } }, (resp) => {
      let data = "";
      resp.on("data", (c) => { data += c; });
      resp.on("end", () => {
        try { resolve(JSON.parse(data)); }
        catch (e) { reject(e); }
      });
    });
    req.on("error", reject);
    req.setTimeout(7000, () => req.destroy(new Error("timeout")));
  });
}

async function resolveRobloxThumb(assetId, type = "asset") {
  const cacheKey = `${type}:${assetId}`;
  if (thumbCache.has(cacheKey)) return thumbCache.get(cacheKey);
  const apiUrl = type === "avatar"
    ? `https://thumbnails.roblox.com/v1/users/avatar-headshot?userIds=${encodeURIComponent(assetId)}&size=150x150&format=Png&isCircular=true`
    : `https://thumbnails.roblox.com/v1/assets?assetIds=${encodeURIComponent(assetId)}&returnPolicy=PlaceHolder&size=150x150&format=Png&isCircular=false`;
  const payload = await fetchJson(apiUrl);
  const entry = payload && payload.data && payload.data[0];
  const imgUrl = entry && entry.imageUrl ? entry.imageUrl : null;
  if (imgUrl) thumbCache.set(cacheKey, imgUrl);
  return imgUrl;
}

// ---- Bee face decals ----
const beeFaceCache = new Map();
const beeFacePending = new Map();
function fetchRaw(targetUrl, maxBytes = 400000, hops = 0) {
  return new Promise((resolve, reject) => {
    if (hops > 4) return reject(new Error("too many redirects"));
    const req = https.get(targetUrl, { headers: { "User-Agent": "Mozilla/5.0 (NIRO-X)" } }, (resp) => {
      if (resp.statusCode >= 300 && resp.statusCode < 400 && resp.headers.location) {
        resp.resume();
        return fetchRaw(new URL(resp.headers.location, targetUrl).toString(), maxBytes, hops + 1).then(resolve, reject);
      }
      if (resp.statusCode !== 200) { resp.resume(); return reject(new Error("status " + resp.statusCode)); }
      const chunks = [];
      let size = 0;
      resp.on("data", (c) => {
        size += c.length;
        if (size > maxBytes) { req.destroy(new Error("too large")); return; }
        chunks.push(c);
      });
      resp.on("end", () => resolve({ buf: Buffer.concat(chunks), type: String(resp.headers["content-type"] || "image/png").split(";")[0] }));
    });
    req.on("error", reject);
    req.setTimeout(9000, () => req.destroy(new Error("timeout")));
  });
}
function pickBeeFace(html) {
  const items = String(html || "").split("wikia-gallery-item").slice(1);
  let best = null;
  for (const it of items) {
    const cap = ((it.match(/class="lightbox-caption"[^>]*>([\s\S]*?)<\//) || [])[1] || "").replace(/<[^>]+>/g, "").trim();
    const img = (it.match(/src="(https:\/\/static\.wikia\.nocookie\.net\/[^"]+)"/) || [])[1] || "";
    if (!img || !/face/i.test(cap)) continue;
    if (/old|unused|beta|concept|jelly|egg|token|sticker|decal|icon/i.test(cap)) continue;
    const score = /bee'?s face/i.test(cap) ? 3 : /gifted/i.test(cap) ? 1 : 2;
    if (!best || score > best.score) best = { img: img.replace(/&amp;/g, "&"), score };
  }
  return best ? best.img : null;
}
async function resolveBeeFace(rawName) {
  const name = String(rawName || "").trim();
  if (!/^[A-Za-z0-9 .'-]{2,40}$/.test(name)) return null;
  const lname = name.toLowerCase();
  // Always serve the updated high-res Tabby Bee SVG (bypassing old hivefaces / sprite sheet face)
  if (lname.replace(/[^a-z]/g, "").replace(/bee$/, "") === "tabby") {
    beeFaceCache.set(lname, { buf: TABBY_FACE_BUF, type: "image/svg+xml", exp: Date.now() + 30 * 24 * 3600 * 1000 });
    return TABBY_FACE_BUF;
  }
  const now = Date.now();
  const hit = beeFaceCache.get(lname);
  if (hit && hit.exp > now) return hit.buf || null;
  if (beeFacePending.has(lname)) return beeFacePending.get(lname);
  const p = (async () => {
    try {
      const fullName = /bee$/i.test(name) ? name : name + " Bee";
      const slug = fullName.toLowerCase().replace(/[^a-z0-9]+/g, "-");
      const localFile = path.join(HIVE_FACE_DIR, slug + ".png");
      if (fs.existsSync(localFile)) {
        const buf = fs.readFileSync(localFile);
        beeFaceCache.set(lname, { buf, type: "image/png", exp: now + 30 * 24 * 3600 * 1000 });
        return buf;
      }
      const spr = await spriteCell("hive", slug.replace(/-/g, ""));
      if (spr) {
        beeFaceCache.set(lname, { buf: spr, type: "image/png", exp: now + 30 * 24 * 3600 * 1000 });
        return spr;
      }
      const title = /bee$/i.test(name) ? name : name + " Bee";
      const page = title.replace(/\s+/g, "_");
      const apiUrl = `https://bee-swarm-simulator.fandom.com/api.php?action=parse&page=${encodeURIComponent(page)}&prop=text&format=json&origin=*&redirects=1`;
      const json = await fetchJson(apiUrl);
      const html = json && json.parse && json.parse.text && json.parse.text["*"];
      const imgUrl = html ? pickBeeFace(html) : null;
      if (!imgUrl) { beeFaceCache.set(lname, { buf: null, exp: now + 10 * 60 * 1000 }); return null; }
      const img = await fetchRaw(imgUrl, 500000);
      beeFaceCache.set(lname, { buf: img.buf, type: img.type, exp: now + 7 * 24 * 3600 * 1000 });
      return img.buf;
    } catch {
      beeFaceCache.set(lname, { buf: null, exp: now + 5 * 60 * 1000 });
      return null;
    } finally { beeFacePending.delete(lname); }
  })();
  beeFacePending.set(lname, p);
  return p;
}

// ---- Live push (SSE) ----
const streamClients = new Map();

function notifyStream(key, state) {
  const set = streamClients.get(key);
  if (!set || !set.size) return;
  const payload = JSON.stringify({ ...state, online: true, keyBound: true });
  const msg = `event: state\ndata: ${payload}\n\n`;
  for (const client of set) client.write(msg);
}

function openStream(req, res, key) {
  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache, no-transform",
    "Connection": "keep-alive",
    "X-Accel-Buffering": "no",
    "Access-Control-Allow-Origin": "*",
  });
  if (req.socket && req.socket.setNoDelay) req.socket.setNoDelay(true);
  res.write("retry: 1000\n\n");
  if (!streamClients.has(key)) streamClients.set(key, new Set());
  streamClients.get(key).add(res);
  const st0 = userStates[key];
  if (st0) {
    const stale = !st0.updatedAt || (Date.now() - st0.updatedAt > ONLINE_WINDOW_MS);
    res.write(`event: state\ndata: ${JSON.stringify({ ...st0, online: !stale, keyBound: true })}\n\n`);
  }
  const ping = setInterval(() => res.write(": ping\n\n"), 15000);
  req.on("close", () => {
    clearInterval(ping);
    const set = streamClients.get(key);
    if (set) {
      set.delete(res);
      if (!set.size) streamClients.delete(key);
    }
  });
}

const remotes = new Map();
const remoteFails = new Map();
const REMOTE_ONLINE_MS = 25000;
const COMMAND_TTL_MS = 35000;

function remoteFor(key) {
  if (!remotes.has(key)) remotes.set(key, { controls: null, rev: 0, lastPoll: 0, queue: [], results: [] });
  return remotes.get(key);
}

function postDiscordFile(hookUrl, content, png) {
  return new Promise((resolve, reject) => {
    const u = new URL(hookUrl);
    const boundary = "----NIROX" + crypto.randomBytes(8).toString("hex");
    const meta = JSON.stringify({ username: "NIRO-X", content, avatar_url: "https://niro-x.onrender.com/NIRO-X_Logo.png" });
    const head = Buffer.from(
      "--" + boundary + "\r\nContent-Disposition: form-data; name=\"payload_json\"\r\nContent-Type: application/json\r\n\r\n" + meta +
      "\r\n--" + boundary + "\r\nContent-Disposition: form-data; name=\"files[0]\"; filename=\"niro-x-graphs.png\"\r\nContent-Type: image/png\r\n\r\n"
    );
    const tail = Buffer.from("\r\n--" + boundary + "--\r\n");
    const body = Buffer.concat([head, png, tail]);
    const req = https.request({
      hostname: u.hostname, path: u.pathname + u.search, method: "POST",
      headers: { "Content-Type": "multipart/form-data; boundary=" + boundary, "Content-Length": body.length },
    }, (resp) => { resp.resume(); resolve(resp.statusCode); });
    req.on("error", reject);
    req.setTimeout(15000, () => req.destroy(new Error("Discord timeout")));
    req.end(body);
  });
}

function keyAllowed(key) {
  return !!key && (!!userStates[key] || isValidKeyFormat(key));
}

function clientIp(req) {
  const list = String(req.headers["x-forwarded-for"] || "").split(",");
  return list[list.length - 1].trim() || (req.socket && req.socket.remoteAddress) || "?";
}

function remoteBlocked(req) {
  const f = remoteFails.get(clientIp(req));
  return !!f && Date.now() - f.since < 60000 && f.count >= 40;
}

function remoteFail(req) {
  const ip = clientIp(req);
  let f = remoteFails.get(ip);
  if (!f || Date.now() - f.since >= 60000) f = { since: Date.now(), count: 0 };
  f.count += 1;
  if (remoteFails.size > 5000) remoteFails.clear();
  remoteFails.set(ip, f);
}

function liveQueue(remote) {
  const now = Date.now();
  const keep = [];
  for (const c of remote.queue) {
    if (now - c.at < COMMAND_TTL_MS) keep.push(c);
    else remote.results.push({ id: c.id, ok: false, error: "script did not pick it up" });
  }
  remote.queue = keep;
  remote.results = remote.results.slice(-40);
  return keep;
}

const server = http.createServer(async (req, res) => {
  if (req.socket && req.socket.setNoDelay) req.socket.setNoDelay(true);
  if (req.method === "OPTIONS") return sendJson(res, 200, { ok: true });

  const fullUrl = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
  const pathname = fullUrl.pathname.length > 1 ? fullUrl.pathname.replace(/\/+$/, "") : fullUrl.pathname;

  if (["/", "/index.html", "/NIRO-X-dashboard.html", "/dashboard", "/home"].includes(pathname)) {
    if (!fs.existsSync(DASHBOARD_FILE)) return sendJson(res, 404, { error: "Dashboard HTML not found" });
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache" });
    return fs.createReadStream(DASHBOARD_FILE).pipe(res);
  }

  if ((pathname === "/logo.svg" || pathname === "/favicon.ico" || pathname === "/favicon.svg") && req.method === "GET") {
    res.writeHead(200, { "Content-Type": "image/svg+xml", "Cache-Control": "public, max-age=86400" });
    return res.end(LOGO_SVG);
  }

  if (["/NIRO-X_Logo.png", "/NIRO-X_Logo.png"].includes(pathname) && req.method === "GET") {
    const candidates = [path.join(__dirname, "NIRO-X_Logo.png"), path.join(__dirname, "NIRO-X_Logo.png")];
    const found = candidates.find((f) => fs.existsSync(f));
    if (!found) {
      res.writeHead(200, { "Content-Type": "image/svg+xml", "Cache-Control": "public, max-age=3600" });
      return res.end(LOGO_SVG);
    }
    res.writeHead(200, { "Content-Type": "image/png", "Cache-Control": "public, max-age=3600" });
    return fs.createReadStream(found).pipe(res);
  }

  if (pathname === "/NIRO-X_Favicon.png" && req.method === "GET") {
    const favFile = path.join(__dirname, "NIRO-X_Favicon.png");
    if (!fs.existsSync(favFile)) return sendJson(res, 404, { error: "Favicon not found" });
    res.writeHead(200, { "Content-Type": "image/png", "Cache-Control": "public, max-age=86400" });
    return fs.createReadStream(favFile).pipe(res);
  }

  if (pathname === "/NIRO-X_Logo.webp" && req.method === "GET") {
    if (!fs.existsSync(LOGO_FILE)) {
      res.writeHead(200, { "Content-Type": "image/svg+xml", "Cache-Control": "public, max-age=86400" });
      return res.end(LOGO_SVG);
    }
    res.writeHead(200, { "Content-Type": "image/webp", "Cache-Control": "public, max-age=86400" });
    return fs.createReadStream(LOGO_FILE).pipe(res);
  }

  if (pathname === "/NIRO-X-graphs.png" && req.method === "GET") {
    const graphFile = path.join(__dirname, "NIRO-X-graphs.png");
    if (fs.existsSync(graphFile)) {
      res.writeHead(200, { "Content-Type": "image/png", "Cache-Control": "public, max-age=86400", "Access-Control-Allow-Origin": "*" });
      return fs.createReadStream(graphFile).pipe(res);
    }
  }
  if ((pathname.startsWith("/assets/planters/") || pathname.startsWith("/assets/nectars/") || pathname.startsWith("/assets/fields/") || pathname.startsWith("/assets/sprites/") || pathname.startsWith("/assets/hivefaces/")) && req.method === "GET") {
    let decodedPath = pathname;
    try { decodedPath = decodeURIComponent(pathname); } catch {}
    const rel = decodedPath.replace(/^\/+/, "");
    const safeBase = path.join(__dirname, "assets");
    const target = path.resolve(__dirname, rel);
    if (target.startsWith(safeBase + path.sep) && fs.existsSync(target) && fs.statSync(target).isFile()) {
      const ext = path.extname(target).toLowerCase();
      const mime = ext === ".png" ? "image/png" : ext === ".webp" ? "image/webp" : ext === ".svg" ? "image/svg+xml" : "application/octet-stream";
      res.writeHead(200, { "Content-Type": mime, "Cache-Control": "public, max-age=86400", "Access-Control-Allow-Origin": "*" });
      return fs.createReadStream(target).pipe(res);
    }
    return sendJson(res, 404, { error: "Asset not found" });
  }
  if (pathname.startsWith("/assets/natro/") && req.method === "GET") {
    let rawName = pathname.slice("/assets/natro/".length).replace(/\.png$/i, "");
    try { rawName = decodeURIComponent(rawName); } catch {}
    const name = rawName;
    if (!/^[A-Za-z0-9_ -]+$/.test(name)) return sendJson(res, 400, { error: "Bad asset name" });
    const kind = (fullUrl.searchParams.get("kind") || "").toLowerCase();
    const real = natroLookup(name, kind);
    let file = real ? path.join(NATRO_DIR, real + ".png") : null;
    if (!file || !fs.existsSync(file)) file = resolveLocalAssetFallback(name);
    if (!file || !fs.existsSync(file)) {
      // Items must come from real icon PNGs only. The sprite-sheet crop fallback picks the wrong
      // cells (coloured backgrounds), so it is skipped for item icons.
      const cellBuf = (kind === "item" || kind === "amulet") ? null : await spriteLookupNatro(name, kind);
      if (cellBuf) {
        res.writeHead(200, { "Content-Type": "image/png", "Cache-Control": "public, max-age=86400", "Access-Control-Allow-Origin": "*" });
        return res.end(cellBuf);
      }
    }
    if (!file || !fs.existsSync(file)) return sendJson(res, 404, { error: "Asset not found" });
    res.writeHead(200, { "Content-Type": "image/png", "Cache-Control": "public, max-age=86400", "Access-Control-Allow-Origin": "*" });
    return fs.createReadStream(file).pipe(res);
  }

  if ((pathname === "/api/graph.png" || pathname === "/api/report.png") && req.method === "GET") {
    const key = getKeyFromReq(req, fullUrl);
    const state = key ? userStates[key] : null;
    let png = null;
    if (!state) {
      try { png = report && report.blank ? await report.blank("Waiting for the first sync from your NIRO-X script") : null; } catch { png = null; }
      if (!png) { try { png = statCard.render(blankState()); } catch { png = null; } }
      if (!png) return sendJson(res, 404, { error: "Unknown key" });
    } else {
      const tzParam = fullUrl.searchParams.get("tz");
      if (tzParam !== null && Math.abs(Number(tzParam)) <= 840) state.tzOffset = Number(tzParam);
      await waitForNatro(25000);
      if (report && report.graphs) {
        try { png = await report.graphs(state); } catch (e) { console.log("report render failed: " + (e && e.message)); png = null; }
      }
      if (!png) png = statCard.render(state);
    }
    res.writeHead(200, { "Content-Type": "image/png", "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*" });
    return res.end(png);
  }

  if (pathname === "/api/natro-assets" && req.method === "GET") {
    let names = [];
    try { names = fs.readdirSync(NATRO_DIR).filter((f) => f.endsWith(".png")).map((f) => f.slice(0, -4)).sort(); } catch {}
    return sendJson(res, 200, { status: natroState.status, error: natroState.error, count: names.length, names });
  }

  if (pathname === "/api/natro-assets/sync" && req.method === "POST") {
    syncNatroAssets();
    return sendJson(res, 202, { status: "loading" });
  }

  if (pathname === "/health" && req.method === "GET") {
    return sendJson(res, 200, { ok: true, dashboardUrl: DASHBOARD_URL, dashboardPath: DASHBOARD_FILE, dashboardFound: fs.existsSync(DASHBOARD_FILE), natroIcons: countNatroIcons(), renderer: report && report.graphs ? "report" : "statcard" });
  }

  if (pathname === "/api/bee-face" && req.method === "GET") {
    const rawName = fullUrl.searchParams.get("name") || "";
    const buf = await resolveBeeFace(rawName);
    if (!buf) return sendJson(res, 404, { error: "No face found" });
    const entry = beeFaceCache.get(rawName.trim().toLowerCase());
    res.writeHead(200, {
      "Content-Type": (entry && entry.type) || "image/png",
      "Cache-Control": "public, max-age=86400",
      "Access-Control-Allow-Origin": "*",
    });
    return res.end(buf);
  }

  if (pathname === "/api/rblx-thumb" && req.method === "GET") {
    const id = (fullUrl.searchParams.get("id") || "").replace(/[^0-9]/g, "");
    const type = fullUrl.searchParams.get("type") === "avatar" ? "avatar" : "asset";
    if (!id) return sendJson(res, 400, { error: "Missing numeric id" });
    try {
      const imgUrl = await resolveRobloxThumb(id, type);
      if (!imgUrl) return sendJson(res, 404, { error: "Thumbnail not found" });
      res.writeHead(302, { Location: imgUrl, "Access-Control-Allow-Origin": "*", "Cache-Control": "public, max-age=86400" });
      return res.end();
    } catch {
      return sendJson(res, 502, { error: "Failed to fetch Roblox thumbnail" });
    }
  }

  if ((pathname === "/api/key/generate" || pathname === "/api/key") && req.method === "POST") {
    const key = newKey();
    userStates[key] = blankState();
    scheduleSave();
    return sendJson(res, 200, { apiKey: key });
  }

  if (pathname === "/api/auth/bind" && req.method === "POST") {
    const payload = await readBody(req);
    const discordId = String(payload.discordId || "").trim();
    if (!discordId) return sendJson(res, 400, { error: "Missing discordId" });
    userStates.__authBindings = userStates.__authBindings || {};
    let key = userStates.__authBindings[discordId] || (isValidKeyFormat(payload.key) ? payload.key.trim().toLowerCase() : newKey());
    if (!userStates[key]) userStates[key] = blankState();
    userStates[key].discordId = discordId;
    if (payload.username) userStates[key].discordUsername = String(payload.username).trim();
    userStates.__authBindings[discordId] = key;
    scheduleSave();
    return sendJson(res, 200, { ok: true, apiKey: key, discordId });
  }

  if (pathname === "/api/stream" && req.method === "GET") {
    const key = getKeyFromReq(req, fullUrl);
    if (!key || !userStates[key]) return sendJson(res, 404, { error: "Unknown key" });
    return openStream(req, res, key);
  }

  if (pathname === "/api/state" && req.method === "GET") {
    const key = getKeyFromReq(req, fullUrl);
    if (!key || !userStates[key]) return sendJson(res, 200, { ...blankState(), online: false, keyBound: false });
    const st = userStates[key];
    if (!retained(st)) return sendJson(res, 200, { ...blankState(), online: false, keyBound: true, expired: true });
    const stale = !st.updatedAt || (Date.now() - st.updatedAt > ONLINE_WINDOW_MS);
    const { webhookUrl: _hidden, ...publicState } = st;
    return sendJson(res, 200, { ...publicState, online: !stale, keyBound: true });
  }

  if (pathname.startsWith("/api/remote")) {
    if (remoteBlocked(req)) return sendJson(res, 429, { error: "Too many bad keys, wait a minute" });

    if (pathname === "/api/remote/poll" && req.method === "POST") {
      const data = await readBody(req);
      const key = getKeyFromReq(req, fullUrl, data);
      if (!keyAllowed(key)) { remoteFail(req); return sendJson(res, 401, { error: "Invalid dashboard key" }); }
      const remote = remoteFor(key);
      remote.lastPoll = Date.now();
      if (!userStates[key]) userStates[key] = blankState();
      userStates[key].lastScriptContact = Date.now();
      if (data.profile && typeof data.profile === "object" && !Array.isArray(data.profile)) {
        userStates[key].scriptProfile = { rev: Date.now(), data: data.profile };
      }
      if (Array.isArray(data.controls)) { remote.controls = data.controls.slice(0, 1500); remote.rev += 1; }
      for (const ack of Array.isArray(data.acks) ? data.acks : []) {
        remote.queue = remote.queue.filter((c) => c.id !== ack.id);
        remote.results.push({ id: String(ack.id), ok: ack.ok === true, error: ack.error ? String(ack.error).slice(0, 120) : "" });
      }
      const commands = liveQueue(remote).map(({ at, ...c }) => c);
      const stored = userStates[key] && userStates[key].remoteConfig;
      const configRev = stored ? stored.rev : 0;
      const payload = { commands, wantControls: !remote.controls, configRev };
      if (stored && Number(data.configRev) !== configRev) { payload.config = stored.data; payload.configName = stored.name || ""; }
      return sendJson(res, 200, payload);
    }

    const body = req.method === "POST" ? await readBody(req) : null;
    const key = getKeyFromReq(req, fullUrl, body);
    if (!keyAllowed(key)) { remoteFail(req); return sendJson(res, 401, { error: "Invalid dashboard key" }); }
    if (pathname === "/api/remote/config" && req.method === "POST") {
      const cfgBody = body && body.config;
      if (!cfgBody || typeof cfgBody !== "object" || Array.isArray(cfgBody)) return sendJson(res, 400, { error: "Config must be an object" });
      if (JSON.stringify(cfgBody).length > 200000) return sendJson(res, 413, { error: "Config too large" });
      if (!userStates[key]) userStates[key] = blankState();
      const rev = Date.now();
      const cfgName = typeof body.name === "string" ? body.name.trim().slice(0, 50) : "";
      userStates[key].remoteConfig = { rev, data: cfgBody, name: cfgName };
      return sendJson(res, 200, { ok: true, configRev: rev });
    }

    if (pathname === "/api/remote/config" && req.method === "GET") {
      const st0 = userStates[key] || {};
      const ok = retained(st0);
      const seen = st0.scriptProfile || null;
      return sendJson(res, 200, { retained: ok, expiresAt: ok ? Math.max(st0.lastScriptContact || 0, st0.updatedAt || 0) + RETAIN_MS : 0, rev: seen ? seen.rev : 0, snapshot: ok && seen ? seen.data : null });
    }

    const remote = remotes.get(key);
    const st = userStates[key];
    const syncOnline = !!(st && st.updatedAt && (Date.now() - st.updatedAt <= ONLINE_WINDOW_MS));
    if (!remote) {
      if (req.method === "GET") return sendJson(res, 200, { online: false, syncOnline, rev: 0, controls: null, results: [], pending: [] });
      return sendJson(res, 409, { error: syncOnline ? "Script is synced, waiting for remote poll" : "Script is not connected" });
    }
    const online = Date.now() - remote.lastPoll < REMOTE_ONLINE_MS;

    if (pathname === "/api/remote" && req.method === "GET") {
      const pending = liveQueue(remote).map((c) => c.id);
      const since = Number(fullUrl.searchParams.get("rev") || -1);
      const stored = st && st.remoteConfig;
      return sendJson(res, 200, { online, syncOnline, rev: remote.rev, controls: since === remote.rev ? undefined : remote.controls, results: remote.results, pending, configRev: stored ? stored.rev : 0 });
    }

    if (pathname === "/api/remote/command" && req.method === "POST") {
      if (!online) return sendJson(res, 409, { error: syncOnline ? "Script is synced, waiting for remote poll" : "Script is not connected" });
      const target = typeof body.target === "string" ? body.target.slice(0, 300) : "";
      const control = target && (remote.controls || []).find((c) => c.id === target);
      if (!control) return sendJson(res, 400, { error: "Unknown control" });
      if (JSON.stringify(body.value === undefined ? null : body.value).length > 4000) return sendJson(res, 413, { error: "Value too large" });
      if (liveQueue(remote).length >= 100) return sendJson(res, 429, { error: "Too many queued changes" });
      const cmd = { id: crypto.randomBytes(8).toString("hex"), target, value: body.value, at: Date.now() };
      if (control.path) cmd.path = control.path;
      remote.queue.push(cmd);
      return sendJson(res, 200, { ok: true, id: cmd.id });
    }
    if (pathname === "/api/remote/craft" && req.method === "POST") {
      if (!online) return sendJson(res, 409, { error: syncOnline ? "Script is synced, waiting for remote poll" : "Script is not connected" });
      const recipe = typeof body.recipe === "string" ? body.recipe.trim().slice(0, 80) : "";
      if (!recipe) return sendJson(res, 400, { error: "Recipe required" });
      const count = Math.min(500, Math.max(1, Math.floor(Number(body.count) || 1)));
      if (liveQueue(remote).length >= 100) return sendJson(res, 429, { error: "Too many queued changes" });
      const cmd = { id: crypto.randomBytes(8).toString("hex"), type: "craft", recipe, count, doQuests: body.doQuests === true, at: Date.now() };
      remote.queue.push(cmd);
      return sendJson(res, 200, { ok: true, id: cmd.id });
    }
    return sendJson(res, 404, { error: "Not found" });
  }

  if (pathname === "/api/webhook/graph" && req.method === "POST") {
    const key = getKeyFromReq(req, fullUrl);
    if (!keyAllowed(key) || !userStates[key]) return sendJson(res, 401, { error: "Invalid dashboard key" });
    const hook = userStates[key].webhookUrl;
    if (!hook) return sendJson(res, 400, { error: "No webhook saved yet. Turn the webhook on in the script and let it sync." });
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 8e6) return sendJson(res, 413, { error: "Graph image too large" });
      chunks.push(chunk);
    }
    const png = Buffer.concat(chunks);
    if (png.length < 8 || !png.subarray(0, 8).equals(PNG_SIG)) return sendJson(res, 400, { error: "Graph must be a PNG" });
    try {
      const status = await postDiscordFile(hook, "NIRO-X graphs · " + new Date().toLocaleString("en-US", { timeZone: "UTC" }) + " UTC", png);
      return sendJson(res, status < 300 ? 200 : 502, { ok: status < 300, status });
    } catch (e) {
      return sendJson(res, 502, { error: String(e.message || e) });
    }
  }

  const extraRoutes = { "/accounts": "account", "/logs/batch_new": "logs", "/inventory": "inventory", "/hive-state": "hive", "/macro-stats": "macro", "/sticker-index": "stickers", "/graph": "graph" };
  if (extraRoutes[pathname] && req.method === "POST") {
    const data = await readBody(req);
    const key = getKeyFromReq(req, fullUrl, data);
    if (!keyAllowed(key)) return sendJson(res, 401, { error: "Invalid dashboard key" });
    if (!userStates[key]) userStates[key] = blankState();
    const field = extraRoutes[pathname];
    if (field === "logs") {
      const incoming = Array.isArray(data) ? data : Array.isArray(data.logs) ? data.logs : [];
      userStates[key].logs = [...(userStates[key].logs || []), ...incoming].slice(-200);
    } else {
      userStates[key][field] = data[field] !== undefined ? data[field] : data;
    }
    userStates[key].updatedAt = Date.now();
    return sendJson(res, 200, { ok: true });
  }
  if ((pathname === "/api/sync" || pathname === "/sync") && req.method === "POST") {
    const data = await readBody(req);
    const key = getKeyFromReq(req, fullUrl, data);
    if (!keyAllowed(key)) return sendJson(res, 401, { error: "Invalid dashboard key" });
    if (!userStates[key]) userStates[key] = blankState();
    const prev = userStates[key];
    const mergedHistory = {
      honeyPerSec: Array.isArray(data.history?.honeyPerSec) ? data.history.honeyPerSec.slice(-720) : prev.history.honeyPerSec,
      backpack: Array.isArray(data.history?.backpack) ? data.history.backpack.slice(-720) : prev.history.backpack,
    };
    if (data.history && data.history.buffs && typeof data.history.buffs === "object") {
      mergedHistory.buffs = {};
      for (const [name, arr] of Object.entries(data.history.buffs)) {
        if (Array.isArray(arr) && arr.length) mergedHistory.buffs[name] = arr.map(Number).slice(-720);
      }
    } else if (prev.history && prev.history.buffs) {
      mergedHistory.buffs = prev.history.buffs;
    }
    if (typeof data.honeyPerSec === "number" && !Array.isArray(data.history?.honeyPerSec)) {
      mergedHistory.honeyPerSec = [...mergedHistory.honeyPerSec, data.honeyPerSec].slice(-720);
    }
    if (typeof data.pollen === "number" && typeof data.capacity === "number" && data.capacity > 0 && !Array.isArray(data.history?.backpack)) {
      const pct = Math.min(100, Math.round((data.pollen / data.capacity) * 100));
      mergedHistory.backpack = [...mergedHistory.backpack, pct].slice(-720);
    }
    if (typeof data.webhookUrl === "string" && /^https:\/\/(canary\.|ptb\.)?discord(app)?\.com\/api\/webhooks\//.test(data.webhookUrl)) prev.webhookUrl = data.webhookUrl;
    const cleanData = { ...data };
    delete cleanData.webhookUrl;
    delete cleanData.key;
    if (Array.isArray(cleanData.sessionItems)) {
      cleanData.sessionItems = cleanData.sessionItems
        .filter((it) => it && typeof it.name === "string" && Number(it.count) > 0)
        .map((it) => ({ name: String(it.name).slice(0, 80), count: Math.floor(Number(it.count)) }))
        .slice(0, 200);
    }
    if (Array.isArray(cleanData.samples)) {
      cleanData.samples = cleanData.samples
        .filter((p) => p && Number.isFinite(Number(p.t)) && Number.isFinite(Number(p.honey)))
        .map((p) => ({ t: Number(p.t), honey: Number(p.honey), bp: Math.max(0, Math.min(100, Number(p.bp) || 0)), s: String(p.s || "other") }))
        .slice(-720);
    }
    if (Array.isArray(cleanData.longSamples)) {
      cleanData.longSamples = cleanData.longSamples
        .filter((p) => p && Number.isFinite(Number(p.t)) && Number.isFinite(Number(p.honey)))
        .map((p) => ({ t: Number(p.t), honey: Number(p.honey), bp: Math.max(0, Math.min(100, Number(p.bp) || 0)), s: String(p.s || "other") }))
        .slice(-1440);
    }
    if (Array.isArray(cleanData.hive)) {
      const seenHiveSlots = new Set();
      cleanData.hive = cleanData.hive.filter((bee, index) => {
        if (!bee || typeof bee !== "object") return false;
        const name = String(bee.bee || bee.name || bee.beeType || "").trim();
        if (!name || name.toLowerCase() === "empty") return false;
        const hasCoords = Number.isFinite(Number(bee.x)) && Number.isFinite(Number(bee.y));
        const slotKey = hasCoords ? `${Number(bee.x)}:${Number(bee.y)}` : `entry:${index}`;
        if (seenHiveSlots.has(slotKey)) return false;
        seenHiveSlots.add(slotKey);
        bee.level = Math.max(1, Math.min(24, Math.floor(Number(bee.level) || 1)));
        bee.gifted = bee.gifted === true || String(bee.gifted).toLowerCase() === "true";
        return true;
      });
    }
    userStates[key] = {
      ...prev,
      ...cleanData,
      blender: cleanData.blender !== undefined ? cleanData.blender : null,
      history: mergedHistory,
      bondBuffs: data.bondBuffs ? { ...prev.bondBuffs, ...data.bondBuffs } : prev.bondBuffs,
      inventory: data.inventory ? { ...prev.inventory, ...data.inventory } : prev.inventory,
      online: true,
      updatedAt: Date.now(),
    };
    notifyStream(key, userStates[key]);
    scheduleSave();
    res.writeHead(200, { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*", "Connection": "keep-alive" });
    return res.end('{"ok":true,"updatedAt":' + userStates[key].updatedAt + "}");
  }

  return sendJson(res, 404, { error: "Not found" });
});

server.keepAliveTimeout = 65000;
server.headersTimeout = 70000;
server.listen(PORT, () => {
  console.log(`NIRO-X Dashboard running on http://localhost:${PORT}`);
  ensureNatroAssets();
});