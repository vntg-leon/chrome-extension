import { describe, expect, it } from 'vitest';
import { addPoint, hitsStroke, pointSegmentDistance, segmentDistance, smoothPath, straighten } from './geometry';

describe('addPoint', () => {
  it('직전 점과 너무 가까운 점은 버린다', () => {
    const pts = [{ x: 0, y: 0 }];
    expect(addPoint(pts, { x: 1, y: 0 })).toBe(false);
    expect(addPoint(pts, { x: 3, y: 0 })).toBe(true);
    expect(pts).toEqual([{ x: 0, y: 0 }, { x: 3, y: 0 }]);
  });
});

describe('smoothPath', () => {
  it('점이 없으면 빈 문자열', () => {
    expect(smoothPath([])).toBe('');
  });
  it('점 하나는 아주 짧은 선 (둥근 끝으로 점이 찍힌다)', () => {
    expect(smoothPath([{ x: 5, y: 6 }])).toBe('M5 6l0.01 0');
  });
  it('두 점은 직선', () => {
    expect(smoothPath([{ x: 0, y: 0 }, { x: 10, y: 0 }])).toBe('M0 0L10 0');
  });
  it('세 점 이상은 중점을 잇는 2차 베지어, 끝은 마지막 점', () => {
    const d = smoothPath([{ x: 0, y: 0 }, { x: 10, y: 10 }, { x: 20, y: 0 }]);
    expect(d).toBe('M0 0Q10 10 15 5L20 0');
  });
  it('좌표는 소수 한 자리로 줄인다', () => {
    expect(smoothPath([{ x: 1.234, y: 5.678 }, { x: 2, y: 3 }])).toBe('M1.2 5.7L2 3');
  });
});

describe('straighten', () => {
  const a = { x: 100, y: 100 };
  it('거의 수평이면 수평으로 (밑줄)', () => {
    expect(straighten(a, { x: 300, y: 112 })).toEqual([a, { x: 300, y: 100 }]);
    expect(straighten(a, { x: -100, y: 90 })).toEqual([a, { x: -100, y: 100 }]);
  });
  it('거의 수직이면 수직으로', () => {
    expect(straighten(a, { x: 105, y: 300 })).toEqual([a, { x: 100, y: 300 }]);
  });
  it('비스듬하면 그대로', () => {
    expect(straighten(a, { x: 200, y: 200 })).toEqual([a, { x: 200, y: 200 }]);
  });
});

describe('거리', () => {
  it('점과 선분: 수선의 발이 선분 안 / 밖', () => {
    expect(pointSegmentDistance({ x: 5, y: 3 }, { x: 0, y: 0 }, { x: 10, y: 0 })).toBe(3);
    expect(pointSegmentDistance({ x: 13, y: 4 }, { x: 0, y: 0 }, { x: 10, y: 0 })).toBe(5);
  });
  it('길이 0 선분은 점까지 거리', () => {
    expect(pointSegmentDistance({ x: 3, y: 4 }, { x: 0, y: 0 }, { x: 0, y: 0 })).toBe(5);
  });
  it('교차하는 두 선분은 0', () => {
    expect(segmentDistance({ x: 0, y: 0 }, { x: 10, y: 10 }, { x: 0, y: 10 }, { x: 10, y: 0 })).toBe(0);
  });
  it('평행한 두 선분은 간격', () => {
    expect(segmentDistance({ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 0, y: 4 }, { x: 10, y: 4 })).toBe(4);
  });
});

describe('hitsStroke (지우개)', () => {
  const line = [{ x: 0, y: 100 }, { x: 200, y: 100 }];
  it('선 위를 지나면 닿는다', () => {
    expect(hitsStroke(line, 2, { x: 50, y: 105 }, { x: 50, y: 105 }, 10)).toBe(true);
  });
  it('멀리 있으면 안 닿는다', () => {
    expect(hitsStroke(line, 2, { x: 50, y: 130 }, { x: 60, y: 130 }, 10)).toBe(false);
  });
  it('빠르게 가로질러 이벤트 사이에 선을 건너뛰어도 닿는다', () => {
    expect(hitsStroke(line, 2, { x: 50, y: 50 }, { x: 60, y: 150 }, 10)).toBe(true);
  });
  it('굵은 형광펜은 굵기 절반까지 닿는다', () => {
    expect(hitsStroke(line, 18, { x: 50, y: 118 }, { x: 50, y: 118 }, 10)).toBe(true);
    expect(hitsStroke(line, 2, { x: 50, y: 118 }, { x: 50, y: 118 }, 10)).toBe(false);
  });
  it('점 하나짜리 선', () => {
    expect(hitsStroke([{ x: 10, y: 10 }], 3, { x: 0, y: 10 }, { x: 0, y: 10 }, 10)).toBe(true);
  });
});
