// 도구와 색 정의. 형광펜은 글자가 비치도록 밝은 색만 쓴다.

export type InkTool = 'pen' | 'highlighter';
export type Tool = InkTool | 'eraser';

export interface Swatch {
  id: string;
  name: string;
  color: string;
  /** 어두운 페이지에서 바꿔 쓸 색 (없으면 color) */
  onDark?: string;
}

export const PALETTE: Record<InkTool, Swatch[]> = {
  pen: [
    { id: 'red', name: '빨강', color: '#e5484d', onDark: '#ff6b70' },
    { id: 'blue', name: '파랑', color: '#2f6feb', onDark: '#6aa1ff' },
    { id: 'green', name: '초록', color: '#1f9d55', onDark: '#4cc38a' },
    { id: 'ink', name: '검정 (어두운 페이지에서는 흰색)', color: '#1f2328', onDark: '#f2f2f2' },
  ],
  highlighter: [
    { id: 'yellow', name: '노랑', color: '#ffe14d' },
    { id: 'green', name: '연두', color: '#a6ef7f' },
    { id: 'pink', name: '분홍', color: '#ffa3d1' },
    { id: 'blue', name: '하늘', color: '#93d2ff' },
  ],
};

/** 선 굵기 (CSS px) */
export const WIDTH: Record<InkTool, number> = { pen: 2.5, highlighter: 18 };

/** 지우개 반지름 (CSS px) */
export const ERASER_RADIUS = 10;

/** 어두운 페이지에서 형광펜 층의 불투명도 (밝은 페이지는 곱하기로 칠한다) */
export const HIGHLIGHT_OPACITY_ON_DARK = 0.4;

export function swatchOf(tool: InkTool, id: string): Swatch {
  return PALETTE[tool].find((s) => s.id === id) ?? PALETTE[tool][0];
}

export const colorOf = (s: Swatch, dark: boolean) => (dark && s.onDark ? s.onDark : s.color);
