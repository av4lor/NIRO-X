"use strict";
const zlib = require("zlib");

let crcTable = null;
function crc32(buf) {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

function encodeRGBA(width, height, pixels) {
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    pixels.copy(raw, y * (stride + 1) + 1, y * stride, y * stride + stride);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("IDAT", zlib.deflateSync(raw, { level: 6 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

class Canvas {
  constructor(width, height) {
    this.w = width;
    this.h = height;
    this.px = Buffer.alloc(width * height * 4);
  }
  blend(x, y, r, g, b, a) {
    x |= 0;
    y |= 0;
    if (x < 0 || y < 0 || x >= this.w || y >= this.h || a <= 0) return;
    const i = (y * this.w + x) * 4;
    const ia = 1 - a;
    this.px[i] = r * a + this.px[i] * ia;
    this.px[i + 1] = g * a + this.px[i + 1] * ia;
    this.px[i + 2] = b * a + this.px[i + 2] * ia;
    this.px[i + 3] = Math.min(255, 255 * a + this.px[i + 3] * ia);
  }
  fillRect(x, y, w, h, [r, g, b], a = 1) {
    const x0 = Math.max(0, Math.floor(x)), y0 = Math.max(0, Math.floor(y));
    const x1 = Math.min(this.w, Math.ceil(x + w)), y1 = Math.min(this.h, Math.ceil(y + h));
    for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) this.blend(xx, yy, r, g, b, a);
  }
  fillRoundRect(x, y, w, h, rad, color, a = 1) {
    const r = Math.min(rad, w / 2, h / 2);
    for (let yy = Math.floor(y); yy < Math.ceil(y + h); yy++) {
      for (let xx = Math.floor(x); xx < Math.ceil(x + w); xx++) {
        const cx = Math.min(Math.max(xx + 0.5, x + r), x + w - r);
        const cy = Math.min(Math.max(yy + 0.5, y + r), y + h - r);
        const d = Math.hypot(xx + 0.5 - cx, yy + 0.5 - cy);
        if (d <= r) {
          const cov = Math.max(0, Math.min(1, r - d + 0.5));
          this.blend(xx, yy, color[0], color[1], color[2], a * cov);
        }
      }
    }
  }
  line(x0, y0, x1, y1, thick, [r, g, b], a = 1) {
    const dx = x1 - x0, dy = y1 - y0;
    const steps = Math.max(1, Math.ceil(Math.max(Math.abs(dx), Math.abs(dy))));
    const half = thick / 2;
    for (let s = 0; s <= steps; s++) {
      const px = x0 + (dx * s) / steps, py = y0 + (dy * s) / steps;
      for (let oy = -Math.ceil(half); oy <= Math.ceil(half); oy++) {
        for (let ox = -Math.ceil(half); ox <= Math.ceil(half); ox++) {
          if (Math.hypot(ox, oy) <= half + 0.3) this.blend(px + ox, py + oy, r, g, b, a);
        }
      }
    }
  }
  polygon(points, color, a = 1) {
    let minY = Infinity, maxY = -Infinity;
    for (const [, y] of points) { minY = Math.min(minY, y); maxY = Math.max(maxY, y); }
    for (let y = Math.floor(minY); y <= Math.ceil(maxY); y++) {
      const yc = y + 0.5, xs = [];
      for (let i = 0; i < points.length; i++) {
        const [x1, y1] = points[i], [x2, y2] = points[(i + 1) % points.length];
        if ((y1 <= yc && y2 > yc) || (y2 <= yc && y1 > yc)) xs.push(x1 + ((yc - y1) / (y2 - y1)) * (x2 - x1));
      }
      xs.sort((p, q) => p - q);
      for (let k = 0; k + 1 < xs.length; k += 2) {
        for (let x = Math.round(xs[k]); x < Math.round(xs[k + 1]); x++) this.blend(x, y, color[0], color[1], color[2], a);
      }
    }
  }
  circle(cx, cy, r, color, a = 1) {
    for (let y = Math.floor(cy - r); y <= Math.ceil(cy + r); y++) {
      for (let x = Math.floor(cx - r); x <= Math.ceil(cx + r); x++) {
        const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
        if (d <= r) this.blend(x, y, color[0], color[1], color[2], a * Math.max(0, Math.min(1, r - d + 0.5)));
      }
    }
  }
  toPNG() {
    return encodeRGBA(this.w, this.h, this.px);
  }
}

module.exports = { Canvas, encodeRGBA, crc32 };
