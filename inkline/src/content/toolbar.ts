// 그리기 모드 화면: 페이지 전체를 덮어 포인터를 받는 투명 판(surface)과 도구 막대.
// 닫힌 shadow DOM 안에 두어 페이지 CSS·스크립트, 다른 확장의 색 바꾸기와 섞이지 않는다. DOM 은 문자열(innerHTML) 없이 만든다
// (Trusted Types 를 쓰는 페이지에서도 동작).
import { ERASER_RADIUS, PALETTE, WIDTH, colorOf, type InkTool, type Tool } from '../ink/palette';
import { setHostStyle } from './layer';

export interface ToolbarState {
  tool: Tool;
  inkTool: InkTool;
  colorId: string;
  dark: boolean;
  canUndo: boolean;
  hasInk: boolean;
}

export interface ToolbarHandlers {
  tool(t: Tool): void;
  color(tool: InkTool, id: string): void;
  undo(): void;
  clear(): void;
  close(): void;
}

const SVG_NS = 'http://www.w3.org/2000/svg';
/** 색 버튼 순서대로의 키 (app.ts KEY_COLORS 와 같다) */
const SWATCH_KEYS = ['Q', 'W', 'E', 'R'];

// 24x24, 선 아이콘 (stroke=currentColor)
const ICONS = {
  grip: 'M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01',
  pen: 'M4 20l1.2-4.6L15.6 5a2.1 2.1 0 0 1 3 3L8.2 18.4zM13.5 7l3 3',
  highlighter: 'M14.5 4.5l5 5-7.5 7.5-5-5zM7 12l-2.5 2.5V18h3.5l2.5-2.5M4 21h7',
  eraser: 'M9 20h11M5.4 15.6l8.5-8.5a2 2 0 0 1 2.8 0l2.2 2.2a2 2 0 0 1 0 2.8L11 20H8.8zM9.5 11.5l5 5',
  undo: 'M9 14L4 9l5-5M4 9h10.5a5.5 5.5 0 0 1 0 11H11',
  clear: 'M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3',
  close: 'M6 6l12 12M18 6L6 18',
};

function icon(d: string): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', '18');
  svg.setAttribute('height', '18');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', d);
  svg.append(path);
  return svg;
}

function button(name: string, title: string, iconPath: string, onClick: () => void): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.dataset.action = name;
  b.title = title;
  b.setAttribute('aria-label', title);
  b.append(icon(iconPath));
  b.addEventListener('click', onClick);
  return b;
}

/** 커서: 펜·형광펜은 실제 굵기와 색의 점, 지우개는 지우는 범위의 원 */
function cursorFor(state: ToolbarState): string {
  const enc = (svg: string, half: number) =>
    `url("data:image/svg+xml,${encodeURIComponent(svg)}") ${half} ${half}, crosshair`;
  if (state.tool === 'eraser') {
    const s = ERASER_RADIUS * 2 + 4;
    const c = s / 2;
    return enc(
      `<svg xmlns="${SVG_NS}" width="${s}" height="${s}"><circle cx="${c}" cy="${c}" r="${ERASER_RADIUS}" fill="rgba(255,255,255,.5)" stroke="#555" stroke-width="1.5"/></svg>`,
      c,
    );
  }
  const color = colorOf(PALETTE[state.tool].find((s) => s.id === state.colorId) ?? PALETTE[state.tool][0], state.dark);
  const r = Math.max(WIDTH[state.tool] / 2, 3);
  const s = Math.ceil(r * 2 + 4);
  const c = s / 2;
  const fillOpacity = state.tool === 'highlighter' ? 0.55 : 1;
  return enc(
    `<svg xmlns="${SVG_NS}" width="${s}" height="${s}"><circle cx="${c}" cy="${c}" r="${r}" fill="${color}" fill-opacity="${fillOpacity}" stroke="#fff" stroke-width="1"/></svg>`,
    c,
  );
}

