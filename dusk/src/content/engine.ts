import type { Theme } from '../shared/settings';

/** 페이지에 다크 테마를 입히는 방식 (동적 / 필터) */
export interface Engine {
  start(): void;
  /** 테마(밝기 등)만 바뀜 */
  update(theme: Theme): void;
  /** 넣은 것을 모두 걷어 낸다 */
  stop(): void;
  /** 잠시 우리 스타일을 끄고 fn 을 실행한다 (원래 페이지 색을 재기 위해). 한 프레임 안에서 끝나 깜빡이지 않는다 */
  suspend<T>(fn: () => T): T;
  /** 불러오는 중인 스타일시트가 다 처리될 때까지 (최대 timeoutMs) */
  settled(timeoutMs: number): Promise<void>;
  readonly sheetCount: number;
}
