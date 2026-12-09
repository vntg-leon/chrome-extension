import { formatColor, parseColor, type RGBA } from './parse';
import { oklchToRgb, rgbToOklch, type OKLCH } from './spaces';

/**
 * 색의 역할. 같은 흰색이라도 배경이면 어둡게, 글자면 밝게 바꿔야 하므로
 * CSS 속성마다 역할을 정해 변환한다. 그림자는 배경과 같은 규칙을 쓴다.
 */
export type Role = 'bg' | 'fg' | 'bd';

export interface ColorTheme {
  /** 다크 배경 기준색 (흰 배경이 이 색이 된다) */
  background: string;
  /** 글자 기준색 (검은 글자가 이 색이 된다) */
  text: string;
  /** 100 = 그대로. 50~150 */
  brightness: number;
  /** 100 = 그대로. 50~150 */
  contrast: number;
  /** 0~100 */
  sepia: number;
  /** 0~100 */
  grayscale: number;
}

export const DEFAULT_COLOR_THEME: ColorTheme = {
  background: '#1a1b1e',
  text: '#e3e2de',
  brightness: 100,
  contrast: 100,
  sepia: 0,
  grayscale: 0,
};

export interface ColorTransformer {
  /** 색 하나를 역할에 맞게 변환 (알파 유지) */
  color(c: RGBA, role: Role): RGBA;
  /** CSS 색 문자열 하나를 변환. 해석할 수 없으면 null. 결과는 캐시된다 */
  css(value: string, role: Role): string | null;
  /** 밝기·대비·세피아·흑백만 적용 */
  adjust(c: RGBA): RGBA;
  /** 기준 배경·글자색 (조정 적용 후) */
  readonly background: string;
  readonly text: string;
}

/** 이보다 채도(OKLCH C)가 낮으면 무채색으로 보고 기준색의 색조를 입힌다 */
const NEUTRAL_CHROMA = 0.02;

const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);

type Mat = number[];
const sepiaMatrix = (s: number): Mat => {
  const k = 1 - s;
  return [
    0.393 + 0.607 * k, 0.769 - 0.769 * k, 0.189 - 0.189 * k,
    0.349 - 0.349 * k, 0.686 + 0.314 * k, 0.168 - 0.168 * k,
    0.272 - 0.272 * k, 0.534 - 0.534 * k, 0.131 + 0.869 * k,
  ];
};
const grayscaleMatrix = (g: number): Mat => {
  const k = 1 - g;
  return [
    0.2126 + 0.7874 * k, 0.7152 - 0.7152 * k, 0.0722 - 0.0722 * k,
    0.2126 - 0.2126 * k, 0.7152 + 0.2848 * k, 0.0722 - 0.0722 * k,
    0.2126 - 0.2126 * k, 0.7152 - 0.7152 * k, 0.0722 + 0.9278 * k,
  ];
};
const apply = (m: Mat, c: RGBA): RGBA => ({
  r: m[0] * c.r + m[1] * c.g + m[2] * c.b,
  g: m[3] * c.r + m[4] * c.g + m[5] * c.b,
  b: m[6] * c.r + m[7] * c.g + m[8] * c.b,
  a: c.a,
});

export function createColorTransformer(theme: ColorTheme = DEFAULT_COLOR_THEME): ColorTransformer {
  const poleBg = rgbToOklch(parseColor(theme.background) ?? parseColor(DEFAULT_COLOR_THEME.background)!);
  const poleFg = rgbToOklch(parseColor(theme.text) ?? parseColor(DEFAULT_COLOR_THEME.text)!);
  const Lb = poleBg.l;
  const Lf = Math.max(poleFg.l, Lb + 0.3);

  const brightness = theme.brightness / 100;
  const contrast = theme.contrast / 100;
  const sepia = clamp01(theme.sepia / 100);
  const grayscale = clamp01(theme.grayscale / 100);
  const sepiaM = sepia > 0 ? sepiaMatrix(sepia) : null;
  const grayM = grayscale > 0 ? grayscaleMatrix(grayscale) : null;

  const adjust = (c: RGBA): RGBA => {
    let out = c;
    if (brightness !== 1) out = { r: out.r * brightness, g: out.g * brightness, b: out.b * brightness, a: out.a };
    if (contrast !== 1) {
      const f = (x: number) => (x - 0.5) * contrast + 0.5;
      out = { r: f(out.r), g: f(out.g), b: f(out.b), a: out.a };
    }
    if (sepiaM) out = apply(sepiaM, out);
    if (grayM) out = apply(grayM, out);
    return { r: clamp01(out.r), g: clamp01(out.g), b: clamp01(out.b), a: out.a };
  };

  // 배경: 밝은 색(0.6 이상)은 뒤집어 기준 배경 근처로, 중간 색은 조금 어두운 면으로,
  // 이미 어두운 색(0.3 미만)은 그대로 둔다. 구간 경계에서 값이 이어진다.
  const peak = Math.min(Lb + 0.17, 0.5);
  const bgL = (L: number) => {
    if (L >= 0.6) return Lb + ((1 - L) / 0.4) * (peak - Lb);
    if (L >= 0.3) return 0.3 + ((L - 0.3) / 0.3) * (peak - 0.3);
    return L;
  };
  // 글자: 어두운 색은 기준 글자색 쪽으로 밝게, 이미 밝은 색은 기준 글자색을 넘지 않게.
  // 제곱 곡선이라 본문에 흔한 #222~#444 글자가 기준 글자색에 가깝게 밝아진다.
  const T = Math.min(0.65, Lf - 0.05);
  const fgL = (L: number) => (L >= T ? T + ((L - T) / (1 - T)) * (Lf - T) : Lf - (L / T) ** 2 * (Lf - T));
  // 테두리: 배경보다 조금 밝은 중간 회색 대역. 진한 테두리일수록 더 밝게.
  const bdL = (L: number) => Lb + 0.1 + (1 - L) * 0.25;

  const shift = (src: OKLCH, L: number, chromaScale: number, pole: OKLCH): OKLCH =>
    src.c < NEUTRAL_CHROMA ? { l: L, c: pole.c, h: pole.h } : { l: L, c: src.c * chromaScale, h: src.h };

  const color = (c: RGBA, role: Role): RGBA => {
    const lch = rgbToOklch(c);
    let out: OKLCH;
    if (role === 'bg') out = shift(lch, bgL(lch.l), 0.8, poleBg);
    else if (role === 'fg') out = shift(lch, fgL(lch.l), 1, poleFg);
    else out = shift(lch, bdL(lch.l), 0.8, poleBg);
    return adjust(oklchToRgb(out, c.a));
  };

  const cache = new Map<string, string | null>();
  const css = (value: string, role: Role): string | null => {
    const key = role + value;
    let hit = cache.get(key);
    if (hit !== undefined) return hit;
    const parsed = parseColor(value);
    hit = parsed ? formatColor(color(parsed, role)) : null;
    if (cache.size > 5000) cache.clear();
    cache.set(key, hit);
    return hit;
  };

  return {
    color,
    css,
    adjust,
    background: formatColor(adjust(oklchToRgb(poleBg))),
    text: formatColor(adjust(oklchToRgb({ ...poleFg, l: Lf }))),
  };
}
