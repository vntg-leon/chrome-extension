import { NAMED_COLORS } from './named';
import { displayP3ToRgb, hslToRgb, hwbToRgb, labToRgb, oklabToRgb, oklchToRgb, type RGBA } from './spaces';

export type { RGBA } from './spaces';

const COLOR_FUNCTIONS = new Set(['rgb', 'rgba', 'hsl', 'hsla', 'hwb', 'lab', 'lch', 'oklab', 'oklch', 'color']);

export const isColorFunctionName = (name: string) => COLOR_FUNCTIONS.has(name.toLowerCase());
export const isNamedColor = (name: string) => {
  const n = name.toLowerCase();
  return n === 'transparent' || NAMED_COLORS.has(n);
};

const NUM = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)(%|deg|rad|grad|turn)?$/i;

interface Token {
  value: number;
  unit: string; // '' | '%' | 'deg' ...
  none: boolean;
}

function tok(raw: string): Token | null {
  if (raw.toLowerCase() === 'none') return { value: 0, unit: '', none: true };
  const m = NUM.exec(raw);
  if (!m) return null;
  return { value: parseFloat(m[1]), unit: (m[2] ?? '').toLowerCase(), none: false };
}

/** 숫자 또는 퍼센트. 퍼센트는 pct100 이 100% 에 해당하는 값이 되도록 환산 */
function num(t: Token, pct100: number): number | null {
  if (t.unit === '') return t.value;
  if (t.unit === '%') return (t.value / 100) * pct100;
  return null;
}

function hue(t: Token): number | null {
  switch (t.unit) {
    case '':
    case 'deg':
      return t.value;
    case 'rad':
      return (t.value * 180) / Math.PI;
    case 'grad':
      return t.value * 0.9;
    case 'turn':
      return t.value * 360;
    default:
      return null;
  }
}

function alpha(t: Token | undefined): number | null {
  if (!t) return 1;
  const a = num(t, 1);
  return a === null ? null : Math.max(0, Math.min(1, a));
}

/** 함수 인자 → [c1, c2, c3, alpha?]. 쉼표 문법과 공백·슬래시 문법 모두 */
function splitArgs(inner: string): Token[] | null {
  let parts: string[];
  if (inner.includes(',')) {
    parts = inner.split(',').map((s) => s.trim());
  } else {
    const [main, a] = inner.split('/');
    parts = main.trim().split(/\s+/);
    if (a !== undefined) parts.push(a.trim());
  }
  if (parts.length < 3 || parts.length > 4) return null;
  const toks = parts.map(tok);
  return toks.every((t) => t !== null) ? (toks as Token[]) : null;
}

function parseHex(hex: string): RGBA | null {
  if (!/^[0-9a-f]+$/i.test(hex)) return null;
  const n = hex.length;
  if (n === 3 || n === 4) {
    const c = [...hex].map((ch) => parseInt(ch + ch, 16) / 255);
    return { r: c[0], g: c[1], b: c[2], a: n === 4 ? c[3] : 1 };
  }
  if (n === 6 || n === 8) {
    const c = [0, 2, 4, 6].slice(0, n / 2).map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
    return { r: c[0], g: c[1], b: c[2], a: n === 8 ? c[3] : 1 };
  }
  return null;
}

function parseFunction(name: string, inner: string): RGBA | null {
  if (name === 'color') {
    const m = /^\s*([a-z0-9-]+)\s+(.*)$/i.exec(inner);
    if (!m) return null;
    const args = splitArgs(m[2]);
    if (!args) return null;
    const [c1, c2, c3] = args.slice(0, 3).map((t) => num(t, 1));
    const a = alpha(args[3]);
    if (c1 === null || c2 === null || c3 === null || a === null) return null;
    const space = m[1].toLowerCase();
    if (space === 'srgb') return { r: c1, g: c2, b: c3, a };
    if (space === 'display-p3') return displayP3ToRgb(c1, c2, c3, a);
    return null;
  }

  const args = splitArgs(inner);
  if (!args) return null;
  const a = alpha(args[3]);
  if (a === null) return null;
  const [t1, t2, t3] = args;

  switch (name) {
    case 'rgb':
    case 'rgba': {
      const c = [t1, t2, t3].map((t) => num(t, 255));
      if (c.some((x) => x === null)) return null;
      const [r, g, b] = c as number[];
      return { r: r / 255, g: g / 255, b: b / 255, a };
    }
    case 'hsl':
    case 'hsla':
    case 'hwb': {
      const h = hue(t1);
      const x = num(t2, 100);
      const y = num(t3, 100);
      if (h === null || x === null || y === null) return null;
      return name === 'hwb' ? hwbToRgb(h, x / 100, y / 100, a) : hslToRgb(h, x / 100, y / 100, a);
    }
    case 'lab':
    case 'oklab': {
      const ok = name === 'oklab';
      const L = num(t1, ok ? 1 : 100);
      const A = num(t2, ok ? 0.4 : 125);
      const B = num(t3, ok ? 0.4 : 125);
      if (L === null || A === null || B === null) return null;
      return ok ? oklabToRgb(L, A, B, a) : labToRgb(L, A, B, a);
    }
    case 'lch':
    case 'oklch': {
      const ok = name === 'oklch';
      const L = num(t1, ok ? 1 : 100);
      const C = num(t2, ok ? 0.4 : 150);
      const H = hue(t3);
      if (L === null || C === null || H === null) return null;
      if (ok) return oklchToRgb({ l: L, c: Math.max(0, C), h: H }, a);
      const rad = (H * Math.PI) / 180;
      return labToRgb(L, C * Math.cos(rad), C * Math.sin(rad), a);
    }
  }
  return null;
}

/**
 * CSS 색 하나를 파싱한다. 해석할 수 없는 값(var(), calc(), currentcolor, 시스템 색,
 * 상대 색 문법 등)은 null.
 */
export function parseColor(input: string): RGBA | null {
  const s = input.trim().toLowerCase();
  if (!s) return null;
  if (s === 'transparent') return { r: 0, g: 0, b: 0, a: 0 };
  if (s[0] === '#') return parseHex(s.slice(1));
  const named = NAMED_COLORS.get(s);
  if (named !== undefined) {
    return { r: ((named >> 16) & 255) / 255, g: ((named >> 8) & 255) / 255, b: (named & 255) / 255, a: 1 };
  }
  const m = /^([a-z]+)\((.*)\)$/s.exec(s);
  if (!m || !COLOR_FUNCTIONS.has(m[1])) return null;
  if (/[a-z-]+\(|\bfrom\b/.test(m[2])) return null; // var()/calc()/상대 색
  return parseFunction(m[1], m[2]);
}

const round = (x: number, digits = 0) => {
  const f = 10 ** digits;
  return Math.round(x * f) / f;
};

/** RGBA → `rgb(r, g, b)` 또는 `rgba(r, g, b, a)` */
export function formatColor({ r, g, b, a }: RGBA): string {
  const R = round(r * 255);
  const G = round(g * 255);
  const B = round(b * 255);
  return a >= 1 ? `rgb(${R}, ${G}, ${B})` : `rgba(${R}, ${G}, ${B}, ${round(a, 3)})`;
}
