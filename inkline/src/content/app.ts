// 그리기 모드 본체: 도구 상태, 포인터로 선 긋기·지우기, 되돌리기, 키보드.
// 켜면 도구 막대와 투명 판이 페이지를 덮고, 끄면(닫기 버튼·단축키, 또는 선이 없을 때 Esc) 판만 걷어
// 페이지를 다시 쓸 수 있다. 그린 선은 남는다.
import { addPoint, hitsStroke, smoothPath, straighten, type Point } from '../ink/geometry';
import { ERASER_RADIUS, PALETTE, WIDTH, colorOf, swatchOf, type InkTool, type Tool } from '../ink/palette';
import { DEFAULT_SETTINGS, loadSettings, saveSettings, type Settings } from '../shared/settings';
import { InkLayer } from './layer';
import { pageIsDark } from './page';
import { Toolbar } from './toolbar';

interface Stroke {
  tool: InkTool;
  points: Point[];
  width: number;
  el: SVGPathElement;
}

/** 되돌리기 단위: 선 하나 추가, 또는 지우개 한 번·모두 지우기로 사라진 선들 */
type Action = { kind: 'add'; strokes: Stroke[] } | { kind: 'remove'; strokes: Stroke[] };

// 키는 e.code(자판 위치)로 본다: 한글 입력 상태에서도 같은 키로 잡힌다.
// 숫자 줄 = 도구, 그 아래 줄 = 지금 도구의 색 1~4
const KEY_TOOLS: Record<string, Tool> = {
  Digit1: 'pen',
  Digit2: 'highlighter',
  Digit3: 'eraser',
  Numpad1: 'pen',
  Numpad2: 'highlighter',
  Numpad3: 'eraser',
};
const KEY_COLORS: Record<string, number> = { KeyQ: 0, KeyW: 1, KeyE: 2, KeyR: 3 };

export class Inkline {
  active = false;
  private readonly layer = new InkLayer();
  private readonly toolbar: Toolbar;
  private settings: Settings = DEFAULT_SETTINGS;
  private dark = false;
  private readonly strokes = new Set<Stroke>();
  private readonly history: Action[] = [];
  /** byButton: 오른쪽 버튼으로 시작한 선. Shift 와 무관하게 끝까지 직선 */
  private drawing: { pointerId: number; stroke: Stroke; straight: boolean; byButton: boolean } | null = null;
  private erasing: { pointerId: number; last: Point; removed: Stroke[] } | null = null;

  constructor(readonly build: string) {
    this.toolbar = new Toolbar({
      tool: (t) => this.setTool(t),
      color: (t, id) => this.setColor(t, id),
      undo: () => this.undo(),
      clear: () => this.clear(),
      close: () => this.deactivate(),
    });
    const s = this.toolbar.surface;
    s.addEventListener('pointerdown', this.onDown);
    s.addEventListener('pointermove', this.onMove);
    s.addEventListener('pointerup', this.onUp);
    s.addEventListener('pointercancel', this.onUp);
    s.addEventListener('lostpointercapture', this.onUp);
    // 오른쪽 버튼 직선을 긋고 뗄 때 페이지 메뉴가 뜨지 않게
    s.addEventListener('contextmenu', (e) => e.preventDefault());
    void loadSettings().then((loaded) => {
      this.settings = loaded;
      this.render();
    });
  }

  toggle(): void {
    if (this.active) this.deactivate();
    else this.activate();
  }

  activate(): void {
    if (this.active) return;
    // 판을 띄우기 전에 잰다 (판이 덮으면 elementFromPoint 가 판을 돌려준다)
    this.dark = pageIsDark();
    this.layer.attach();
    this.layer.setDark(this.dark);
    this.render();
    this.toolbar.show();
    addEventListener('keydown', this.onKey, true);
    this.active = true;
  }

  deactivate(): void {
    if (!this.active) return;
    this.finishStroke();
    this.erasing = null;
    this.toolbar.hide();
    removeEventListener('keydown', this.onKey, true);
    this.active = false;
  }

  /** 확장을 다시 불러온 뒤 새 버전이 옛 인스턴스를 걷어 낼 때 */
  destroy(): void {
    this.deactivate();
    this.layer.destroy();
    this.toolbar.destroy();
  }

  // ── 도구 ────────────────────────────────────────────────────
  private update(patch: Partial<Settings>): void {
    this.settings = { ...this.settings, ...patch };
    saveSettings(this.settings);
    this.render();
  }

  private setTool(tool: Tool): void {
    this.update(tool === 'eraser' ? { tool } : { tool, inkTool: tool });
  }

  private setColor(tool: InkTool, id: string): void {
    this.update({ tool, inkTool: tool, colors: { ...this.settings.colors, [tool]: id } });
  }

  private render(): void {
    const { tool, inkTool, colors } = this.settings;
    this.toolbar.render({
      tool,
      inkTool,
      colorId: colors[inkTool],
      dark: this.dark,
      canUndo: this.history.length > 0,
      hasInk: this.strokes.size > 0,
    });
  }

  // ── 포인터 ──────────────────────────────────────────────────
  private toPoints(e: PointerEvent): Point[] {
    const o = this.layer.origin();
    const events = e.getCoalescedEvents?.() ?? [];
    return (events.length ? events : [e]).map((ev) => ({ x: ev.clientX - o.x, y: ev.clientY - o.y }));
  }

