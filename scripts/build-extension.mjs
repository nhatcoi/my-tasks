import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const ROOT = process.cwd();
const DIST_WEB = path.join(ROOT, 'dist');
const EXT_SRC = path.join(ROOT, 'extension');
const OUT_DIR = path.join(ROOT, 'dist-extension');

// Pure-Node PNG encoder for crisp anti-aliased brand icons (exact 16, 48, 128 px)
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const tag = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([tag, data])), 0);
  return Buffer.concat([len, tag, data, crcBuf]);
}

function generateIconPng(size) {
  const raw = Buffer.alloc(size * (1 + size * 4));
  const rCorner = size * 0.24;

  for (let y = 0; y < size; y++) {
    const rowOffset = y * (1 + size * 4);
    raw[rowOffset] = 0; // filter: None

    for (let x = 0; x < size; x++) {
      const px = rowOffset + 1 + x * 4;
      const nx = (x + 0.5) / size;
      const ny = (y + 0.5) / size;

      // Rounded-square SDF for clean modern Chrome/Edge icon shape
      const dx = Math.max(Math.abs(x + 0.5 - size / 2) - (size / 2 - rCorner), 0);
      const dy = Math.max(Math.abs(y + 0.5 - size / 2) - (size / 2 - rCorner), 0);
      const dist = Math.hypot(dx, dy) - rCorner;

      if (dist > 0.75) {
        raw[px] = 0;
        raw[px + 1] = 0;
        raw[px + 2] = 0;
        raw[px + 3] = 0;
        continue;
      }

      const alphaEdge = dist > -0.75 ? Math.max(0, Math.min(1, 0.5 - dist / 1.5)) : 1;

      // Paseo deep emerald-teal to twilight slate gradient
      let r = Math.round(22 + nx * 16 + (1 - ny) * 14);
      let g = Math.round(78 + (1 - ny) * 44 + nx * 24);
      let b = Math.round(62 + nx * 58 + (1 - ny) * 28);

      // Crisp white checkmark glyph inside
      // Segment 1: (0.28, 0.52) -> (0.44, 0.68)
      // Segment 2: (0.44, 0.68) -> (0.74, 0.34)
      const segDist = (ax, ay, bx, by) => {
        const vx = bx - ax;
        const vy = by - ay;
        const t = Math.max(0, Math.min(1, ((nx - ax) * vx + (ny - ay) * vy) / (vx * vx + vy * vy)));
        return Math.hypot(nx - (ax + t * vx), ny - (ay + t * vy));
      };
      const dCheck = Math.min(segDist(0.28, 0.53, 0.44, 0.69), segDist(0.44, 0.69, 0.74, 0.35));
      const stroke = 0.075;
      if (dCheck < stroke) {
        const blend = Math.max(0, Math.min(1, (stroke - dCheck) / 0.025));
        r = Math.round(r * (1 - blend) + 250 * blend);
        g = Math.round(g * (1 - blend) + 252 * blend);
        b = Math.round(b * (1 - blend) + 250 * blend);
      }

      raw[px] = r;
      raw[px + 1] = g;
      raw[px + 2] = b;
      raw[px + 3] = Math.round(255 * alphaEdge);
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const idat = zlib.deflateSync(raw, { level: 9 });
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', idat), pngChunk('IEND', Buffer.alloc(0))]);
}

function copyDirRecursive(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isDirectory()) copyDirRecursive(s, d);
    else fs.copyFileSync(s, d);
  }
}

if (!fs.existsSync(DIST_WEB)) {
  console.error('Missing dist/ web build. Run `vite build` first.');
  process.exit(1);
}

fs.rmSync(OUT_DIR, { recursive: true, force: true });
copyDirRecursive(DIST_WEB, OUT_DIR);
fs.copyFileSync(path.join(EXT_SRC, 'manifest.json'), path.join(OUT_DIR, 'manifest.json'));
fs.copyFileSync(path.join(EXT_SRC, 'service-worker.js'), path.join(OUT_DIR, 'service-worker.js'));

const iconsDir = path.join(OUT_DIR, 'icons');
fs.mkdirSync(iconsDir, { recursive: true });
for (const size of [16, 48, 128]) {
  fs.writeFileSync(path.join(iconsDir, `icon-${size}.png`), generateIconPng(size));
}

console.log(`[build-extension] Built Chrome/Edge MV3 extension cleanly at: ${OUT_DIR}`);
