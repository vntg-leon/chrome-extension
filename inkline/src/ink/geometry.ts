// 선 좌표 계산 (DOM 없음, 단위 테스트 대상). 좌표는 모두 페이지(문서) 기준 CSS px.

export interface Point {
  x: number;
  y: number;
}

/** 직전 점과 minDist 보다 가까운 점은 버린다 (마우스 떨림·중복 이벤트). 추가했으면 true */
export function addPoint(points: Point[], p: Point, minDist = 1.5): boolean {
  const last = points[points.length - 1];
  if (last && Math.hypot(p.x - last.x, p.y - last.y) < minDist) return false;
  points.push(p);
  return true;
}

const r1 = (n: number) => Math.round(n * 10) / 10;
const xy = (p: Point) => `${r1(p.x)} ${r1(p.y)}`;

/**
 * 점들을 지나는 부드러운 SVG path. 이웃한 두 점의 중점을 2차 베지어로 잇는다
 * (각 입력 점이 제어점이 되어 꺾인 곳이 둥글어진다). 점 하나면 아주 짧은 선 = 둥근 점.
 */
export function smoothPath(points: Point[]): string {
  if (points.length === 0) return '';
  const first = points[0];
  if (points.length === 1) return `M${xy(first)}l0.01 0`;
  let d = `M${xy(first)}`;
  for (let i = 1; i < points.length - 1; i++) {
    const p = points[i];
    const q = points[i + 1];
    d += `Q${xy(p)} ${xy({ x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 })}`;
  }
  return d + `L${xy(points[points.length - 1])}`;
}

/** Shift 직선: 시작점→끝점. 수평·수직에서 snapDeg 안쪽이면 그 축에 붙인다 (밑줄이 반듯하게) */
export function straighten(a: Point, b: Point, snapDeg = 8): [Point, Point] {
  const deg = Math.abs((Math.atan2(b.y - a.y, b.x - a.x) * 180) / Math.PI); // 0~180
  if (deg <= snapDeg || deg >= 180 - snapDeg) return [a, { x: b.x, y: a.y }];
  if (Math.abs(deg - 90) <= snapDeg) return [a, { x: a.x, y: b.y }];
  return [a, b];
}

/** 점 p 와 선분 ab 사이 최단 거리 */
export function pointSegmentDistance(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

const cross = (o: Point, a: Point, b: Point) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);

/** 선분 ab 와 cd 사이 최단 거리 (교차하면 0) */
export function segmentDistance(a: Point, b: Point, c: Point, d: Point): number {
  const d1 = cross(c, d, a);
  const d2 = cross(c, d, b);
  const d3 = cross(a, b, c);
  const d4 = cross(a, b, d);
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return 0;
  return Math.min(
    pointSegmentDistance(a, c, d),
    pointSegmentDistance(b, c, d),
    pointSegmentDistance(c, a, b),
    pointSegmentDistance(d, a, b),
  );
}

/**
 * 지우개가 from→to 로 움직이는 동안 굵기 width 인 선(points)에 닿았는가.
 * 빠르게 그어도 얇은 선을 건너뛰지 않도록 이동 경로 전체(선분)로 판정한다.
 */
export function hitsStroke(points: Point[], width: number, from: Point, to: Point, radius: number): boolean {
  const limit = width / 2 + radius;
  if (points.length === 1) return pointSegmentDistance(points[0], from, to) <= limit;
  for (let i = 0; i < points.length - 1; i++) {
    if (segmentDistance(points[i], points[i + 1], from, to) <= limit) return true;
  }
  return false;
}
