import type { FetchCssRequest, FetchCssResponse } from '../../shared/messages';
import { extractImports } from './generate';

/**
 * 교차 출처 CSS: content script 에서는 cssRules 를 읽을 수 없어(SecurityError)
 * background 가 대신 받아 오고, 여기서 생성자 스타일시트로 파싱한다.
 */
export interface RemoteSheet {
  state: 'pending' | 'done' | 'failed';
  sheet?: CSSStyleSheet;
  imports: Array<{ href: string; condition: string }>;
}

const MAX_BYTES = 4 * 1024 * 1024;

export class RemoteSheets {
  private sheets = new Map<string, RemoteSheet>();
  private waiters = new Map<string, Set<() => void>>();
  private inflight = 0;
  private idle: Array<() => void> = [];

  get pending(): number {
    return this.inflight;
  }

  /** 준비된 시트를 돌려주고, 없으면 가져오기를 시작한다. 끝나면 onReady 를 부른다 */
  get(href: string, onReady: () => void): RemoteSheet {
    let entry = this.sheets.get(href);
    if (!entry) {
      entry = { state: 'pending', imports: [] };
      this.sheets.set(href, entry);
      this.load(href, entry);
    }
    if (entry.state === 'pending') {
      let set = this.waiters.get(href);
      if (!set) this.waiters.set(href, (set = new Set()));
      set.add(onReady);
    }
    return entry;
  }

  /** 진행 중인 가져오기가 모두 끝나면 resolve */
  settled(): Promise<void> {
    return this.inflight === 0 ? Promise.resolve() : new Promise((r) => this.idle.push(r));
  }

  private async load(href: string, entry: RemoteSheet) {
    this.inflight++;
    try {
      const req: FetchCssRequest = { type: 'dusk:fetch-css', url: href };
      const res = (await chrome.runtime.sendMessage(req)) as FetchCssResponse | undefined;
      if (!res?.ok || res.text.length > MAX_BYTES) throw new Error(res && !res.ok ? res.error : 'too large');
      const sheet = new CSSStyleSheet({ baseURL: href } as CSSStyleSheetInit);
      sheet.replaceSync(res.text); // @import 는 무시된다 → imports 로 따로
      entry.sheet = sheet;
      entry.imports = extractImports(res.text, href);
      entry.state = 'done';
    } catch {
      entry.state = 'failed';
    } finally {
      this.inflight--;
      const set = this.waiters.get(href);
      this.waiters.delete(href);
      set?.forEach((fn) => fn());
      if (this.inflight === 0) this.idle.splice(0).forEach((r) => r());
    }
  }
}
