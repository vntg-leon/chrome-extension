/** 확장 안에서 주고받는 메시지 */

/** content → background: 교차 출처 CSS 를 대신 가져오기 */
export interface FetchCssRequest {
  type: 'dusk:fetch-css';
  url: string;
}
export type FetchCssResponse = { ok: true; text: string } | { ok: false; error: string };

/** 설정 화면(사이드 패널) → content: 이 탭(최상위 프레임)의 적용 상태 */
export interface StatusRequest {
  type: 'dusk:status';
}

export type PageState =
  | 'starting'
  | 'on'
  | 'dark-site' // 원래 어두운 사이트라 건너뜀
  | 'off';

export interface StatusResponse {
  state: PageState;
  mode: 'dynamic' | 'filter';
  host: string | null;
  /** 동적 모드에서 처리한 스타일시트 수 (진단용) */
  sheets: number;
}

/** background → content(최상위 프레임): 툴바 아이콘·단축키로 설정 화면을 페이지 위에 띄우거나 닫는다 */
export interface PanelRequest {
  type: 'dusk:panel';
  /** content script 는 자기 탭 id 를 모른다. 설정 화면이 이 탭을 보도록 넘긴다 */
  tabId: number;
}
export interface PanelResponse {
  open: boolean;
}

/** 설정 화면(iframe) → content: 닫기, 내용 높이. 확장 안 메시지라 페이지가 흉내 낼 수 없다 */
export type PanelEvent = { type: 'dusk:panel-event' } & ({ event: 'close' } | { event: 'size'; height: number });

/**
 * 설정 화면(iframe) → 페이지의 content script: 닫기. 확장을 다시 불러와 설정 화면의 chrome API 가 끊겼을 때만 쓴다.
 * window.postMessage 라 페이지도 같은 글자를 보낼 수 있지만, 받는 쪽은 보낸 창이 자기 iframe 인지 확인한다
 */
export const PANEL_CLOSE_MESSAGE = 'dusk:panel-close';

export type Message = FetchCssRequest | StatusRequest | PanelRequest | PanelEvent;
