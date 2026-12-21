// Generates the illustrative hero image for the built-in demo site (deterministic, no deps).
import { writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const W = 1400, H = 875;
const raw = Buffer.alloc((W * 3 + 1) * H);
let seed = 1337;
const rand = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
for (let y = 0; y < H; y++) {
  const row = y * (W * 3 + 1);
  raw[row] = 0;
  for (let x = 0; x < W; x++) {
    const u = x / W, v = y / H;
    // Soft aurora gradient + abstract glass cards
    let r = 238 - 30 * u + 14 * Math.sin(v * 3.1 + u * 2.2);
    let g = 240 - 18 * v + 10 * Math.sin(u * 4.4 - v * 1.7);
    let b = 255 - 20 * u;
    const dist1 = Math.hypot((u - 0.22) / 0.34, (v - 0.26) / 0.42);
    if (dist1 < 1) { const k = Math.pow(1 - dist1, 1.5); r += 12 * k; g -= 26 * k; b -= 8 * k; }
    const dist2 = Math.hypot((u - 0.78) / 0.30, (v - 0.30) / 0.38);
    if (dist2 < 1) { const k = Math.pow(1 - dist2, 1.6); r -= 22 * k; g -= 6 * k; b += 14 * k; }
    const dist3 = Math.hypot((u - 0.58) / 0.36, (v - 0.82) / 0.36);
    if (dist3 < 1) { const k = Math.pow(1 - dist3, 1.8); r -= 18 * k; g -= 12 * k; b -= 6 * k; }
    // Big translucent glass panel (the "workspace")
    const px = u * 1.0, py = v * 1.0;
    const cardX = 0.46, cardY = 0.18, cardW = 0.42, cardH = 0.62;
    let inCard = px > cardX && px < cardX + cardW && py > cardY && py < cardY + cardH;
    if (inCard) { r = r * 0.35 + 255 * 0.65; g = g * 0.35 + 255 * 0.65; b = b * 0.35 + 255 * 0.65; }
    const headerH = 0.085;
    if (inCard && py < cardY + headerH) { r -= 16; g -= 22; b -= 10; }
    // sidebar
    if (inCard && px < cardX + 0.09) { r -= 10; g -= 14; b -= 4; }
    // avatar circle + rows in card
    const av = Math.hypot((px - (cardX + 0.13)) / 0.019, (py - (cardY + 0.16)) / 0.028);
    if (av < 1) { r = 98; g = 84; b = 245; }
    for (let row = 0; row < 5; row++) {
      const ry = cardY + 0.23 + row * 0.07;
      if (px > cardX + 0.12 && px < cardX + 0.12 + (0.20 - row * 0.022) && Math.abs(py - ry) < 0.008) { r -= 28; g -= 24; b -= 16; }
    }
    // floating stat pill left
    const pill = Math.hypot((u - 0.22) / 0.17, (v - 0.68) / 0.085);
    if (pill < 1) { r = r * 0.25 + 255 * 0.75; g = g * 0.25 + 255 * 0.75; b = b * 0.25 + 255 * 0.75; }
    const pill2 = Math.hypot((u - 0.24) / 0.115, (v - 0.79) / 0.06);
    if (pill2 < 1) { r = r * 0.4 + 14 * 0.6; g = g * 0.4 + 21 * 0.6; b = b * 0.4 + 38 * 0.6; }
    // tiny grain to look photographic and make the PNG realistically heavy
    const n = (rand() - 0.5) * 1.5;
    raw[row + 1 + x * 3] = Math.max(0, Math.min(255, Math.round(r + n)));
    raw[row + 2 + x * 3] = Math.max(0, Math.min(255, Math.round(g + n)));
    raw[row + 3 + x * 3] = Math.max(0, Math.min(255, Math.round(b + n)));
  }
}
const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crcTable[n] = c >>> 0; }
function crc32(buf) { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}
const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(H, 4); ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
const idat = zlib.deflateSync(raw, { level: 9 });
const png = Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]), chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))]);
const outPath = resolve(dirname(fileURLToPath(import.meta.url)), '../public/demo/hero.png');
writeFileSync(outPath, png);
console.log('hero.png', (png.length / 1024).toFixed(0) + ' KB');
