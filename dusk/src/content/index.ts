import type { Message, PageState, PanelResponse, StatusResponse } from '../shared/messages';
import {
  decide,
  loadSettings,
  normalizeSettings,
  siteKeyFromUrl,
  STORAGE_KEY,
  themeFor,
  type Mode,
  type Settings,
} from '../shared/settings';
import { measureDarkness } from './detector';
import { DynamicEngine } from './dynamic/engine';
import type { Engine } from './engine';
import { FilterEngine } from './filter';
import { PanelOverlay } from './panel';

/**
 * <html data-dusk="…">
 * - 없음: 아직 준비 중. background 가 등록한 대체 CSS(fallback.css)가 화면을 어둡게 덮어 흰 화면 깜빡임을 막는다
 * - on:  테마 적용 완료 (대체 CSS 꺼짐)
 * - off: 적용하지 않음 (대체 CSS 꺼짐)
 */
const ATTR = 'data-dusk';
/** 사이트가 자기 테마를 바꿀 때 흔히 쓰는 속성 */
const THEME_ATTRS = ['class', 'style', 'data-theme', 'data-color-mode', 'data-bs-theme', 'data-mode', 'theme', 'dark'];

const prefersDark = () => matchMedia('(prefers-color-scheme: dark)').matches;

function domReady(): Promise<void> {
  return document.readyState === 'loading'
    ? new Promise((r) => document.addEventListener('DOMContentLoaded', () => r(), { once: true }))
    : Promise.resolve();
}

/** iframe 은 최상위 페이지의 사이트 설정을 따른다 */
function topSiteKey(): string | null {
  if (window === window.top) return siteKeyFromUrl(location.href);
  const origins = location.ancestorOrigins;
  if (origins?.length) return siteKeyFromUrl(origins[origins.length - 1]);
  try {
    return siteKeyFromUrl(window.top!.location.href);
  } catch {
    return null;
  }
}

class PageController {
  private settings: Settings | null = null;
  private engine: Engine | null = null;
  private mode: Mode | null = null;
  private state: PageState = 'starting';
  private darkSite = false;
  private readyToken = 0;
  private wantAttr: 'on' | 'off' | null = null;
  private measuring = false;
  private disposed = false;
  private detectArmed = false;
  private detectTimer = 0;
  private observers: MutationObserver[] = [];

  constructor(private readonly host: string | null) {
    const guard = new MutationObserver(() => {
      // 페이지가 <html> 속성을 다시 쓰며 우리 표시를 지우면 되살린다 (지우면 대체 CSS 가 다시 켜진다)
      const html = document.documentElement;
      if (!this.measuring && this.wantAttr && html.getAttribute(ATTR) !== this.wantAttr) html.setAttribute(ATTR, this.wantAttr);
    });
    guard.observe(document.documentElement, { attributes: true, attributeFilter: [ATTR] });
    this.observers.push(guard);
  }

  apply(settings: Settings): void {
    if (this.disposed) return;
    this.settings = settings;
    const decision = decide(settings, this.host, prefersDark());
    if (!decision.active) {
      this.teardown();
      this.state = 'off';
      this.setAttr('off');
      return;
    }
    const detect = settings.detectDarkSites && !decision.forced;
    if (detect) this.armDetection();
    if (detect && this.darkSite) {
      this.teardown();
      this.state = 'dark-site';
      this.setAttr('off');
      return;
    }
    const theme = themeFor(settings, this.host);
    if (this.engine && this.mode === theme.mode) {
      this.engine.update(theme);
    } else {
      this.teardown();
      this.engine = theme.mode === 'filter' ? new FilterEngine(theme) : new DynamicEngine(theme);
      this.mode = theme.mode;
      this.engine.start();
    }
    this.state = 'on';
    this.markReady();
  }

  /** 필터 모드로 <html> 을 반전하고 있는지 (설정 화면을 한 번 더 반전해야 한다) */
  get filterOn(): boolean {
    return this.state === 'on' && this.mode === 'filter';
  }

  status(): StatusResponse {
    return {
      state: this.state,
      mode: this.settings ? themeFor(this.settings, this.host).mode : 'dynamic',
      host: this.host,
      sheets: this.engine?.sheetCount ?? 0,
    };
  }

