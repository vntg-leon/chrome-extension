// 색 공간 변환. 내부 표현은 sRGB 0~1 실수(감마 적용) + 알파 0~1.
// OKLab/OKLCH: Björn Ottosson 의 정의. CIE Lab/LCH 와 display-p3 는 CSS Color 4 행렬을 따른다.

export interface RGBA {
  r: number;
  g: number;
  b: number;
  a: number;
}

export interface OKLCH {
  l: number; // 0~1
  c: number; // 0~약 0.4
  h: number; // 도, 0~360. 무채색이면 의미 없음
}

const toLinear = (c: number) => {
  const s = Math.sign(c);
  const a = Math.abs(c);
  return a <= 0.04045 ? c / 12.92 : s * ((a + 0.055) / 1.055) ** 2.4;
};
const fromLinear = (c: number) => {
  const s = Math.sign(c);
  const a = Math.abs(c);
  return a <= 0.0031308 ? c * 12.92 : s * (1.055 * a ** (1 / 2.4) - 0.055);
};

type Vec3 = [number, number, number];
type Mat3 = [Vec3, Vec3, Vec3];
const mul = (m: Mat3, [x, y, z]: Vec3): Vec3 => [
  m[0][0] * x + m[0][1] * y + m[0][2] * z,
  m[1][0] * x + m[1][1] * y + m[1][2] * z,
  m[2][0] * x + m[2][1] * y + m[2][2] * z,
];

export function linearSrgbToOklab([r, g, b]: Vec3): Vec3 {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

export function oklabToLinearSrgb([L, a, b]: Vec3): Vec3 {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}

export function rgbToOklch({ r, g, b }: RGBA): OKLCH {
  const [L, a, bb] = linearSrgbToOklab([toLinear(r), toLinear(g), toLinear(b)]);
  const c = Math.hypot(a, bb);
  let h = (Math.atan2(bb, a) * 180) / Math.PI;
  if (h < 0) h += 360;
  return { l: L, c, h };
}

const EPS = 1e-4;
const inGamut = ([r, g, b]: Vec3) =>
  r >= -EPS && r <= 1 + EPS && g >= -EPS && g <= 1 + EPS && b >= -EPS && b <= 1 + EPS;
const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);

const oklchToGammaSrgb = (l: number, c: number, h: number): Vec3 => {
  const rad = (h * Math.PI) / 180;
  const lin = oklabToLinearSrgb([l, c * Math.cos(rad), c * Math.sin(rad)]);
  return [fromLinear(lin[0]), fromLinear(lin[1]), fromLinear(lin[2])];
};

/** OKLCH → sRGB. sRGB 밖이면 명도·색상은 두고 채도만 줄여 안으로 넣는다. */
export function oklchToRgb({ l, c, h }: OKLCH, alpha = 1): RGBA {
  l = clamp01(l);
  let rgb = oklchToGammaSrgb(l, c, h);
  if (!inGamut(rgb)) {
    let lo = 0;
    let hi = c;
    for (let i = 0; i < 14; i++) {
      const mid = (lo + hi) / 2;
      if (inGamut(oklchToGammaSrgb(l, mid, h))) lo = mid;
      else hi = mid;
    }
    rgb = oklchToGammaSrgb(l, lo, h);
  }
  return { r: clamp01(rgb[0]), g: clamp01(rgb[1]), b: clamp01(rgb[2]), a: alpha };
}

const D50_TO_D65: Mat3 = [
  [0.955473421488075, -0.02309845494876471, 0.06325924320057072],
  [-0.0283697093338637, 1.0099953980813041, 0.021041441191917323],
  [0.012314014864481998, -0.020507649298898964, 1.330365926242124],
];
const XYZ65_TO_LSRGB: Mat3 = [
  [3.2409699419045226, -1.537383177570094, -0.4986107602930034],
  [-0.9692436362808796, 1.8759675015077202, 0.04155505740717559],
  [0.05563007969699366, -0.20397695888897652, 1.0569715142428786],
];
const LP3_TO_XYZ65: Mat3 = [
  [0.4865709486482162, 0.26566769316909306, 0.1982172852343625],
  [0.2289745640697488, 0.6917385218365064, 0.079286914093745],
  [0, 0.04511338185890264, 1.043944368900976],
];

const linearToRgba = (lin: Vec3, alpha: number): RGBA => {
  // 밖으로 나간 색은 OKLCH 로 옮겨 채도를 줄인다 (단순 클램프보다 색상이 덜 틀어진다)
  if (inGamut(lin.map(fromLinear) as Vec3)) {
    return { r: clamp01(fromLinear(lin[0])), g: clamp01(fromLinear(lin[1])), b: clamp01(fromLinear(lin[2])), a: alpha };
  }
  const [L, a, b] = linearSrgbToOklab(lin);
  let h = (Math.atan2(b, a) * 180) / Math.PI;
  if (h < 0) h += 360;
  return oklchToRgb({ l: L, c: Math.hypot(a, b), h }, alpha);
};

export function oklabToRgb(L: number, a: number, b: number, alpha = 1): RGBA {
  return linearToRgba(oklabToLinearSrgb([L, a, b]), alpha);
}

/** CIE Lab (D50) → sRGB */
export function labToRgb(L: number, a: number, b: number, alpha = 1): RGBA {
  const k = 24389 / 27;
  const e = 216 / 24389;
  const fy = (L + 16) / 116;
  const fx = fy + a / 500;
  const fz = fy - b / 200;
  const x = fx ** 3 > e ? fx ** 3 : (116 * fx - 16) / k;
  const y = L > k * e ? fy ** 3 : L / k;
  const z = fz ** 3 > e ? fz ** 3 : (116 * fz - 16) / k;
  const xyz50: Vec3 = [x * 0.96422, y, z * 0.82521];
  return linearToRgba(mul(XYZ65_TO_LSRGB, mul(D50_TO_D65, xyz50)), alpha);
}

export function displayP3ToRgb(r: number, g: number, b: number, alpha = 1): RGBA {
  const xyz = mul(LP3_TO_XYZ65, [toLinear(r), toLinear(g), toLinear(b)]);
  return linearToRgba(mul(XYZ65_TO_LSRGB, xyz), alpha);
}

export function hslToRgb(h: number, s: number, l: number, alpha = 1): RGBA {
  h = ((h % 360) + 360) % 360;
  const f = (n: number) => {
    const k = (n + h / 30) % 12;
    return l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  };
  return { r: f(0), g: f(8), b: f(4), a: alpha };
}

export function rgbToHsl({ r, g, b }: RGBA): [h: number, s: number, l: number] {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  if (d === 0) return [0, 0, l];
  const s = d / (1 - Math.abs(2 * l - 1));
  let h: number;
  if (max === r) h = ((g - b) / d) % 6;
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  h *= 60;
  if (h < 0) h += 360;
  return [h, s, l];
}

export function hwbToRgb(h: number, w: number, bl: number, alpha = 1): RGBA {
  if (w + bl >= 1) {
    const g = w / (w + bl);
    return { r: g, g, b: g, a: alpha };
  }
  const base = hslToRgb(h, 1, 0.5);
  const k = 1 - w - bl;
  return { r: base.r * k + w, g: base.g * k + w, b: base.b * k + w, a: alpha };
}

/** WCAG 상대 휘도 (0~1) */
export function relativeLuminance({ r, g, b }: RGBA): number {
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}
