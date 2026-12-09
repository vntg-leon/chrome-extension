import { rewriteCustomProperty, rewriteValue, type RewriteContext } from '../../color/value';
import type { Role } from '../../color/transform';

/**
 * 인라인 스타일(`style="background:#fff"`)과 옛 색 속성(`bgcolor`, svg `fill`)은
 * 스타일시트로 덮을 수 없어서, 요소에 변환한 색을 변수로 달고 표시 속성으로 규칙을 켠다:
 *   <div style="background:#fff; --dusk-i-bg: rgb(26,27,30)" data-dusk-i="bg">
 *   [data-dusk-i~="bg"] { background-color: var(--dusk-i-bg) !important }
 * 원래 인라인 값은 그대로 두므로 페이지 스크립트가 읽어도 달라지지 않는다.
 */

interface Slot {
  token: string;
  prop: string;
  role: Role;
}

const SLOTS: Slot[] = [
  { token: 'bg', prop: 'background-color', role: 'bg' },
  { token: 'bgi', prop: 'background-image', role: 'bg' },
  { token: 'fg', prop: 'color', role: 'fg' },
  { token: 'bdt', prop: 'border-top-color', role: 'bd' },
  { token: 'bdr', prop: 'border-right-color', role: 'bd' },
  { token: 'bdb', prop: 'border-bottom-color', role: 'bd' },
  { token: 'bdl', prop: 'border-left-color', role: 'bd' },
  { token: 'ol', prop: 'outline-color', role: 'bd' },
  { token: 'sh', prop: 'box-shadow', role: 'bg' },
  { token: 'ts', prop: 'text-shadow', role: 'bg' },
  { token: 'fill', prop: 'fill', role: 'fg' },
  { token: 'stroke', prop: 'stroke', role: 'fg' },
  { token: 'stop', prop: 'stop-color', role: 'fg' },
];
// var() 가 든 shorthand: longhand 가 비어 있어 shorthand 째 덮는다
const SHORTHAND_SLOTS: Array<Slot & { longhand: string }> = [
  { token: 'bgs', prop: 'background', role: 'bg', longhand: 'background-color' },
  { token: 'bds', prop: 'border-color', role: 'bd', longhand: 'border-top-color' },
];

export const INLINE_ATTR = 'data-dusk-i';
const VAR = (token: string) => `--dusk-i-${token}`;

/** 인라인 덮어쓰기 규칙 (문서와 각 shadow root 에 한 번씩) */
export const INLINE_CSS = [...SLOTS, ...SHORTHAND_SLOTS]
  .map(({ token, prop }) => `[${INLINE_ATTR}~="${token}"]{${prop}:var(${VAR(token)})!important}`)
  .join('\n');

/** 처리할 후보를 찾는 선택자 */
export const INLINE_SELECTOR = '[style],[bgcolor],[fill],[stroke],[stop-color],font[color],body[text]';
/** 바뀌면 다시 처리할 속성 */
export const INLINE_ATTRIBUTES = ['style', 'bgcolor', 'fill', 'stroke', 'stop-color', 'color', 'text'];

// 옛 HTML 색 속성: 브라우저가 # 없는 hex 도 받아 준다
const legacyColor = (v: string | null) => (v && /^[0-9a-f]{6}$/i.test(v.trim()) ? '#' + v.trim() : v);

export function processInline(el: Element, ctx: RewriteContext): void {
  const style = (el as HTMLElement).style as CSSStyleDeclaration | undefined;
  if (!style) return;
  const next = new Map<string, string>();
  const tokens: string[] = [];
  const done = new Set<string>();

  const use = (slot: Slot, value: string | null) => {
    if (!value) return;
    done.add(slot.token);
    const conv = rewriteValue(value, slot.role, ctx);
    if (conv === null) return;
    tokens.push(slot.token);
    next.set(VAR(slot.token), conv);
  };

  if (style.length) {
    for (const slot of SLOTS) {
      const v = style.getPropertyValue(slot.prop);
      // 인라인 !important 는 우리 규칙(!important)보다 세서 덮을 수 없다. 원래 값을 존중한다
      if (v && !style.getPropertyPriority(slot.prop)) use(slot, v);
    }
    for (const slot of SHORTHAND_SLOTS) {
      if (style.getPropertyValue(slot.longhand)) continue;
      const v = style.getPropertyValue(slot.prop);
      if (v.includes('var(')) use(slot, v);
    }
    let defines = false;
    for (let i = 0; i < style.length; i++) {
      const p = style[i];
      if (!p.startsWith('--') || p.startsWith('--dusk-')) continue;
      const defs = rewriteCustomProperty(p, style.getPropertyValue(p), ctx);
      if (!defs) continue;
      defines = true;
      for (const [name, v] of defs) next.set(name, v);
    }
    if (defines) tokens.push('v');
  }

  const bg = SLOTS[0];
  const fg = SLOTS[2];
  if (!done.has('bg') && el.hasAttribute('bgcolor')) use(bg, legacyColor(el.getAttribute('bgcolor')));
  if (!done.has('fg')) {
    if (el.localName === 'font' && el.hasAttribute('color')) use(fg, legacyColor(el.getAttribute('color')));
    else if (el.localName === 'body' && el.hasAttribute('text')) use(fg, legacyColor(el.getAttribute('text')));
  }
  if (el instanceof SVGElement) {
    for (const slot of SLOTS.slice(-3)) {
      if (!done.has(slot.token) && el.hasAttribute(slot.prop)) use(slot, el.getAttribute(slot.prop));
    }
  }

  apply(el, style, next, tokens);
}

function apply(el: Element, style: CSSStyleDeclaration, next: Map<string, string>, tokens: string[]): void {
  // 지난번에 달았던 변수 중 이제 필요 없는 것 제거. 같은 값이면 쓰지 않아 변이 감시가 되돌아오지 않는다
  for (let i = style.length - 1; i >= 0; i--) {
    const p = style[i];
    if (p.startsWith('--dusk-') && !next.has(p)) style.removeProperty(p);
  }
  for (const [name, value] of next) {
    if (style.getPropertyValue(name) !== value) style.setProperty(name, value);
  }
  const attr = tokens.join(' ');
  if (attr) {
    if (el.getAttribute(INLINE_ATTR) !== attr) el.setAttribute(INLINE_ATTR, attr);
  } else if (el.hasAttribute(INLINE_ATTR)) el.removeAttribute(INLINE_ATTR);
}

/** 끄기: 달았던 표시와 변수를 모두 뗀다 */
export function clearInline(root: ParentNode): void {
  for (const el of Array.from(root.querySelectorAll(`[${INLINE_ATTR}]`))) {
    const style = (el as HTMLElement).style;
    if (style) {
      for (let i = style.length - 1; i >= 0; i--) {
        if (style[i].startsWith('--dusk-')) style.removeProperty(style[i]);
      }
    }
    el.removeAttribute(INLINE_ATTR);
    if (el.getAttribute('style') === '') el.removeAttribute('style');
  }
}
