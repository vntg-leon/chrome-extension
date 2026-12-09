// 확장 아이콘(PNG)을 외부 의존성 없이 그린다: 둥근 사각형 위 형광펜 띠와 펜 밑줄.
// 사용: npm run icons  → public/icons/icon-{16,32,48,128}.png
import { writeFileSync, mkdirSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { resolve } from 'node:path';

const outDir = resolve(import.meta.dirname, '../public/icons');
mkdirSync(outDir, { recursive: true });

const CRC = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const chunk = (type, data) => {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
};
const png = (size, rgba) => {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const raw = Buffer.alloc(size * (size * 4 + 1));
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0; // filter: none
    rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
};

// 단위 정사각형(0~1) 좌표에서 픽셀 색을 정한다. 4x4 슈퍼샘플링으로 가장자리를 부드럽게.
const BG = [35, 38, 52];
const MARK = [255, 225, 77]; // 형광펜 노랑
const PEN = [255, 107, 112]; // 펜 빨강
const inRoundRect = (x, y, r = 0.22) => {
  const dx = Math.max(r - x, 0, x - (1 - r));
  const dy = Math.max(r - y, 0, y - (1 - r));
  return dx * dx + dy * dy <= r * r;
};
/** 양 끝이 둥근 가로 막대 (캡슐) */
const inCapsule = (x, y, x0, x1, cy, half) => {
  const cx = Math.min(Math.max(x, x0), x1);
  return (x - cx) ** 2 + (y - cy) ** 2 <= half * half;
};
function colorAt(x, y) {
  if (!inRoundRect(x, y)) return null;
  if (inCapsule(x, y, 0.27, 0.73, 0.66, 0.045)) return PEN;
  if (inCapsule(x, y, 0.3, 0.7, 0.42, 0.13)) return MARK;
  return BG;
}
function draw(size) {
  const buf = Buffer.alloc(size * size * 4);
  const S = 4;
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let r = 0, g = 0, b = 0, n = 0;
      for (let sy = 0; sy < S; sy++) {
        for (let sx = 0; sx < S; sx++) {
          const c = colorAt((px + (sx + 0.5) / S) / size, (py + (sy + 0.5) / S) / size);
          if (!c) continue;
          r += c[0]; g += c[1]; b += c[2]; n++;
        }
      }
      const i = (py * size + px) * 4;
      buf[i] = n ? Math.round(r / n) : 0;
      buf[i + 1] = n ? Math.round(g / n) : 0;
      buf[i + 2] = n ? Math.round(b / n) : 0;
      buf[i + 3] = Math.round((n / (S * S)) * 255);
    }
  }
  return buf;
}

for (const size of [16, 32, 48, 128]) writeFileSync(resolve(outDir, `icon-${size}.png`), png(size, draw(size)));
console.log('icons written to public/icons');
