import { parseColor } from '../color/parse';
import { relativeLuminance } from '../color/spaces';

/**
 * 원래 어두운 페이지인지 판정한다. 우리 스타일을 끈 상태(Engine.suspend)에서 불러야 한다.
 *
 * 화면 여러 지점에서 실제로 보이는 배경(가장 위의 불투명 배경)을 찾아 휘도를 잰다.
 * 배경이 없으면 캔버스 색(color-scheme)을 따른다. 클래스 이름이나 meta 하나만 보는 것보다
 * 실제로 그려지는 색을 기준으로 해서 오판이 적다.
 *
 * 밝은 사이트를 어둡다고 잘못 보면 테마가 아예 안 들어가 사용자가 바로 불편하다.
 * 그래서 보수적으로: 밝은 지점이 하나라도 있으면 어둡지 않다고 본다.
 */
const POINTS: Array<[number, number]> = [
  [0.5, 0.5],
  [0.25, 0.3],
  [0.75, 0.3],
  [0.25, 0.75],
  [0.75, 0.75],
  [0.5, 0.15],
  [0.5, 0.9],
];
const DARK_LUMINANCE = 0.1; // 대략 #595959 보다 어두우면 어두운 배경
const LIGHT_LUMINANCE = 0.45; // 대략 #b4b4b4 보다 밝은 배경이 보이면 어두운 페이지가 아니다

export interface DarknessResult {
  dark: boolean;
  samples: number[];
}

function canvasLuminance(): number {
  const scheme = getComputedStyle(document.documentElement).colorScheme;
  // color-scheme 이 dark 만이면 브라우저가 캔버스를 어둡게 칠한다
  return /\bdark\b/.test(scheme) && !/\blight\b/.test(scheme) ? 0.01 : 1;
}

function backgroundAt(x: number, y: number): number | null {
  const stack = document.elementsFromPoint(x, y);
  for (const el of stack) {
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.opacity === '0') continue;
    const bg = parseColor(cs.backgroundColor);
    if (bg && bg.a >= 0.5) return relativeLuminance(bg);
    // 배경 이미지만 있는 요소는 색을 알 수 없어 다음 층을 본다
  }
  return stack.length ? canvasLuminance() : null;
}

/** 사이트가 "자체 다크 테마가 있으니 다크 확장은 건드리지 말라"고 밝힌 신호 (Dark Reader 와 같은 meta) */
export const hasOptOut = () => document.querySelector('meta[name="darkreader-lock"]') !== null;

export function measureDarkness(): DarknessResult {
  if (hasOptOut()) return { dark: true, samples: [] };
  const w = window.innerWidth;
  const h = window.innerHeight;
  const samples: number[] = [];
  if (w > 0 && h > 0) {
    for (const [px, py] of POINTS) {
      const l = backgroundAt(px * w, py * h);
      if (l !== null) samples.push(l);
    }
  }
  if (!samples.length) samples.push(canvasLuminance());
  const darkVotes = samples.filter((l) => l < DARK_LUMINANCE).length;
  const anyLight = samples.some((l) => l > LIGHT_LUMINANCE);
  return { dark: !anyLight && darkVotes * 10 >= samples.length * 7, samples };
}
