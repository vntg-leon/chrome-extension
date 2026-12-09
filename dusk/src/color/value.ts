import { isColorFunctionName, isNamedColor, parseColor } from './parse';
import { rgbToHsl, hslToRgb } from './spaces';
import type { ColorTransformer, Role } from './transform';

/** 색을 담는 CSS 속성(longhand) → 역할 */
export const COLOR_PROPERTIES: Readonly<Record<string, Role>> = {
  'background-color': 'bg',
  'background-image': 'bg',
  'box-shadow': 'bg',
  'text-shadow': 'bg',
  color: 'fg',
  'caret-color': 'fg',
  '-webkit-text-fill-color': 'fg',
  '-webkit-text-stroke-color': 'fg',
  'text-decoration-color': 'fg',
  'text-emphasis-color': 'fg',
  fill: 'fg',
  stroke: 'fg',
  'stop-color': 'fg',
  'flood-color': 'fg',
  'lighting-color': 'fg',
  'border-top-color': 'bd',
  'border-right-color': 'bd',
  'border-bottom-color': 'bd',
  'border-left-color': 'bd',
  'border-block-start-color': 'bd',
  'border-block-end-color': 'bd',
  'border-inline-start-color': 'bd',
  'border-inline-end-color': 'bd',
  'outline-color': 'bd',
  'column-rule-color': 'bd',
};

/**
 * var() 를 품은 shorthand 는 longhand 값이 비어 있고 shorthand 로만 읽힌다.
 * 값 = [역할, 비어 있는지 확인할 대표 longhand]
 */
export const COLOR_SHORTHANDS: Readonly<Record<string, readonly [Role, string]>> = {
  background: ['bg', 'background-color'],
  border: ['bd', 'border-top-color'],
  'border-color': ['bd', 'border-top-color'],
  'border-top': ['bd', 'border-top-color'],
  'border-right': ['bd', 'border-right-color'],
  'border-bottom': ['bd', 'border-bottom-color'],
  'border-left': ['bd', 'border-left-color'],
  'border-block': ['bd', 'border-block-start-color'],
  'border-inline': ['bd', 'border-inline-start-color'],
  outline: ['bd', 'outline-color'],
  'column-rule': ['bd', 'column-rule-color'],
  'text-decoration': ['fg', 'text-decoration-color'],
};

export const ROLES: readonly Role[] = ['bg', 'fg', 'bd'];

/** 페이지 변수 `--x` 의 역할별 파생 변수 이름: `--dusk-bg--x` */
export const derivedVar = (name: string, role: Role) => `--dusk-${role}${name}`;

const CSS_WIDE = new Set(['initial', 'inherit', 'unset', 'revert', 'revert-layer']);
const SKIP_IDENTS = new Set(['transparent', 'currentcolor']);

export interface RewriteContext {
  transformer: ColorTransformer;
  /** url() 의 상대 경로를 풀 기준 주소 (덮어쓰기 스타일은 다른 위치에 들어가므로) */
  baseUrl?: string;
}

const isIdentStart = (ch: string) => /[a-zA-Z_-]/.test(ch) || ch.charCodeAt(0) >= 0x80;
const isIdentChar = (ch: string) => /[\w-]/.test(ch) || ch.charCodeAt(0) >= 0x80;

/** s[open] === '(' 일 때 짝이 맞는 ')' 의 위치. 따옴표 안은 건너뛴다 */
function matchParen(s: string, open: number): number {
  let depth = 0;
  for (let i = open; i < s.length; i++) {
    const ch = s[i];
    if (ch === '"' || ch === "'") {
      const end = s.indexOf(ch, i + 1);
      if (end < 0) return -1;
      i = end;
    } else if (ch === '(') depth++;
    else if (ch === ')' && --depth === 0) return i;
  }
  return -1;
}