  private readonly onDown = (e: PointerEvent): void => {
    // 왼쪽: 보통 긋기(Shift 면 직선), 오른쪽: 직선. 지우개는 둘 다 지우기
    if ((e.button !== 0 && e.button !== 2) || this.drawing || this.erasing) return;
    e.preventDefault();
    this.toolbar.surface.setPointerCapture(e.pointerId);
    const [p] = this.toPoints(e);
    const { tool } = this.settings;
    if (tool === 'eraser') {
      this.erasing = { pointerId: e.pointerId, last: p, removed: [] };
      this.eraseAlong(p, p);
      return;
    }
    const width = WIDTH[tool];
    const color = colorOf(swatchOf(tool, this.settings.colors[tool]), this.dark);
    const stroke: Stroke = { tool, width, points: [p], el: this.layer.createPath(tool, color, width) };
    const byButton = e.button === 2;
    this.drawing = { pointerId: e.pointerId, stroke, straight: byButton || e.shiftKey, byButton };
    this.redraw();
  };

  private readonly onMove = (e: PointerEvent): void => {
    if (this.drawing?.pointerId === e.pointerId) {
      for (const p of this.toPoints(e)) addPoint(this.drawing.stroke.points, p);
      this.drawing.straight = this.drawing.byButton || e.shiftKey;
      this.redraw();
    } else if (this.erasing?.pointerId === e.pointerId) {
      for (const p of this.toPoints(e)) {
        this.eraseAlong(this.erasing.last, p);
        this.erasing.last = p;
      }
    }
  };

  private readonly onUp = (e: PointerEvent): void => {
    if (this.drawing?.pointerId === e.pointerId) {
      if (e.type === 'pointerup') this.drawing.straight = this.drawing.byButton || e.shiftKey;
      this.finishStroke();
    } else if (this.erasing?.pointerId === e.pointerId) {
      const { removed } = this.erasing;
      if (removed.length) this.history.push({ kind: 'remove', strokes: removed });
      this.erasing = null;
      this.render();
    }
  };

  /** Shift 를 누르고 있거나 오른쪽 버튼으로 그으면 시작점→현재 점 직선 (수평·수직 근처는 반듯하게) */
  private shownPoints(): Point[] {
    const { stroke, straight } = this.drawing!;
    const pts = stroke.points;
    return straight && pts.length > 1 ? straighten(pts[0], pts[pts.length - 1]) : pts;
  }

  private redraw(): void {
    this.drawing!.stroke.el.setAttribute('d', smoothPath(this.shownPoints()));
  }

  private finishStroke(): void {
    if (!this.drawing) return;
    const { stroke } = this.drawing;
    stroke.points = this.shownPoints(); // 지우개 판정도 보이는 모양으로
    this.drawing = null;
    this.strokes.add(stroke);
    this.history.push({ kind: 'add', strokes: [stroke] });
    this.render();
  }

  private eraseAlong(from: Point, to: Point): void {
    let changed = false;
    for (const s of this.strokes) {
      if (!hitsStroke(s.points, s.width, from, to, ERASER_RADIUS)) continue;
      this.strokes.delete(s);
      s.el.remove();
      this.erasing!.removed.push(s);
      changed = true;
    }
    if (changed) this.render();
  }

  // ── 되돌리기·모두 지우기 ─────────────────────────────────────
  private undo(): void {
    if (this.drawing || this.erasing) return;
    const action = this.history.pop();
    if (!action) return;
    for (const s of action.strokes) {
      if (action.kind === 'add') {
        this.strokes.delete(s);
        s.el.remove();
      } else {
        this.strokes.add(s);
        this.layer.restore(s.tool, s.el);
      }
    }
    this.render();
  }

  private clear(): void {
    if (!this.strokes.size) return;
    const all = [...this.strokes];
    for (const s of all) s.el.remove();
    this.strokes.clear();
    this.history.push({ kind: 'remove', strokes: all });
    this.render();
  }

  /** Esc: 선이 있으면 모두 지우고(Ctrl+Z 로 되돌림), 지울 게 없으면 끈다. 그래서 두 번 누르면 지우고 끄기 */
  private escape(): void {
    this.finishStroke(); // 긋던 선도 지울 대상에 넣는다
    if (this.strokes.size) this.clear();
    else this.deactivate();
  }

  // ── 키보드 (그리기 모드일 때만) ──────────────────────────────
  private readonly onKey = (e: KeyboardEvent): void => {
    if (e.isComposing) return;
    const mod = e.ctrlKey || e.metaKey;
    let handled = true;
    if (e.key === 'Escape') this.escape();
    else if (mod && !e.shiftKey && !e.altKey && e.code === 'KeyZ') this.undo();
    else if (mod || e.altKey) handled = false;
    else if (e.code in KEY_TOOLS) this.setTool(KEY_TOOLS[e.code]);
    else if (e.code in KEY_COLORS) {
      const tool = this.settings.inkTool;
      this.setColor(tool, PALETTE[tool][KEY_COLORS[e.code]].id);
    } else handled = false;
    if (handled) {
      e.preventDefault();
      e.stopImmediatePropagation();
    }
  };
}
