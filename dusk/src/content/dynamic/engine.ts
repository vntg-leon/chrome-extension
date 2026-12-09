import { createColorTransformer, type ColorTransformer } from '../../color/transform';
import type { Theme } from '../../shared/settings';
import type { Engine } from '../engine';
import { generateRules, wrapImport, type GenerateEnv } from './generate';
import { clearInline, INLINE_ATTRIBUTES, INLINE_CSS, INLINE_SELECTOR, processInline } from './inline';
import { RemoteSheets } from './remote';

/** 우리가 넣은 <style> 표시 */
const OURS = 'data-dusk-style';
const OWNER_SELECTOR = 'style, link[rel~="stylesheet" i]';
const OWNER_ATTRIBUTES = ['media', 'disabled', 'rel', 'href'];
/** 페이지가 우리 요소를 계속 지우면 무한 반복하지 않도록 다시 넣는 횟수 제한 */
const MAX_RESTORE = 30;

type Owner = HTMLStyleElement | HTMLLinkElement | SVGStyleElement;
type Root = Document | ShadowRoot;

interface RootState {
  root: Root;
  base: HTMLStyleElement;
  overrides: Map<Owner, HTMLStyleElement>;
  adopted: CSSStyleSheet | null;
  observer: MutationObserver;
}

const isOwner = (n: Node): n is Owner =>
  n instanceof HTMLStyleElement || n instanceof SVGStyleElement || n instanceof HTMLLinkElement;
const isOurs = (el: Element) => el.hasAttribute(OURS);

// ── 엔진을 다시 만들어도 남기는 것 (끄고 다시 켜기를 빠르게) ─────────────
// content script 는 페이지마다 하나라서 페이지가 살아 있는 동안만 남는다.

interface ThemeCache {
  key: string;
  transformer: ColorTransformer;
  /** 규칙 객체별 변환 결과 */
  rules: WeakMap<CSSRule, string>;
  /** 교차 출처 CSS 주소별 변환 결과 */
  remoteText: Map<string, string>;
}
/** 마지막 테마 하나만 둔다 (밝기 슬라이더를 끌 때마다 쌓이지 않게) */
let themeCache: ThemeCache | null = null;

function cacheFor(theme: Theme): ThemeCache {
  const key = JSON.stringify(theme);
  if (themeCache?.key !== key) {
    themeCache = { key, transformer: createColorTransformer(theme), rules: new WeakMap(), remoteText: new Map() };
  }
  return themeCache;
}

/** 교차 출처 CSS 는 한 번만 받아 파싱한다. 규칙 객체가 같아야 위 캐시가 맞는다 */
const remote = new RemoteSheets();

/** 페이지가 받기 시작한 교차 출처 CSS 를 우리도 같이 받기 시작한다 (다 받은 뒤 받으면 그만큼 늦다).
 *  crossorigin 속성이 있으면 CORS 로 읽을 수 있을 수 있어 받지 않는다 */
function prefetch(link: HTMLLinkElement): void {
  if (link.hasAttribute('crossorigin')) return;
  try {
    const url = new URL(link.href);
    if ((url.protocol === 'http:' || url.protocol === 'https:') && url.origin !== window.origin) remote.get(url.href, () => {});
  } catch {
    /* 잘못된 주소 */
  }
}

/**
 * 덮개: 켜는 순간부터 변환이 끝날 때까지 페이지를 기본 배경·글자색으로 덮는다 (깜빡임 방지 CSS 와 같은 모양).
 * 큰 사이트는 변환에 1초 넘게 걸려 그동안 흰 화면이 그대로 보였다. 컨트롤러가 <html data-dusk="on"> 을
 * 붙이는 순간(변환 완료) 효력이 없어진다.
 */
function coverCss(t: ColorTransformer): string {
  const border = t.css('#d0d7de', 'bd') ?? t.background;
  const on = 'html:not([data-dusk="on"])';
  return (
    `${on}{background-color:${t.background}!important;color-scheme:dark!important}\n` +
    `${on} body,${on} body :not(iframe,img,video,canvas,svg,svg *){background-color:${t.background}!important;border-color:${border}!important;color:${t.text}!important}`
  );
}