function absolutizeUrl(inner: string, base: string | undefined): string {
  if (!base) return `url(${inner})`;
  const raw = inner.trim().replace(/^(['"])(.*)\1$/s, '$2');
  if (/^(data:|blob:|#)/i.test(raw)) return `url(${inner})`;
  try {
    return `url("${new URL(raw, base).href.replace(/"/g, '%22')}")`;
  } catch {
    return `url(${inner})`;
  }
}

/**
 * 값 문자열 안의 색과 var() 를 역할에 맞게 바꾼다.
 * - 리터럴 색 → 변환한 색
 * - var(--x, fb) → var(--dusk-<역할>--x, var(--x, fb')) : 파생 변수가 없으면 원래 값으로
 * 바뀐 것이 없으면 null.
 */
export function rewriteValue(value: string, role: Role, ctx: RewriteContext): string | null {
  let out = '';
  let changed = false;
  let i = 0;
  const s = value;
  while (i < s.length) {
    const ch = s[i];
    if (ch === '"' || ch === "'") {
      const end = s.indexOf(ch, i + 1);
      const stop = end < 0 ? s.length : end + 1;
      out += s.slice(i, stop);
      i = stop;
      continue;
    }
    if (ch === '#') {
      let j = i + 1;
      while (j < s.length && /[0-9a-fA-F]/.test(s[j])) j++;
      if (j < s.length && isIdentChar(s[j])) {
        out += s.slice(i, j);
        i = j;
        continue;
      }
      const hex = s.slice(i, j);
      const conv = hex.length > 1 ? ctx.transformer.css(hex, role) : null;
      if (conv) {
        out += conv;
        changed = true;
      } else out += hex;
      i = j;
      continue;
    }
    if (isIdentStart(ch) && !(ch === '-' && i + 1 < s.length && /\d/.test(s[i + 1]))) {
      let j = i + 1;
      while (j < s.length && isIdentChar(s[j])) j++;
      const ident = s.slice(i, j);
      const lower = ident.toLowerCase();
      if (s[j] === '(') {
        const close = matchParen(s, j);
        if (close < 0) {
          out += s.slice(i);
          break;
        }
        const inner = s.slice(j + 1, close);
        if (lower === 'url') {
          // 주소만 절대 경로로 바꾸고, 그것만으로는 '바뀜'으로 치지 않는다
          out += absolutizeUrl(inner, ctx.baseUrl);
        } else if (lower === 'var') {
          out += rewriteVar(inner, role, ctx);
          changed = true;
        } else if (isColorFunctionName(lower) && !/[a-z-]+\(|\bfrom\b/i.test(inner)) {
          const conv = ctx.transformer.css(s.slice(i, close + 1), role);
          if (conv) {
            out += conv;
            changed = true;
          } else out += s.slice(i, close + 1);
        } else {
          // 다른 함수(gradient, color-mix, light-dark, 안에 var 가 든 rgb 등): 안쪽만 다시 처리
          const sub = rewriteValue(inner, role, ctx);
          if (sub !== null) changed = true;
          out += `${ident}(${sub ?? inner})`;
        }
        i = close + 1;
        continue;
      }
      if (!SKIP_IDENTS.has(lower) && isNamedColor(lower)) {
        const conv = ctx.transformer.css(lower, role);
        if (conv) {
          out += conv;
          changed = true;
          i = j;
          continue;
        }
      }
      out += ident;
      i = j;
      continue;
    }
    out += ch;
    i++;
  }
  return changed ? out : null;
}

function rewriteVar(inner: string, role: Role, ctx: RewriteContext): string {
  const comma = topLevelComma(inner);
  const name = (comma < 0 ? inner : inner.slice(0, comma)).trim();
  if (!name.startsWith('--') || name.startsWith('--dusk-')) return `var(${inner})`;
  if (comma < 0) return `var(${derivedVar(name, role)}, var(${name}))`;
  const fallback = inner.slice(comma + 1);
  const fb = rewriteValue(fallback, role, ctx) ?? fallback;
  return `var(${derivedVar(name, role)}, var(${name},${fb}))`;
}

function topLevelComma(s: string): number {
  let depth = 0;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '(') depth++;
    else if (ch === ')') depth--;
    else if (ch === ',' && depth === 0) return i;
  }
  return -1;
}

// `255, 255, 255` / `255 255 255` (rgb 채널) 또는 `0 0% 100%` (hsl 채널)
const TUPLE = /^\s*(-?[\d.]+)(deg)?(\s*,\s*|\s+)(-?[\d.]+)(%?)(\s*,\s*|\s+)(-?[\d.]+)(%?)\s*$/i;

function rewriteTuple(value: string, role: Role, ctx: RewriteContext): string | null {
  const m = TUPLE.exec(value);
  if (!m) return null;
  const [, a, deg, sep1, b, pb, , c, pc] = m;
  const commas = sep1.includes(',');
  const sep = commas ? ', ' : ' ';
  const x = parseFloat(a);
  const y = parseFloat(b);
  const z = parseFloat(c);
  if (pb === '%' && pc === '%') {
    const conv = ctx.transformer.color(hslToRgb(x, y / 100, z / 100), role);
    const [h, s, l] = rgbToHsl(conv);
    const r1 = (n: number) => Math.round(n * 10) / 10;
    return `${r1(h)}${deg ?? ''}${sep}${r1(s * 100)}%${sep}${r1(l * 100)}%`;
  }
  if (pb || pc || deg) return null;
  if (![x, y, z].every((n) => n >= 0 && n <= 255)) return null;
  // `0 0 0` 처럼 공백으로 나뉜 0 셋은 그림자 오프셋일 수도 있어 건너뛴다
  if (!commas && x === 0 && y === 0 && z === 0) return null;
  const conv = ctx.transformer.color({ r: x / 255, g: y / 255, b: z / 255, a: 1 }, role);
  return [conv.r, conv.g, conv.b].map((n) => Math.round(n * 255)).join(sep);
}

/**
 * 사용자 정의 속성 정의(`--x: 값`)에서 역할별 파생 변수를 만든다.
 * 값에 색·var()·채널 튜플이 없으면 null.
 */
export function rewriteCustomProperty(
  name: string,
  value: string,
  ctx: RewriteContext,
): Array<[string, string]> | null {
  if (name.startsWith('--dusk-')) return null;
  const v = value.trim();
  if (CSS_WIDE.has(v.toLowerCase())) return ROLES.map((r) => [derivedVar(name, r), v]);
  const out: Array<[string, string]> = [];
  for (const role of ROLES) {
    const conv = rewriteTuple(v, role, ctx) ?? (mayHoldColor(v) ? rewriteValue(v, role, ctx) : null);
    if (conv === null) return null;
    out.push([derivedVar(name, role), conv]);
  }
  return out;
}

/** 색이 들어 있을 수 없는 값(긴 문자열·JSON 등)을 빠르게 거른다 */
const mayHoldColor = (v: string) => v.length <= 400 && !v.startsWith('{') && !v.startsWith('[');

/** scrollbar-color: <thumb> <track> */
export function rewriteScrollbarColor(value: string, ctx: RewriteContext): string | null {
  const parts = splitTopLevelSpaces(value);
  if (parts.length !== 2) return null;
  const thumb = rewriteValue(parts[0], 'bd', ctx);
  const track = rewriteValue(parts[1], 'bg', ctx);
  if (thumb === null && track === null) return null;
  return `${thumb ?? parts[0]} ${track ?? parts[1]}`;
}

function splitTopLevelSpaces(s: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = '';
  for (const ch of s.trim()) {
    if (ch === '(') depth++;
    else if (ch === ')') depth--;
    if (/\s/.test(ch) && depth === 0) {
      if (cur) out.push(cur);
      cur = '';
    } else cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}

/** 단일 색 값이면 파싱 가능 여부 (인라인 속성 등에서 사용) */
export const isPlainColor = (v: string) => parseColor(v) !== null;
