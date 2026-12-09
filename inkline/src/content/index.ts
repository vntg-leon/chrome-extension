// content script 진입점. 상주하지 않고, 단축키·아이콘을 누를 때마다 background 가
// 이 파일을 현재 탭에 다시 실행한다 (activeTab). 첫 실행에 인스턴스를 만들고, 이후 실행은 켜기/끄기만.
// 같은 확장의 content script 는 같은 isolated world 를 쓰므로 전역 변수가 실행 사이에 남는다.
import { Inkline } from './app';

declare global {
  var __inkline: Inkline | undefined;
}

// 확장을 다시 불러오면(개발 중) 옛 코드의 인스턴스가 남아 있다: 걷어 내고 새로 만든다
if (globalThis.__inkline && globalThis.__inkline.build !== __INKLINE_BUILD__) {
  globalThis.__inkline.destroy();
  globalThis.__inkline = undefined;
}
(globalThis.__inkline ??= new Inkline(__INKLINE_BUILD__)).toggle();
