// 계산된 CSS 색(getComputedStyle 결과)에서 밝기를 읽어 페이지가 어두운지 판단한다.
// 어두운 페이지에서는 형광펜을 곱하기(multiply) 대신 반투명으로 칠해야 보인다.

export interface Shade {
  /** 상대 휘도 Y (0 검정 ~ 1 흰색) */
  luminance: number;
  alpha: number;
}

const lin = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const relLum = (r: number, g: number, b: number) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);

/** `1`, `50%`, 없음 → 0~1 */
function alphaOf(s: string | undefined): number {
  if (s === undefined || s === '') return 1;
  return s.endsWith('%') ? parseFloat(s) / 100 : parseFloat(s);
}

/**
 * Chrome 의 계산된 색 형식만 다룬다: `rgb()`/`rgba()`, `color(srgb …)`,
 * `oklch()`/`oklab()`, `lab()`/`lch()` (계산값에서 앞의 둘은 그대로 남는다). 모르면 null.
 */
export function parseCssColor(input: string): Shade | null {
  const s = input.trim().toLowerCase();
  if (s === 'transparent') return { luminance: 0, alpha: 0 };
  const m = /^([a-z]+)\((.*)\)$/.exec(s);
  if (!m) return null;
  const [, fn, body] = m;
  const [main, slash] = body.split('/');
  const parts = main.split(/[\s,]+/).filter(Boolean);
  if (fn === 'rgb' || fn === 'rgba') {
    const [r, g, b, a] = parts;
    const ch = (v: string) => (v.endsWith('%') ? parseFloat(v) / 100 : parseFloat(v) / 255);
    return { luminance: relLum(ch(r), ch(g), ch(b)), alpha: alphaOf(slash?.trim() ?? a) };
  }
  if (fn === 'color' && parts[0] === 'srgb') {
    const [, r, g, b] = parts.map(Number);
    return { luminance: relLum(r, g, b), alpha: alphaOf(slash?.trim()) };
  }
  if (fn === 'oklch' || fn === 'oklab') {
    // OKLab L 은 휘도의 세제곱근에 가깝다 (무채색에서 정확)
    const l = parts[0].endsWith('%') ? parseFloat(parts[0]) / 100 : parseFloat(parts[0]);
    return { luminance: l ** 3, alpha: alphaOf(slash?.trim()) };
  }
  if (fn === 'lab' || fn === 'lch') {
    const l = parseFloat(parts[0]); // CIE L* 0~100
    const f = (l + 16) / 116;
    return { luminance: l > 8 ? f ** 3 : l / 903.3, alpha: alphaOf(slash?.trim()) };
  }
  return null;
}

/** 이 휘도보다 어두우면 어두운 배경 (#777 ≈ 0.18) */
export const DARK_LUMINANCE = 0.18;

export const isDarkShade = (c: Shade) => c.luminance < DARK_LUMINANCE;