const CSS = `
:host { all: initial; }
.surface {
  position: fixed; inset: 0; pointer-events: auto; touch-action: none;
  background: transparent; cursor: crosshair;
}
.bar {
  position: fixed; top: 12px; left: 50%; transform: translateX(-50%);
  display: flex; align-items: center; gap: 2px; padding: 4px;
  border-radius: 12px; pointer-events: auto; user-select: none;
  background: #ffffff; color: #1f2328;
  box-shadow: 0 6px 24px rgba(0,0,0,.18), 0 0 0 1px rgba(0,0,0,.08);
  font: 12px/1 system-ui, -apple-system, "Segoe UI", sans-serif;
}
.bar.dark {
  background: #26282c; color: #e6e6e6;
  box-shadow: 0 6px 24px rgba(0,0,0,.5), 0 0 0 1px rgba(255,255,255,.12);
}
.bar.moved { transform: none; }
button {
  all: unset; box-sizing: border-box; width: 32px; height: 32px; border-radius: 8px;
  display: grid; place-items: center; cursor: pointer; color: inherit;
}
button:hover { background: rgba(128,128,128,.16); }
button:focus-visible { outline: 2px solid #2f6feb; outline-offset: -2px; }
button[aria-pressed="true"] { background: rgba(47,111,235,.16); color: #2f6feb; }
.dark button[aria-pressed="true"] { background: rgba(106,161,255,.2); color: #8db8ff; }
button:disabled { opacity: .35; cursor: default; background: none; }
svg { fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
.grip { width: 18px; cursor: grab; display: grid; place-items: center; opacity: .55; }
.grip svg { stroke-width: 2.6; }
.grip:active { cursor: grabbing; }
.sep { width: 1px; height: 20px; margin: 0 4px; background: rgba(128,128,128,.3); }
.swatch span {
  width: 16px; height: 16px; border-radius: 50%; background: var(--c);
  box-shadow: inset 0 0 0 1px rgba(0,0,0,.18);
}
.swatch[aria-pressed="true"] { background: none; }
.swatch[aria-pressed="true"] span { outline: 2px solid currentColor; outline-offset: 2px; }
.dark .swatch[aria-pressed="true"] span { outline-color: #e6e6e6; }
.swatches.dim { opacity: .5; }
`;

export class Toolbar {
  readonly host: HTMLElement;
  readonly surface: HTMLDivElement;
  private readonly bar: HTMLDivElement;
  private readonly toolButtons = new Map<Tool, HTMLButtonElement>();
  private readonly swatchBox: HTMLDivElement;
  private readonly undoButton: HTMLButtonElement;
  private readonly clearButton: HTMLButtonElement;
  private swatchTool: InkTool | null = null;

  constructor(private readonly on: ToolbarHandlers) {
    this.host = document.createElement('inkline-ui');
    setHostStyle(this.host, { display: 'none', position: 'fixed', inset: '0', 'z-index': '2147483647', 'pointer-events': 'none' });
    const root = this.host.attachShadow({ mode: 'closed' });
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(CSS); // <style> 대신 constructable stylesheet: 페이지 CSP 와 무관
    root.adoptedStyleSheets = [sheet];

    this.surface = document.createElement('div');
    this.surface.className = 'surface';

    this.bar = document.createElement('div');
    this.bar.className = 'bar';
    this.bar.setAttribute('role', 'toolbar');
    this.bar.setAttribute('aria-label', 'Inkline 펜·형광펜');

    const grip = document.createElement('div');
    grip.className = 'grip';
    grip.title = '끌어서 옮기기';
    grip.append(icon(ICONS.grip));
    this.enableDrag(grip);

    const tools: [Tool, string][] = [
      ['pen', '펜 · 도구 변경 (1) · Shift 나 오른쪽 버튼을 누른 채 그으면 직선'],
      ['highlighter', '형광펜 · 도구 변경 (2) · Shift 나 오른쪽 버튼을 누른 채 그으면 직선'],
      ['eraser', '지우개 · 도구 변경 (3) · 닿은 선을 지운다'],
    ];
    for (const [t, title] of tools) this.toolButtons.set(t, button(t, title, ICONS[t], () => on.tool(t)));

    this.swatchBox = document.createElement('div');
    this.swatchBox.className = 'swatches';
    this.swatchBox.style.display = 'flex';

    this.undoButton = button('undo', '되돌리기 (Ctrl+Z)', ICONS.undo, () => on.undo());
    this.clearButton = button('clear', '모두 지우기 (Esc)', ICONS.clear, () => on.clear());
    const close = button('close', '끝내기 · 그린 선은 남는다 (선이 없을 때 Esc)', ICONS.close, () => on.close());

    const sep = () => Object.assign(document.createElement('div'), { className: 'sep' });
    this.bar.append(grip, ...this.toolButtons.values(), sep(), this.swatchBox, sep(), this.undoButton, this.clearButton, sep(), close);
    root.append(this.surface, this.bar);
  }

