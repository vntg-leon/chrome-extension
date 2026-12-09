// 확장 아이콘(PNG)을 외부 의존성 없이 그린다: 둥근 사각형 위 초승달.
// 사용: npm run icons  → public/icons/icon[-off]-{16,32,48,128}.png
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
function draw(size, palette) {
  const buf = Buffer.alloc(size * size * 4);
  const S = 4;
  const radius = 0.22; // 둥근 모서리
  const inRoundRect = (x, y) => {
    const dx = Math.max(radius - x, 0, x - (1 - radius));
    const dy = Math.max(radius - y, 0, y - (1 - radius));
    return dx * dx + dy * dy <= radius * radius;
  };
  const inMoon = (x, y) => {
    const a = (x - 0.5) ** 2 + (y - 0.5) ** 2 <= 0.3 ** 2;
    const b = (x - 0.64) ** 2 + (y - 0.38) ** 2 <= 0.25 ** 2;
    return a && !b;
  };
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = 0; sy < S; sy++) {
        for (let sx = 0; sx < S; sx++) {
          const x = (px + (sx + 0.5) / S) / size;
          const y = (py + (sy + 0.5) / S) / size;
          if (!inRoundRect(x, y)) continue;
          const c = inMoon(x, y) ? palette.moon : palette.bg;
          r += c[0]; g += c[1]; b += c[2]; a += 255;
        }
      }
      const n = S * S;
      const i = (py * size + px) * 4;
      const cover = a / 255;
      buf[i] = cover ? Math.round(r / cover) : 0;
      buf[i + 1] = cover ? Math.round(g / cover) : 0;
      buf[i + 2] = cover ? Math.round(b / cover) : 0;
      buf[i + 3] = Math.round(a / n);
    }
  }
  return buf;
}

const palettes = {
  icon: { bg: [32, 35, 52], moon: [245, 200, 106] },
  'icon-off': { bg: [96, 98, 104], moon: [196, 198, 204] },
};
for (const [name, palette] of Object.entries(palettes)) {
  for (const size of [16, 32, 48, 128]) {
    writeFileSync(resolve(outDir, `${name}-${size}.png`), png(size, draw(size, palette)));
  }
}
console.log('icons written to public/icons');