/** 같은 출처 @import 가 아직 받아지지 않았는지 (교차 출처는 cssRules 가 예외라 따로 처리된다) */
function hasPendingImport(sheet: CSSStyleSheet): boolean {
  try {
    for (const rule of Array.from(sheet.cssRules)) {
      if (!(rule instanceof CSSImportRule)) break; // @import 는 맨 앞에만 온다
      const child = rule.styleSheet;
      if (!child) return true;
      try {
        if (child.cssRules.length === 0) return true;
      } catch {
        /* 교차 출처 */
      }
    }
  } catch {
    /* 교차 출처 시트 */
  }
  return false;
}

/**
 * 동적 모드: 페이지의 모든 스타일시트·인라인 스타일·shadow root 를 따라가며
 * 색 선언만 다크 색으로 바꾼 덮어쓰기 스타일을 유지한다.
 */
export class DynamicEngine implements Engine {
  private transformer: ColorTransformer;
  private env: GenerateEnv;
  private remoteText: Map<string, string>;
  private roots = new Map<Root, RootState>();
  private remote = remote;
  private cover: HTMLStyleElement | null = null;
  /** 덮개를 그린 뒤 첫 변환을 시작하기 전 */
  private starting = false;
  private remoteVisiting = new Set<string>();
  private loading = new Set<Owner>();
  private loadListened = new WeakSet<Owner>();
  /** load 가 이미 온 요소 (빈 @import 파일을 계속 '받는 중'으로 보지 않게) */
  private loadFired = new WeakSet<Owner>();
  private restoreCount = new WeakMap<Element, number>();
  private dirtyAdopted = new Set<RootState>();
  private flushQueued = false;
  /** 지금 생성 중인 대상 (교차 출처 CSS 가 도착하면 다시 처리할 대상) */
  private current: Owner | RootState | null = null;
  private running = false;
  private unlisten: Array<() => void> = [];

  constructor(theme: Theme) {
    const cache = cacheFor(theme);
    this.transformer = cache.transformer;
    this.remoteText = cache.remoteText;
    this.env = this.makeEnv(cache.rules);
  }

  get sheetCount(): number {
    let n = 0;
    for (const s of this.roots.values()) n += s.overrides.size + (s.adopted ? 1 : 0);
    return n;
  }

  start(): void {
    this.running = true;
    this.listen('dusk:cssom', (e) => {
      const target = e.composedPath()[0];
      if (target instanceof Node && isOwner(target)) {
        const state = this.stateFor(target);
        if (state) this.processOwner(target, state);
      } else {
        // 생성자 스타일시트(adoptedStyleSheets)가 바뀜: 어느 root 것인지 몰라 전부 다시
        for (const state of this.roots.values()) this.markAdopted(state);
      }
    });
    this.listen('dusk:adopted', (e) => {
      const target = e.composedPath()[0];
      const state = target instanceof Document || target instanceof ShadowRoot ? this.roots.get(target) : undefined;
      if (state) this.markAdopted(state);
      else if (target instanceof ShadowRoot) this.attachRoot(target);
    });
    this.listen('dusk:shadow', (e) => {
      const host = e.composedPath()[0];
      if (host instanceof Element && host.shadowRoot) this.attachRoot(host.shadowRoot);
    });
    this.showCover();
    // 첫 변환은 무거워(큰 사이트 1초+) 같은 작업 안에서 하면 덮개도 그려지지 않는다. 한 프레임 뒤에 시작한다
    this.starting = true;
    let begun = false;
    const begin = () => {
      if (begun) return;
      begun = true;
      this.starting = false;
      this.attachRoot(document);
    };
    requestAnimationFrame(() => setTimeout(begin));
    setTimeout(begin, 50); // 숨은 탭은 requestAnimationFrame 이 오지 않는다
  }

  update(theme: Theme): void {
    const cache = cacheFor(theme);
    this.transformer = cache.transformer;
    this.remoteText = cache.remoteText;
    this.env = this.makeEnv(cache.rules);
    if (this.cover) this.cover.textContent = coverCss(this.transformer);
    for (const state of this.roots.values()) {
      state.base.textContent = this.baseCss(state.root);
      this.scan(state, state.root);
      this.markAdopted(state);
    }
  }