  attach(): void {
    if (!this.host.isConnected) document.documentElement.append(this.host);
  }

  show(): void {
    this.attach();
    this.host.style.setProperty('display', 'block', 'important');
  }

  hide(): void {
    this.host.style.setProperty('display', 'none', 'important');
  }

  render(s: ToolbarState): void {
    for (const [t, b] of this.toolButtons) b.setAttribute('aria-pressed', String(s.tool === t));
    if (this.swatchTool !== s.inkTool) this.buildSwatches(s.inkTool);
    for (const b of this.swatchBox.querySelectorAll<HTMLButtonElement>('button')) {
      const sw = PALETTE[s.inkTool].find((x) => x.id === b.dataset.color)!;
      b.style.setProperty('--c', colorOf(sw, s.dark));
      b.setAttribute('aria-pressed', String(s.tool !== 'eraser' && sw.id === s.colorId));
    }
    this.swatchBox.classList.toggle('dim', s.tool === 'eraser');
    this.undoButton.disabled = !s.canUndo;
    this.clearButton.disabled = !s.hasInk;
    this.bar.classList.toggle('dark', s.dark);
    this.surface.style.cursor = cursorFor(s);
  }

  destroy(): void {
    this.host.remove();
  }

  private buildSwatches(tool: InkTool): void {
    this.swatchTool = tool;
    const label = tool === 'pen' ? '펜' : '형광펜';
    this.swatchBox.replaceChildren(
      ...PALETTE[tool].map((sw, i) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'swatch';
        b.dataset.color = sw.id;
        b.title = `${label} ${sw.name} · 색 변경 (${SWATCH_KEYS[i]})`;
        b.setAttribute('aria-label', b.title);
        b.append(document.createElement('span'));
        b.addEventListener('click', () => this.on.color(tool, sw.id));
        return b;
      }),
    );
  }

  /** 손잡이를 끌어 막대를 옮긴다. 화면 밖으로는 못 나간다 */
  private enableDrag(grip: HTMLElement): void {
    let start: { x: number; y: number; left: number; top: number } | null = null;
    grip.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      const r = this.bar.getBoundingClientRect();
      start = { x: e.clientX, y: e.clientY, left: r.left, top: r.top };
      grip.setPointerCapture(e.pointerId);
    });
    grip.addEventListener('pointermove', (e) => {
      if (!start) return;
      const r = this.bar.getBoundingClientRect();
      const left = Math.min(Math.max(0, start.left + e.clientX - start.x), innerWidth - r.width);
      const top = Math.min(Math.max(0, start.top + e.clientY - start.y), innerHeight - r.height);
      this.bar.classList.add('moved');
      this.bar.style.left = `${left}px`;
      this.bar.style.top = `${top}px`;
    });
    const end = () => (start = null);
    grip.addEventListener('pointerup', end);
    grip.addEventListener('pointercancel', end);
  }
}
