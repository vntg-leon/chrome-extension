// 지금 보이는 페이지 배경이 어두운지. 다크 모드 확장(Dusk 등)이 켜진 상태도 계산된 색으로 잡힌다.
import { isDarkShade, parseCssColor } from '../ink/color';

/** el 부터 위로 올라가며 처음 만나는 불투명한 배경 */
function backgroundOf(el: Element | null): boolean | null {
  for (let e = el; e; e = e.parentElement) {
    const shade = parseCssColor(getComputedStyle(e).backgroundColor);
    if (shade && shade.alpha >= 0.5) return isDarkShade(shade);
  }
  return null;
}

export function pageIsDark(): boolean {
  // 화면 세 곳에서 다수결 (본문 배경이 html/body 가 아니라 큰 div 에 칠해진 사이트가 많다)
  let dark = 0;
  let seen = 0;
  for (const [fx, fy] of [[0.5, 0.5], [0.3, 0.3], [0.7, 0.75]]) {
    const v = backgroundOf(document.elementFromPoint(innerWidth * fx, innerHeight * fy));
    if (v === null) continue;
    seen++;
    if (v) dark++;
  }
  if (seen) return dark * 2 > seen;
  // 배경을 칠한 요소가 없으면 캔버스 색: color-scheme 이 dark 만이거나, light dark 인데 시스템이 다크
  const scheme = getComputedStyle(document.documentElement).colorScheme;
  if (!scheme.includes('dark')) return false;
  return !scheme.includes('light') || matchMedia('(prefers-color-scheme: dark)').matches;
}