  stop(): void {
    this.running = false;
    this.starting = false;
    this.cover?.remove();
    this.cover = null;
    this.unlisten.splice(0).forEach((fn) => fn());
    for (const state of this.roots.values()) {
      state.observer.disconnect();
      state.base.remove();
      state.overrides.forEach((ov) => ov.remove());
      if (state.adopted) {
        const list = state.root.adoptedStyleSheets;
        if (list.includes(state.adopted)) state.root.adoptedStyleSheets = list.filter((s) => s !== state.adopted);
      }
      clearInline(state.root);
    }
    this.roots.clear();
    this.loading.clear();
  }

  suspend<T>(fn: () => T): T {
    const styles: HTMLStyleElement[] = this.cover ? [this.cover] : [];
    const sheets: CSSStyleSheet[] = [];
    for (const s of this.roots.values()) {
      styles.push(s.base, ...s.overrides.values());
      if (s.adopted) sheets.push(s.adopted);
    }
    const before = styles.map((el) => el.disabled);
    styles.forEach((el) => (el.disabled = true));
    sheets.forEach((sh) => (sh.disabled = true));
    try {
      return fn();
    } finally {
      styles.forEach((el, i) => (el.disabled = before[i]));
      sheets.forEach((sh) => (sh.disabled = false));
    }
  }

