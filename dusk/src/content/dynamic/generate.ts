import {
  COLOR_PROPERTIES,
  COLOR_SHORTHANDS,
  rewriteCustomProperty,
  rewriteScrollbarColor,
  rewriteValue,
  type RewriteContext,
} from '../../color/value';

/**
 * 스타일시트 → 덮어쓰기 CSS 텍스트.
 * 원래 규칙과 같은 선택자·같은 @media/@layer 구조로, 색 관련 선언만 바꿔 다시 쓴다.
 * 덮어쓰기 스타일은 원래 스타일 바로 뒤에 넣으므로 같은 우선순위에서 뒤에 와서 이긴다.
 */
export interface GenerateEnv {
  ctx: RewriteContext;
  /** 규칙 객체별 결과 캐시 (테마가 바뀌면 새로 만든다) */
  cache: WeakMap<CSSRule, string>;
  /** 읽을 수 없는(교차 출처) 시트. 준비된 결과가 있으면 돌려주고 없으면 가져오기를 예약하고 null */
  crossOrigin(href: string): string | null;
}

/** 선언 블록에서 색 관련 선언만 바꿔 `prop:value;` 로 이어 붙인다 */
export function convertDeclarations(style: CSSStyleDeclaration, ctx: RewriteContext): string {
  let out = '';
  let hasPending = false;
  for (let i = 0; i < style.length; i++) {
    const prop = style[i];
    const value = style.getPropertyValue(prop);
    if (!value) {
      hasPending = true; // var() 가 든 shorthand 의 longhand
      continue;
    }
    const imp = style.getPropertyPriority(prop) ? ' !important' : '';
    if (prop.startsWith('--')) {
      const defs = rewriteCustomProperty(prop, value, ctx);
      if (defs) for (const [name, v] of defs) out += `${name}:${v}${imp};`;
      continue;
    }
    const role = COLOR_PROPERTIES[prop];
    if (role) {
      const conv = rewriteValue(value, role, ctx);
      if (conv !== null) out += `${prop}:${conv}${imp};`;
    } else if (prop === 'scrollbar-color') {
      const conv = rewriteScrollbarColor(value, ctx);
      if (conv !== null) out += `${prop}:${conv}${imp};`;
    }
  }
  if (hasPending) {
    for (const [shorthand, [role, longhand]] of Object.entries(COLOR_SHORTHANDS)) {
      if (style.getPropertyValue(longhand) !== '') continue;
      const value = style.getPropertyValue(shorthand);
      if (!value.includes('var(')) continue;
      const conv = rewriteValue(value, role, ctx);
      const imp = style.getPropertyPriority(shorthand) ? ' !important' : '';
      if (conv !== null) out += `${shorthand}:${conv}${imp};`;
    }
  }
  return out;
}

function groupHeader(rule: CSSRule): string | null {
  if (rule instanceof CSSMediaRule) return `@media ${rule.media.mediaText}`;
  if (rule instanceof CSSSupportsRule) return `@supports ${rule.conditionText}`;
  if (rule instanceof CSSLayerBlockRule) return `@layer ${rule.name}`;
  // @container, @scope, @starting-style 등: 원문에서 { 앞까지
  const text = rule.cssText;
  const brace = text.indexOf('{');
  return brace > 0 ? text.slice(0, brace).trim() : null;
}

function keyframes(rule: CSSKeyframesRule, env: GenerateEnv): string {
  // 같은 이름의 @keyframes 는 뒤의 것이 통째로 이기므로, 색이 바뀐 경우 전체를 다시 쓴다
  let changed = false;
  let body = '';
  for (const frame of Array.from(rule.cssRules) as CSSKeyframeRule[]) {
    const conv = convertDeclarations(frame.style, env.ctx);
    if (conv) changed = true;
    const overridden = new Set(conv.split(';').map((d) => d.slice(0, d.indexOf(':'))));
    let rest = '';
    for (let i = 0; i < frame.style.length; i++) {
      const p = frame.style[i];
      if (!overridden.has(p)) rest += `${p}:${frame.style.getPropertyValue(p)};`;
    }
    body += `${frame.keyText}{${rest}${conv}}`;
  }
  return changed ? `@keyframes ${CSS.escape(rule.name)}{${body}}` : '';
}

