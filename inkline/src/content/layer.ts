// 그린 선을 담는 SVG 층. 문서 원점(0,0)에 붙은 0x0 요소 안에 overflow: visible SVG 를 두어
// 선이 페이지 좌표에 고정되고(스크롤을 따라감) 페이지의 스크롤 크기는 늘리지 않는다.
// 형광펜 층과 펜 층을 나눈다: 형광펜은 층 전체를 페이지와 곱하기(multiply)로 섞어 글자가 비치고,
// 펜은 섞지 않아 선명하다. 펜이 항상 형광펜 위에 온다.
// shadow root 는 닫아 둔다: 페이지 스크립트나 다크 모드 확장(Dusk 등)이 선 색(stroke)을 다시 바꾸지 못하게.
import { HIGHLIGHT_OPACITY_ON_DARK, type InkTool } from '../ink/palette';

const SVG_NS = 'http://www.w3.org/2000/svg';
const Z_TOP = 2147483647;

/** 페이지 CSS 가 건드리지 못하게 모든 속성을 초기화한 뒤 필요한 것만 !important 로 */
export function setHostStyle(el: HTMLElement, props: Record<string, string>): void {
  el.style.setProperty('all', 'initial', 'important');
  for (const [k, v] of Object.entries(props)) el.style.setProperty(k, v, 'important');
}

function makeLayer(name: string, z: number): [HTMLElement, SVGGElement] {
  const host = document.createElement('inkline-ink');
  host.dataset.inkline = name;
  setHostStyle(host, {
    display: 'block',
    position: 'absolute',
    left: '0',
    top: '0',
    width: '0',
    height: '0',
    overflow: 'visible',
    'pointer-events': 'none',
    'z-index': String(z),
  });
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('width', '1');
  svg.setAttribute('height', '1');
  // style 속성 대신 CSSOM: 페이지 CSP(style-src)가 막지 않는다
  svg.style.cssText = 'position:absolute;left:0;top:0;overflow:visible;pointer-events:none';
  const g = document.createElementNS(SVG_NS, 'g');
  g.setAttribute('fill', 'none');
  g.setAttribute('stroke-linecap', 'round');
  g.setAttribute('stroke-linejoin', 'round');
  svg.append(g);
  host.attachShadow({ mode: 'closed' }).append(svg);
  return [host, g];
}

export class InkLayer {
  private readonly markHost: HTMLElement;
  private readonly penHost: HTMLElement;
  private readonly groups: Record<InkTool, SVGGElement>;

  constructor() {
    const [markHost, marks] = makeLayer('highlighter', Z_TOP - 2);
    const [penHost, pens] = makeLayer('pen', Z_TOP - 1);
    this.markHost = markHost;
    this.penHost = penHost;
    this.groups = { highlighter: marks, pen: pens };
  }

  /** 페이지가 <html> 을 갈아 끼웠거나 처음이면 붙인다 */
  attach(): void {
    for (const host of [this.markHost, this.penHost]) {
      if (!host.isConnected) document.documentElement.append(host);
    }
  }

  /** 밝은 페이지: 곱하기로 섞어 글자가 그대로 보인다. 어두운 페이지: 곱하면 안 보이니 반투명으로 */
  setDark(dark: boolean): void {
    this.markHost.style.setProperty('mix-blend-mode', dark ? 'normal' : 'multiply', 'important');
    this.markHost.style.setProperty('opacity', dark ? String(HIGHLIGHT_OPACITY_ON_DARK) : '1', 'important');
  }

  /** 문서 원점의 화면 위치. 선 좌표 = client 좌표 - origin (html 의 position·여백과 무관하게 맞는다) */
  origin(): { x: number; y: number } {
    const r = this.penHost.getBoundingClientRect();
    return { x: r.left, y: r.top };
  }

  createPath(tool: InkTool, color: string, width: number): SVGPathElement {
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('stroke', color);
    path.setAttribute('stroke-width', String(width));
    this.groups[tool].append(path);
    return path;
  }

  /** 되돌리기로 다시 보이게 */
  restore(tool: InkTool, path: SVGPathElement): void {
    this.groups[tool].append(path);
  }

  destroy(): void {
    this.markHost.remove();
    this.penHost.remove();
  }
}
