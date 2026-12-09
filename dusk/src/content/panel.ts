// 설정 화면을 페이지 오른쪽 위에 띄운다. 확장 페이지(popup/index.html)를 iframe 으로 넣는다.
// - 팝업은 새 창이라 새 창이 느린 PC 에서 10초 넘게 걸리고, Chrome 사이드 패널은 페이지 폭을 줄인다
// - iframe 안 화면은 확장 프로세스에서 돌아 페이지가 바빠도 따로 움직인다. 지금 화면 코드를 그대로 쓴다
// - 닫힌 shadow root 안에 두어 페이지 CSS·스크립트가 건드리지 못한다. 색은 shadow 안에만 둔다
//   (동적 모드가 페이지 요소의 인라인 색을 바꾸므로 바깥 요소에는 위치·크기만)
import { PANEL_CLOSE_MESSAGE, type PanelEvent } from '../shared/messages';

const TAG = 'dusk-panel';
const MARGIN = 8;
const WIDTH = 340;
/** 내용 높이를 받기 전 처음 높이 */
const INITIAL_HEIGHT = 600;

const CSS = `
:host { all: initial; }
.frame {
  width: 100%; height: 100%; overflow: hidden; border-radius: 12px; background: #141518;
  box-shadow: 0 12px 40px rgba(0,0,0,.45), 0 0 0 1px rgba(255,255,255,.1);
}
iframe { display: block; width: 100%; height: 100%; border: 0; background: transparent; color-scheme: dark; }
`;

export class PanelOverlay {
  private host: HTMLElement | null = null;
  private iframe: HTMLIFrameElement | null = null;
  /** 설정 화면(확장 페이지)의 origin. 확장을 다시 불러오면 chrome.runtime 을 못 쓰므로 열 때 적어 둔다 */
  private origin = '';
  private height = INITIAL_HEIGHT;

  /** filterOn: 필터 모드로 페이지를 반전 중인지. getComputedStyle 로 재면 무거운 페이지에서 스타일 계산을 기다린다 */
  constructor(private readonly filterOn: () => boolean) {}

  get isOpen(): boolean {
    return !!this.host?.isConnected;
  }

  /** 열려 있으면 닫고, 닫혀 있으면 연다. 연 상태를 돌려준다 */
  toggle(tabId: number): boolean {
    if (this.isOpen) this.close();
    else this.open(tabId);
    return this.isOpen;
  }

  close(): void {
    if (!this.host) return;
    this.host.remove();
    this.host = null;
    this.iframe = null;
    removeEventListener('message', this.onMessage);
    removeEventListener('pointerdown', this.onOutside, true);
    removeEventListener('keydown', this.onKey, true);
    removeEventListener('resize', this.onResize);
  }

  handle(e: PanelEvent): void {
    if (e.event === 'close') this.close();
    else if (e.event === 'size' && e.height > 0) {
      this.height = e.height;
      this.layout();
    }
  }

  /** 테마가 바뀐 뒤 (필터 모드를 켜고 끄면 패널도 다시 반전해야 한다) */
  sync(): void {
    this.layout();
  }

  private open(tabId: number): void {
    this.close();
    const host = document.createElement(TAG);
    const root = host.attachShadow({ mode: 'closed' });
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(CSS); // <style> 대신 constructable stylesheet: 페이지 CSP 와 무관
    root.adoptedStyleSheets = [sheet];
    const frame = document.createElement('div');
    frame.className = 'frame';
    const iframe = document.createElement('iframe');
    iframe.title = 'Dusk 설정';
    iframe.src = chrome.runtime.getURL(`popup/index.html?tab=${tabId}&overlay=1`);
    this.origin = new URL(iframe.src).origin;
    // 열자마자 Esc·Tab 이 설정 화면으로 가게
    iframe.addEventListener('load', () => iframe.focus(), { once: true });
    frame.append(iframe);
    root.append(frame);
    this.host = host;
    this.iframe = iframe;
    this.layout();
    document.documentElement.append(host);
    addEventListener('message', this.onMessage);
    addEventListener('pointerdown', this.onOutside, true);
    addEventListener('keydown', this.onKey, true);
    addEventListener('resize', this.onResize);
  }

  private layout(): void {
    const host = this.host;
    if (!host) return;
    // 필터 모드는 <html> 전체를 반전한다. 패널은 한 번 더 반전해 원래 색으로 (이미지와 같은 방식)
    const inverted = this.filterOn();
    const props: Record<string, string> = {
      display: 'block',
      position: 'fixed',
      top: `${MARGIN}px`,
      right: `${MARGIN}px`,
      width: `${WIDTH}px`,
      height: `${Math.max(120, Math.min(this.height, innerHeight - MARGIN * 2))}px`,
      'z-index': '2147483647',
      filter: inverted ? 'invert(1) hue-rotate(180deg)' : 'none',
    };
    // 페이지 CSS 가 건드리지 못하게 모두 초기화한 뒤 필요한 것만 !important 로
    host.style.setProperty('all', 'initial', 'important');
    for (const [k, v] of Object.entries(props)) host.style.setProperty(k, v, 'important');
  }

  /** 패널 밖(페이지)을 누르면 닫는다. 패널 안 클릭은 iframe 이 받아 여기로 오지 않는다. 클릭은 페이지에도 그대로 간다 */
  private readonly onOutside = (e: PointerEvent): void => {
    if (e.target !== this.host) this.close();
  };

  /** 페이지에 초점이 있을 때 Esc. 패널 안의 Esc 는 설정 화면이 알려 온다 */
  private readonly onKey = (e: KeyboardEvent): void => {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopImmediatePropagation();
    this.close();
  };

  private readonly onResize = (): void => this.layout();

  /** 확장을 다시 불러온 뒤 옛 설정 화면이 닫기를 누름 (chrome API 가 끊겨 postMessage 로 온다).
   *  보낸 쪽이 우리 확장 페이지일 때만 (origin 은 페이지가 꾸밀 수 없다).
   *  e.source === iframe.contentWindow 는 Chrome 에서 확장 iframe 이면 늘 false 라 쓰지 않는다 */
  private readonly onMessage = (e: MessageEvent): void => {
    if (e.data === PANEL_CLOSE_MESSAGE && this.iframe && e.origin === this.origin) this.close();
  };
}