  async settled(timeoutMs: number): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while ((this.starting || this.loading.size > 0 || this.remote.pending > 0) && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 30));
      for (const link of this.loading) if (!link.isConnected) this.loading.delete(link);
    }
  }

  // ── root(문서·shadow root) ────────────────────────────────

  private attachRoot(root: Root): void {
    if (!this.running || this.roots.has(root)) return;
    const base = document.createElement('style');
    base.setAttribute(OURS, 'base');
    base.textContent = this.baseCss(root);
    const state: RootState = {
      root,
      base,
      overrides: new Map(),
      adopted: null,
      observer: new MutationObserver((records) => this.onMutations(state, records)),
    };
    this.roots.set(root, state);
    this.insertBase(state);
    state.observer.observe(root, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: [...INLINE_ATTRIBUTES, ...OWNER_ATTRIBUTES],
    });
    this.scan(state, root);
    if (root.adoptedStyleSheets.length) this.markAdopted(state);
  }

  private showCover(): void {
    this.cover = document.createElement('style');
    this.cover.setAttribute(OURS, 'cover');
    this.cover.textContent = coverCss(this.transformer);
    document.documentElement.append(this.cover);
  }

  private insertBase(state: RootState): void {
    // 기본 스타일은 페이지 스타일보다 앞에 둔다 (페이지 규칙이 이기는 '기본값' 역할)
    const parent = state.root instanceof Document ? (state.root.head ?? state.root.documentElement) : state.root;
    if (parent && parent.firstChild !== state.base) parent.prepend(state.base);
  }

  private baseCss(root: Root): string {
    const t = this.transformer;
    const doc =
      root instanceof Document
        ? `@layer dusk-base{html{background-color:${t.background};color:${t.text};color-scheme:dark!important}}\n`
        : '';
    return doc + INLINE_CSS;
  }

  private stateFor(node: Node): RootState | undefined {
    return this.roots.get(node.getRootNode() as Root);
  }

  private scan(state: RootState, node: ParentNode): void {
    if (node instanceof Element) {
      if (isOwner(node)) this.processOwner(node, state);
      if (node.matches(INLINE_SELECTOR)) processInline(node, this.env.ctx);
    }
    if (!node.firstChild) return;
    node.querySelectorAll<Owner>(OWNER_SELECTOR).forEach((el) => this.processOwner(el, state));
    node.querySelectorAll(INLINE_SELECTOR).forEach((el) => processInline(el, this.env.ctx));
    this.scanShadows(node);
  }

  private scanShadows(node: ParentNode): void {
    // shadow root 는 대부분 사용자 정의 요소(이름에 '-')에 붙는다. 나머지는 MAIN world 훅이 알려 준다
    if (node instanceof Element && node.shadowRoot) this.attachRoot(node.shadowRoot);
    const walker = document.createTreeWalker(node as Node, NodeFilter.SHOW_ELEMENT, {
      acceptNode: (n) =>
        (n as Element).localName.includes('-') && (n as Element).shadowRoot ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP,
    });
    for (let n = walker.nextNode(); n; n = walker.nextNode()) this.attachRoot((n as Element).shadowRoot!);
  }

  // ── 스타일시트 ────────────────────────────────────────────

  private processOwner(el: Owner, state: RootState): void {
    if (!this.running || isOurs(el)) return;
    // <link> 는 파일이, <style> 은 안의 @import 가 다 받아지면 load 가 온다 → 그때 다시 처리
    if (!this.loadListened.has(el)) {
      this.loadListened.add(el);
      const done = () => {
        this.loadFired.add(el);
        this.loading.delete(el);
        const st = this.stateFor(el);
        if (st) this.processOwner(el, st);
      };
      el.addEventListener('load', done);
      el.addEventListener('error', done);
    }
    if (el instanceof HTMLLinkElement) {
      if (!/\bstylesheet\b/i.test(el.rel) || !el.isConnected) {
        this.removeOverride(state, el);
        return;
      }
      if (!el.sheet) {
        if (el.href) {
          this.loading.add(el);
          prefetch(el);
        }
        return;
      }
    }
    const sheet = el.sheet as CSSStyleSheet | null;
    if (!sheet) {
      this.removeOverride(state, el);
      return;
    }
    if (!this.loadFired.has(el) && hasPendingImport(sheet)) this.loading.add(el);
    else this.loading.delete(el);
    this.current = el;
    let text: string | null;
    try {
      text = generateRules(sheet.cssRules, this.env, sheet.href ?? document.baseURI);
    } catch {
      text = sheet.href ? this.crossOrigin(sheet.href) : '';
    } finally {
      this.current = null;
    }
    this.writeOverride(state, el, text ?? '', sheet);
  }

  private writeOverride(state: RootState, owner: Owner, text: string, sheet: CSSStyleSheet): void {
    let ov = state.overrides.get(owner);
    if (!text || !owner.parentNode) {
      if (ov) {
        ov.remove();
        state.overrides.delete(owner);
      }
      return;
    }
    if (!ov) {
      ov = document.createElement('style');
      ov.setAttribute(OURS, 'override');
      state.overrides.set(owner, ov);
    }
    if (ov.textContent !== text) ov.textContent = text;
    const media = owner.getAttribute('media');
    if (media) ov.setAttribute('media', media);
    else ov.removeAttribute('media');
    if (owner.nextSibling !== ov) owner.after(ov);
    ov.disabled = sheet.disabled;
  }

  private removeOverride(state: RootState, owner: Owner): void {
    const ov = state.overrides.get(owner);
    if (ov) {
      ov.remove();
      state.overrides.delete(owner);
    }
    this.loading.delete(owner);
  }

  /** 교차 출처 CSS: 준비됐으면 덮어쓰기 텍스트, 아니면 가져오기를 걸고 null */
  private crossOrigin(href: string): string | null {
    const target = this.current;
    const entry = this.remote.get(href, () => this.requeue(target));
    if (entry.state !== 'done' || !entry.sheet) return null;
    const cached = this.remoteText.get(href);
    if (cached !== undefined) return cached;
    if (this.remoteVisiting.has(href)) return '';
    this.remoteVisiting.add(href);
    let complete = true;
    let text = '';
    for (const imp of entry.imports) {
      const inner = this.crossOrigin(imp.href);
      if (inner === null) complete = false;
      text += wrapImport(inner ?? '', imp.condition);
    }
    text += generateRules(entry.sheet.cssRules, this.env, href);
    this.remoteVisiting.delete(href);
    if (complete) this.remoteText.set(href, text);
    return text;
  }

  private requeue(target: Owner | RootState | null): void {
    if (!this.running || !target) return;
    if ('root' in target) this.markAdopted(target);
    else if (target.isConnected) {
      const state = this.stateFor(target);
      if (state) this.processOwner(target, state);
    }
  }

  // ── adoptedStyleSheets ───────────────────────────────────

  private markAdopted(state: RootState): void {
    this.dirtyAdopted.add(state);
    if (this.flushQueued) return;
    this.flushQueued = true;
    queueMicrotask(() => {
      this.flushQueued = false;
      const dirty = [...this.dirtyAdopted];
      this.dirtyAdopted.clear();
      dirty.forEach((s) => this.processAdopted(s));
    });
  }

  private processAdopted(state: RootState): void {
    if (!this.running || !this.roots.has(state.root)) return;
    const { root } = state;
    const list = root.adoptedStyleSheets;
    const pageSheets = list.filter((s) => s !== state.adopted);
    let text = '';
    this.current = state;
    for (const sheet of pageSheets) {
      try {
        text += generateRules(sheet.cssRules, this.env, sheet.href ?? document.baseURI);
      } catch {
        /* 읽을 수 없는 시트는 건너뛴다 */
      }
    }
    this.current = null;
    if (!text) {
      if (state.adopted && list.includes(state.adopted)) root.adoptedStyleSheets = pageSheets;
      return;
    }
    state.adopted ??= new CSSStyleSheet();
    state.adopted.replaceSync(text);
    if (list[list.length - 1] !== state.adopted) root.adoptedStyleSheets = [...pageSheets, state.adopted];
  }

  // ── 변이 감시 ─────────────────────────────────────────────

  private onMutations(state: RootState, records: MutationRecord[]): void {
    if (!this.running) return;
    if (!chrome.runtime?.id) {
      // 확장이 다시 로드되어 이 content script 는 고아가 됐다: 흔적을 지우고 물러난다
      this.stop();
      return;
    }
    const owners = new Set<Owner>();
    const inline = new Set<Element>();
    const subtrees = new Set<Element>();
    for (const r of records) {
      if (r.type === 'attributes') {
        const el = r.target as Element;
        if (isOwner(el) && OWNER_ATTRIBUTES.includes(r.attributeName!)) owners.add(el);
        else if (!isOurs(el)) inline.add(el);
        continue;
      }
      const parent = r.type === 'characterData' ? r.target.parentNode : r.target;
      if (parent && isOwner(parent) && !isOurs(parent as Element)) owners.add(parent as Owner);
      if (r.type !== 'childList') continue;
      r.addedNodes.forEach((n) => {
        if (n instanceof Element && !isOurs(n)) subtrees.add(n);
      });
      r.removedNodes.forEach((n) => {
        if (!(n instanceof Element)) return;
        if (isOurs(n)) this.restore(state, n);
        else if (isOwner(n)) this.removeOverride(state, n);
        else if (n.firstElementChild) n.querySelectorAll<Owner>(OWNER_SELECTOR).forEach((o) => this.removeOverride(state, o));
      });
    }
    for (const el of subtrees) if (el.isConnected) this.scan(state, el);
    for (const el of owners) if (el.isConnected) this.processOwner(el, state);
    for (const el of inline) if (el.isConnected) processInline(el, this.env.ctx);
  }

  /** 페이지가 우리 <style> 을 지웠을 때 (예: SPA 가 head 를 다시 그림) */
  private restore(state: RootState, el: Element): void {
    const n = (this.restoreCount.get(el) ?? 0) + 1;
    this.restoreCount.set(el, n);
    if (n > MAX_RESTORE) return;
    if (el === state.base) {
      this.insertBase(state);
      return;
    }
    for (const [owner, ov] of state.overrides) {
      if (ov === el) {
        if (owner.isConnected) owner.after(ov);
        else state.overrides.delete(owner);
        return;
      }
    }
  }

  private makeEnv(cache: WeakMap<CSSRule, string>): GenerateEnv {
    return {
      ctx: { transformer: this.transformer },
      cache,
      crossOrigin: (href) => this.crossOrigin(href),
    };
  }

  private listen(type: string, fn: (e: Event) => void): void {
    document.addEventListener(type, fn, true);
    this.unlisten.push(() => document.removeEventListener(type, fn, true));
  }
}