  /** 새 content script 가 들어왔을 때 (확장 재로드) 이전 것은 물러난다 */
  dispose(): void {
    this.disposed = true;
    this.teardown();
    this.observers.forEach((o) => o.disconnect());
    clearTimeout(this.detectTimer);
  }

  private teardown(): void {
    this.engine?.stop();
    this.engine = null;
    this.mode = null;
  }

  private setAttr(value: 'on' | 'off'): void {
    this.wantAttr = value;
    if (document.documentElement.getAttribute(ATTR) !== value) document.documentElement.setAttribute(ATTR, value);
  }

  /** DOMContentLoaded 와 불러오던 CSS 처리가 끝나면 대체 CSS 를 걷는다 */
  private markReady(): void {
    if (this.wantAttr === 'on') return;
    const token = ++this.readyToken;
    const finish = () => {
      if (token === this.readyToken && this.state === 'on') this.setAttr('on');
    };
    void domReady()
      .then(() => this.engine?.settled(1500))
      .then(finish);
    setTimeout(finish, 3000); // 안전장치: 무슨 일이 있어도 3초 뒤에는 걷는다
  }

  // ── 원래 어두운 사이트 감지 ─────────────────────────────────

  private armDetection(): void {
    if (this.detectArmed) return;
    this.detectArmed = true;
    void domReady().then(() => {
      this.detect();
      const watch = new MutationObserver(() => this.scheduleDetect());
      watch.observe(document.documentElement, { attributes: true, attributeFilter: THEME_ATTRS });
      if (document.body) watch.observe(document.body, { attributes: true, attributeFilter: THEME_ATTRS });
      this.observers.push(watch);
    });
    window.addEventListener('load', () => this.scheduleDetect(), { once: true });
  }

  private scheduleDetect(): void {
    clearTimeout(this.detectTimer);
    this.detectTimer = window.setTimeout(() => this.detect(), 250);
  }

  private detect(): void {
    const s = this.settings;
    if (!s || this.disposed) return;
    const decision = decide(s, this.host, prefersDark());
    if (!decision.active || decision.forced || !s.detectDarkSites) return;
    const measure = () => {
      const html = document.documentElement;
      const prev = html.getAttribute(ATTR);
      this.measuring = true;
      html.setAttribute(ATTR, 'off');
      try {
        return measureDarkness().dark;
      } finally {
        if (prev === null) html.removeAttribute(ATTR);
        else html.setAttribute(ATTR, prev);
        this.measuring = false;
      }
    };
    const dark = this.engine ? this.engine.suspend(measure) : measure();
    if (dark !== this.darkSite) {
      this.darkSite = dark;
      this.apply(s);
    }
  }
}

async function main(): Promise<void> {
  const html = document.documentElement;
  if (!html || !(html instanceof HTMLHtmlElement)) return; // XML·SVG 문서

  // 같은 페이지에 이전 버전(확장 재로드 전)의 content script 가 있으면 물러나게 한다
  document.dispatchEvent(new CustomEvent('dusk:takeover'));
  const controller = new PageController(topSiteKey());
  // 설정 화면(툴바 아이콘·단축키). background 가 최상위 프레임에만 보낸다
  const panel = new PanelOverlay(() => controller.filterOn);
  document.addEventListener(
    'dusk:takeover',
    () => {
      controller.dispose();
      panel.close();
    },
    { once: true },
  );

  chrome.runtime.onMessage.addListener((msg: Message, _sender, sendResponse) => {
    if (msg?.type === 'dusk:status') sendResponse(controller.status());
    else if (msg?.type === 'dusk:panel') sendResponse({ open: panel.toggle(msg.tabId) } satisfies PanelResponse);
    else if (msg?.type === 'dusk:panel-event') panel.handle(msg);
    return false;
  });

  let settings = await loadSettings();
  const apply = () => {
    controller.apply(settings);
    panel.sync();
  };
  apply();

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes[STORAGE_KEY]) return;
    settings = normalizeSettings(changes[STORAGE_KEY].newValue);
    apply();
  });
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', apply);
}

void main();