function importRule(rule: CSSImportRule, env: GenerateEnv, seen: Set<string>): string {
  const child = rule.styleSheet;
  if (!child) return '';
  const href = child.href ?? rule.href;
  let inner: string | null;
  if (seen.has(href)) return '';
  seen.add(href);
  try {
    inner = generateRules(child.cssRules, env, href, seen);
  } catch {
    inner = env.crossOrigin(new URL(href, document.baseURI).href);
  }
  seen.delete(href);
  if (!inner) return '';
  if (rule.layerName !== null && rule.layerName !== undefined) inner = `@layer ${rule.layerName}{${inner}}`;
  if (rule.supportsText) inner = `@supports ${rule.supportsText}{${inner}}`;
  const media = rule.media.mediaText;
  if (media && media !== 'all') inner = `@media ${media}{${inner}}`;
  return inner;
}

/** 규칙 목록 → 덮어쓰기 텍스트. baseUrl 은 url() 을 절대 경로로 풀 기준 */
export function generateRules(rules: CSSRuleList, env: GenerateEnv, baseUrl: string, seen = new Set<string>()): string {
  const ctx = env.ctx.baseUrl === baseUrl ? env.ctx : { ...env.ctx, baseUrl };
  const sub: GenerateEnv = ctx === env.ctx ? env : { ...env, ctx };
  let out = '';
  for (let i = 0; i < rules.length; i++) {
    const rule = rules[i];
    const cached = sub.cache.get(rule);
    if (cached !== undefined) {
      out += cached;
      continue;
    }
    let text = '';
    let cacheable = true;
    if (rule instanceof CSSStyleRule) {
      const decls = convertDeclarations(rule.style, ctx);
      const nested = rule.cssRules?.length ? generateRules(rule.cssRules, sub, baseUrl, seen) : '';
      if (rule.cssRules?.length) cacheable = false;
      if (decls || nested) text = `${rule.selectorText}{${decls}${nested}}`;
    } else if (rule instanceof CSSImportRule) {
      text = importRule(rule, sub, seen);
      cacheable = false;
    } else if (rule instanceof CSSKeyframesRule) {
      text = keyframes(rule, sub);
    } else if ('cssRules' in rule && (rule as CSSGroupingRule).cssRules) {
      const inner = generateRules((rule as CSSGroupingRule).cssRules, sub, baseUrl, seen);
      const header = inner ? groupHeader(rule) : null;
      if (header) text = `${header}{${inner}}`;
      cacheable = false; // 안쪽 규칙이 insertRule 로 바뀔 수 있다
    } else if ('style' in rule && !('selectorText' in rule)) {
      // CSSNestedDeclarations: 중첩 규칙 뒤의 맨 선언
      text = convertDeclarations((rule as CSSStyleRule).style, ctx);
    }
    if (cacheable) sub.cache.set(rule, text);
    out += text;
  }
  return out;
}

/** 가져온 CSS 텍스트의 @import 문 (replaceSync 는 @import 를 무시하므로 따로 처리) */
export function extractImports(cssText: string, baseUrl: string): Array<{ href: string; condition: string }> {
  const out: Array<{ href: string; condition: string }> = [];
  const re = /@import\s+(?:url\(\s*)?(['"]?)([^'")\s;]+)\1\s*\)?\s*([^;]*);/gi;
  const head = cssText.slice(0, 20000).replace(/\/\*[\s\S]*?\*\//g, '');
  let m: RegExpExecArray | null;
  while ((m = re.exec(head))) {
    try {
      out.push({ href: new URL(m[2], baseUrl).href, condition: m[3].trim() });
    } catch {
      /* 잘못된 주소는 건너뛴다 */
    }
  }
  return out;
}

/** @import 조건(`screen`, `layer(x)`, `supports(...)`)으로 감싸기 */
export function wrapImport(inner: string, condition: string): string {
  if (!inner || !condition) return inner;
  let rest = condition;
  let out = inner;
  const layer = /^layer(?:\(([^)]*)\))?\s*/i.exec(rest);
  if (layer) {
    out = `@layer ${layer[1] ?? ''}{${out}}`;
    rest = rest.slice(layer[0].length);
  }
  const supports = /^supports\((.*?)\)\s*/i.exec(rest);
  if (supports) {
    out = `@supports (${supports[1]}){${out}}`;
    rest = rest.slice(supports[0].length);
  }
  rest = rest.trim();
  return rest && rest !== 'all' ? `@media ${rest}{${out}}` : out;
}
