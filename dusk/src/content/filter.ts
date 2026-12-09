import type { Theme } from '../shared/settings';
import type { Engine } from './engine';

/**
 * 필터 모드: <html> 전체를 반전하고 이미지·영상처럼 원래 색이어야 하는 것은 한 번 더 반전한다.
 * CSS 를 해석하지 않아 어떤 사이트에서도 빠르고 일정하게 동작하지만, CSS 배경 이미지는 반전된 채로 남는다.
 *
 * 반전 + hue-rotate(180deg) 는 밝기만 뒤집고 색조는 거의 유지한다.
 * contrast(0.86) 으로 흰색이 순수 검정이 아닌 #121212 근처가 되게 한다. 다시 반전한 미디어도
 * 같은 contrast 를 지나므로 살짝 어두워질 뿐 잘리지 않는다.
 */
const INVERT = 'invert(1) hue-rotate(180deg)';
const MEDIA = 'img, video, canvas, embed, object, iframe, frame, svg image, [style*="url("]';
// 전체 화면·모달 dialog·popover 는 top layer 에 그려져 <html> 의 필터를 받지 않는다 → 따로 반전
const TOP_LAYER = ':fullscreen, :modal, :popover-open';

export function filterCss(theme: Theme): string {
  const adjust = [
    'contrast(0.86)',
    theme.brightness !== 100 && `brightness(${theme.brightness / 100})`,
    theme.contrast !== 100 && `contrast(${theme.contrast / 100})`,
    theme.sepia > 0 && `sepia(${theme.sepia / 100})`,
    theme.grayscale > 0 && `grayscale(${theme.grayscale / 100})`,
  ]
    .filter(Boolean)
    .join(' ');
  return `@layer dusk-base{html{background-color:#fff;color:#000}}
html{filter:${INVERT} ${adjust}!important;color-scheme:light!important}
:is(${TOP_LAYER}){filter:${INVERT} ${adjust}!important}
:is(${MEDIA}):not(:is(${TOP_LAYER})):not(:is(${MEDIA}) *){filter:${INVERT}!important}
:is(${MEDIA}):is(${TOP_LAYER}){filter:none!important}`;
}

export class FilterEngine implements Engine {
  private style: HTMLStyleElement | null = null;

  constructor(private theme: Theme) {}

  get sheetCount(): number {
    return this.style ? 1 : 0;
  }

  start(): void {
    this.style = document.createElement('style');
    this.style.setAttribute('data-dusk-style', 'filter');
    this.style.textContent = filterCss(this.theme);
    (document.head ?? document.documentElement).append(this.style);
    // 우리 스타일이 끝에 남도록 head 가 생기거나 페이지가 스타일을 더하면 맨 뒤로 옮긴다
    this.keepLast();
  }

  update(theme: Theme): void {
    this.theme = theme;
    if (this.style) this.style.textContent = filterCss(theme);
  }

  stop(): void {
    this.observer?.disconnect();
    this.style?.remove();
    this.style = null;
  }

  suspend<T>(fn: () => T): T {
    if (!this.style) return fn();
    this.style.disabled = true;
    try {
      return fn();
    } finally {
      this.style.disabled = false;
    }
  }

  async settled(): Promise<void> {}

  private observer: MutationObserver | null = null;

  private keepLast(): void {
    this.observer = new MutationObserver(() => {
      const el = this.style;
      if (!el) return;
      const parent = document.head ?? document.documentElement;
      if (el.parentNode !== parent || el.nextElementSibling) parent.append(el);
    });
    this.observer.observe(document.documentElement, { childList: true, subtree: false });
    if (document.head) this.observer.observe(document.head, { childList: true });
    else {
      const once = new MutationObserver(() => {
        if (!document.head) return;
        once.disconnect();
        this.observer?.observe(document.head, { childList: true });
      });
      once.observe(document.documentElement, { childList: true });
    }
  }
}
