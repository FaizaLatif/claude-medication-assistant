// Draws the app icon (a pill on the accent blue) and saves it as PNG files in
// web/public/, for the home screen on Android and iPhone.
//   npm run icons
//
// No image library: it works out the colour of every pixel, then packs them
// into the PNG format with Node's built-in zlib.

import { writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";

const OUT_DIR = fileURLToPath(new URL("../web/public/", import.meta.url));

type RGB = [number, number, number];
const BACKGROUND: RGB = [0x1f, 0x4f, 0xd1]; // --accent in web/src/styles.css
const PILL_LIGHT: RGB = [0xff, 0xff, 0xff];
const PILL_TINT: RGB = [0xb8, 0xcc, 0xff];

// The pill is a "capsule": every point within RADIUS of the line from A to B.
// Coordinates go from 0 to 1. The pill stays inside the middle 80% of the
// square, so Android can crop the icon to a circle without cutting it off.
const A = { x: 0.32, y: 0.68 };
const B = { x: 0.68, y: 0.32 };
const RADIUS = 0.15;

function mix(a: RGB, b: RGB, t: number): RGB {
  return [0, 1, 2].map((i) => Math.round(a[i]! + (b[i]! - a[i]!) * t)) as RGB;
}

function pixel(x: number, y: number, px: number): RGB {
  // How far along A->B is this point (0 = at A, 1 = at B), and how far from the line?
  const dx = B.x - A.x;
  const dy = B.y - A.y;
  const t = ((x - A.x) * dx + (y - A.y) * dy) / (dx * dx + dy * dy);
  const along = Math.min(1, Math.max(0, t));
  const dist = Math.hypot(x - (A.x + along * dx), y - (A.y + along * dy));

  // Soft edges (one pixel wide) so the outline isn't jagged.
  const inside = Math.min(1, Math.max(0, (RADIUS - dist) / px + 0.5));
  const half = t < 0.5 ? PILL_LIGHT : PILL_TINT;
  return mix(BACKGROUND, half, inside);
}

// --- PNG packing ---------------------------------------------------------
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(data: Buffer): number {
  let c = 0xffffffff;
  for (const byte of data) c = CRC_TABLE[(c ^ byte) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const typeAndData = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(typeAndData));
  return Buffer.concat([length, typeAndData, crc]);
}

function png(size: number): Buffer {
  const px = 1 / size;
  const rows: Buffer[] = [];
  for (let row = 0; row < size; row++) {
    const line = Buffer.alloc(1 + size * 3); // first byte 0 = no filter
    for (let col = 0; col < size; col++) {
      const [r, g, b] = pixel((col + 0.5) * px, (row + 0.5) * px, px);
      line.set([r, g, b], 1 + col * 3);
    }
    rows.push(line);
  }

  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0); // width
  header.writeUInt32BE(size, 4); // height
  header[8] = 8; // 8 bits per colour
  header[9] = 2; // RGB, no transparency (iPhone fills transparency with black)

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), // PNG signature
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(Buffer.concat(rows))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const FILES: Record<string, number> = {
  "apple-touch-icon.png": 180, // iPhone home screen
  "icon-192.png": 192, // Android home screen + browser tab
  "icon-512.png": 512, // Android splash screen
};

for (const [name, size] of Object.entries(FILES)) {
  await writeFile(OUT_DIR + name, png(size));
  console.log(`web/public/${name} (${size}x${size})`);
}
