# 아키텍처

이 저장소는 Chrome MV3 확장 두 개를 npm workspaces 로 묶는다. 두 확장은 코드를 나누지 않고, 루트에는 workspaces 설정과 문서(`docs/`)만 있다.

- **Dusk** (`dusk/`): 어떤 웹 페이지든 다크 테마로 바꾼다. 설정을 관리하는 **service worker**, 페이지마다 돌며 색을 바꾸는 **content script**, 페이지 JS 의 CSSOM 변경을 알려 주는 **MAIN world 훅**, 사용자가 조절하는 **설정 화면**(페이지 위에 띄우는 iframe, 못 들어가는 페이지는 사이드 패널)으로 나뉘고, 넷은 `chrome.storage.local` 의 설정 하나를 공유한다.
- **Inkline** (`inkline/`): 단축키나 툴바 아이콘을 누른 탭에만 content script 를 실행해 펜·형광펜 도구 막대를 띄운다. 상주 content script 와 사이트 권한이 없고(`activeTab`), 그린 선은 페이지 위 SVG 층에만 있다.

## 구조도
### Dusk
```mermaid
flowchart LR
  user["사용자"] -->|"아이콘"| sw
  sw -->|"패널 열기·닫기"| content
  content -->|"iframe 으로 띄움"| popup
  popup["설정 화면 (popup/)"] -->|"설정 저장"| store[("chrome.storage.local")]
  popup -->|"상태 질의·닫기·높이"| content
  sw["service worker (background/)"] -->|"설정 감시"| store
  sw -->|"깜빡임 방지 CSS 등록"| reg["registerContentScripts"]
  reg -->|"document_start CSS"| page["웹 페이지"]
  content["content script (content/)"] -->|"설정 읽기·감시"| store
  content -->|"교차 출처 CSS 요청"| sw
  sw -->|"fetch"| web["CSS 서버"]
  hook["MAIN world 훅 (main-world/)"] -->|"DOM 이벤트"| content
  content -->|"덮어쓰기 style"| page
  hook -.->|"CSSOM 감싸기"| page
```

### Inkline
```mermaid
flowchart LR
  user["사용자"] -->|"Ctrl+Shift+X 또는 아이콘"| isw["service worker (inkline/background)"]
  isw -->|"executeScript content.js, activeTab"| icontent["content script (inkline/content)"]
  icontent -->|"마지막 도구·색"| istore[("chrome.storage.local")]
  icontent -->|"도구 막대·입력 판"| ui["inkline-ui (닫힌 shadow)"]
  icontent -->|"선 path"| ink["inkline-ink SVG 층 x2"]
  ui -.->|"fixed, 그리기 중만"| ipage["웹 페이지"]
  ink -.->|"문서 좌표, 스크롤 따라감"| ipage
```

## 구성요소
### Dusk
| 구성요소 | 위치 | 역할 | 주요 기술 |
|---|---|---|---|
| service worker | `dusk/src/background/index.ts` | 깜빡임 방지 CSS 등록·해제, 교차 출처 CSS 대리 fetch, 단축키, 툴바 아이콘(클릭 → 설정 화면, 툴팁에 실제 단축키), 설치 직후 열린 탭에 주입 | `chrome.scripting`, `chrome.commands`, `chrome.action` |
| content script | `dusk/src/content/index.ts` | 사이트 판정, 엔진 선택(동적/필터), 다크 사이트 감지, `<html data-dusk>` 상태 관리 | ISOLATED world, `document_start`, 모든 프레임 |
| 동적 엔진 | `dusk/src/content/dynamic/` | 스타일시트·인라인 스타일·shadow root·adoptedStyleSheets 를 따라가며 색 선언만 바꾼 덮어쓰기 스타일 유지 | CSSOM, MutationObserver |
| 필터 엔진 | `dusk/src/content/filter.ts` | `<html>` 반전 + 미디어 재반전 | CSS `filter` |
| 다크 사이트 감지 | `dusk/src/content/detector.ts` | 우리 스타일을 끈 채 화면 7개 지점 배경 휘도 측정 | `elementsFromPoint` |
| MAIN world 훅 | `dusk/src/main-world/hook.ts` | `insertRule`·`replaceSync`·`adoptedStyleSheets`·`attachShadow` 호출을 DOM 이벤트로 알림 | MAIN world content script |
| 색 엔진 | `dusk/src/color/` | CSS 색 파싱, OKLCH 역할별(배경·글자·테두리) 변환, 값 안의 색·`var()`·채널 튜플 치환 | 순수 함수, Vitest |
| 설정 | `dusk/src/shared/settings.ts` | 설정 형식·기본값·정규화, 사이트 규칙 판정(`decide`), 켜기/끄기 규칙 | `chrome.storage.local` |
| 설정 화면 | `dusk/src/popup/`, 띄우기 `dusk/src/content/panel.ts` | 페이지 오른쪽 위 iframe(`?tab=&overlay=1`, 바깥 클릭·Esc·닫기 버튼으로 닫힘). 못 들어가는 페이지는 사이드 패널(활성 탭을 따라감). 전체·사이트 토글, 모드, 밝기·대비·세피아·흑백, 자동(시스템 따름), 감지 옵션 | HTML + TS (Vite) |
| 정적 CSS | `dusk/public/fallback.css`, `dusk/public/fallback-system.css` | content script 준비 전 첫 프레임을 어둡게 | `html:not([data-dusk])` |

### Inkline
| 구성요소 | 위치 | 역할 | 주요 기술 |
|---|---|---|---|
| service worker | `inkline/src/background/index.ts` | 단축키(`toggle-ink`)·아이콘 클릭 → 그 탭에 `content.js` 실행, 못 들어가는 페이지는 배지 `!`, 툴팁에 실제 단축키 | `chrome.commands`, `chrome.action`, `chrome.scripting` |
| content 진입점 | `inkline/src/content/index.ts` | 실행될 때마다 켜기/끄기. 인스턴스는 isolated world 전역에 하나, 빌드 표시가 다르면(확장 다시 불러옴) 새로 만든다 | IIFE |
| 그리기 본체 | `inkline/src/content/app.ts` | 도구 상태, 포인터로 긋기·지우기, 되돌리기, 키보드(1~3 도구, Q·W·E·R 색, Ctrl+Z, Esc 는 선이 있으면 모두 지우기·없으면 끄기) | Pointer Events, `getCoalescedEvents` |
| 선 층 | `inkline/src/content/layer.ts` | 문서 원점의 0x0 요소 안 `overflow: visible` SVG. 형광펜 층(밝으면 multiply, 어두우면 불투명도 0.4)과 펜 층 | SVG, 닫힌 shadow root |
| 도구 막대 | `inkline/src/content/toolbar.ts` | 펜·형광펜·지우개, 색 4개, 되돌리기·모두 지우기·닫기, 손잡이로 옮기기, 화면 전체 입력 판 | constructable stylesheet, innerHTML 없음 |
| 페이지 밝기 | `inkline/src/content/page.ts`, `inkline/src/ink/color.ts` | 화면 세 지점 배경색 다수결로 어두운 페이지 판단 (Dusk 가 켜진 페이지 포함) | `elementFromPoint` |
| 선 계산 | `inkline/src/ink/geometry.ts` | 점 거르기, 중점 2차 베지어, Shift 직선(±8° 수평·수직), 지우개 선분 거리 판정 | 순수 함수, Vitest |

## 주요 흐름

### Dusk: 페이지 열기 (흰 화면 깜빡임 없이)
1. 브라우저가 문서를 만들자마자 service worker 가 등록해 둔 `fallback.css` 를 주입한다. `html:not([data-dusk])` 일 때만 효력이 있어 화면 전체를 기본 다크 색으로 덮는다. 꺼 둔 사이트는 `excludeMatches` 로 빠진다 (`dusk/src/background/index.ts` `fallbackScript`).
2. `document_start` 에 `hook.js`(MAIN)와 `content.js`(ISOLATED)가 실행된다. content script 는 `chrome.storage.local` 을 직접 읽고 `decide()` 로 적용 여부를 정한다.
3. 적용이면 `DynamicEngine.start()`: 문서 맨 앞에 `@layer dusk-base` 기본 스타일, 이후 들어오는 `<style>`·`<link>` 마다 바로 뒤에 덮어쓰기 `<style data-dusk-style="override">` 를 넣는다 (`dusk/src/content/dynamic/engine.ts`).
4. `DOMContentLoaded` 에 다크 사이트 감지. 어두우면 엔진을 걷고 `data-dusk="off"`.
5. 불러오던 시트·교차 출처 CSS 가 다 처리되면(최대 1.5초, 안전장치 3초) `data-dusk="on"` 으로 정적 CSS 를 끈다.

### Dusk: 색 하나가 바뀌는 과정
1. `generateRules()` 가 규칙을 돌며 같은 선택자·같은 `@media`/`@layer` 구조로 다시 쓴다 (`dusk/src/content/dynamic/generate.ts`).
2. 선언마다 `COLOR_PROPERTIES` 로 역할을 정하고 `rewriteValue()` 가 값 안의 색과 `var()` 를 바꾼다 (`dusk/src/color/value.ts`).
3. 색은 `createColorTransformer().css()` 가 OKLCH 로 옮겨 역할별 명도 매핑 → 밝기·대비·세피아·흑백 행렬 → 캐시 (`dusk/src/color/transform.ts`).
4. CSS 변수 정의 `--x` 는 `--dusk-bg--x`·`--dusk-fg--x`·`--dusk-bd--x` 파생 변수를 같은 선택자에 만들고, 사용처는 `var(--dusk-<역할>--x, var(--x))` 로 바꾼다.

### Dusk: 교차 출처 CSS
1. `sheet.cssRules` 가 SecurityError → `RemoteSheets.get()` 이 `dusk:fetch-css` 메시지 (`dusk/src/content/dynamic/remote.ts`).
2. service worker 가 `credentials: omit` 으로 fetch, `text/css` 만, 사설망 주소는 페이지도 사설망일 때만 허용, 메모리 캐시 64개 (`dusk/src/background/index.ts` `fetchCss`, `dusk/src/shared/net.ts`).
3. content script 가 생성자 스타일시트로 파싱(`@import` 는 따로 추출) → 원래 `<link>` 를 다시 처리.

### Dusk: 설정 화면 열기
1. 툴바 아이콘(단축키를 지정했다면 `_execute_action` 도) → `chrome.action.onClicked` (`dusk/src/background/index.ts`).
2. http(s) 페이지면 그 탭 최상위 프레임에 `dusk:panel` 메시지. content script 가 없으면 넣고 다시 보낸다. 그래도 안 되면 설정 화면을 탭으로 연다.
3. chrome://·웹 스토어·로컬 파일은 클릭 순간에 `chrome.sidePanel.open` (await 뒤에는 Chrome 이 거부한다).
4. content script 가 `<html>` 끝에 `dusk-panel` 을 붙이고, 닫힌 shadow root 안 iframe 으로 `popup/index.html?tab=<id>&overlay=1` 을 띄운다 (`dusk/src/content/panel.ts`). 필터 모드면 패널을 한 번 더 반전한다.
5. 설정 화면은 닫기·내용 높이를 `chrome.tabs.sendMessage` 로 그 탭 content script 에 알린다 (페이지 스크립트는 흉내 낼 수 없다).

### Dusk: 설정 바꾸기
1. 설정 화면이 `chrome.storage.local` 에 저장 (슬라이더는 150ms 모아서).
2. 모든 탭의 content script 가 `storage.onChanged` 로 받아 `engine.update()`(테마만) 또는 엔진 교체·해제.
3. service worker 가 같은 이벤트로 정적 CSS 등록과 툴바 아이콘을 갱신.

### Inkline: 켜고 긋기
1. 사용자가 Ctrl+Shift+X 를 누르거나 아이콘을 누르면 `chrome.commands.onCommand`/`chrome.action.onClicked` → `executeScript({ files: ['content.js'] })`. 이때 받은 `activeTab` 으로 그 탭에만 들어간다 (`inkline/src/background/index.ts`).
2. `content.js` 는 매번 다시 실행되지만 전역 `__inkline` 인스턴스가 있으면 `toggle()` 만 부른다 (`inkline/src/content/index.ts`).
3. 켜질 때 페이지 밝기를 재고(`pageIsDark`), 선 층을 `<html>` 끝에 붙이고, 입력 판과 도구 막대를 띄운다.
4. 포인터를 누르면 `client 좌표 - 선 층 원점` 으로 문서 좌표를 얻어 path 를 만들고, 움직일 때마다 `smoothPath()` 로 `d` 를 다시 쓴다. Shift 를 누르고 있거나 오른쪽 버튼으로 그으면 `straighten()` (오른쪽 버튼은 판에서 `contextmenu` 를 막는다).
5. 닫기 버튼·단축키를 다시 누르면(또는 선이 없을 때 Esc) 입력 판과 도구 막대만 숨긴다. 선이 있을 때 Esc 는 모두 지우기다. 선 층은 남아 스크롤을 따라가고 페이지는 다시 클릭할 수 있다. 새로고침하면 선은 사라진다.

## 데이터
- Dusk: `chrome.storage.local` 키 `settings` 하나 (`Settings`, `dusk/src/shared/settings.ts`): `enabled`, `automation`(always/system), `applyByDefault`, `sites`(호스트 → on/off), `detectDarkSites`, `theme`(mode, 기준 배경·글자색, 밝기·대비·세피아·흑백).
- 페이지 표시: `<html data-dusk="on|off">`, 덮어쓰기 `<style data-dusk-style>`, 인라인 대상 `data-dusk-i` + `--dusk-i-*` 변수.
- Inkline: `chrome.storage.local` 키 `inkline` (`Settings`, `inkline/src/shared/settings.ts`): `tool`, `inkTool`, `colors`(펜·형광펜 색 id). 그린 선은 저장하지 않고 페이지 메모리에만 있다.

## 외부 연동
| 대상 | 용도 | 위치 |
|---|---|---|
| 페이지가 링크한 CSS 서버 | 교차 출처 스타일시트 재요청 (쿠키 없이) | `dusk/src/background/index.ts` `fetchCss` |

Inkline 은 외부 연동이 없다. 두 확장 모두 텔레메트리·원격 설정·원격 코드는 없다.

## 실행·배포
- 구성: 루트 `package.json` 의 workspaces(`dusk`, `inkline`). `npm install` 은 루트에서, 의존성은 루트 `node_modules/` 에 모인다. 루트 `npm run build|test|typecheck|e2e` 는 두 확장 모두, 하나만은 `-w dusk`/`-w inkline`
- 빌드: `npm run build -w <폴더>` → `<폴더>/dist/` (`<폴더>/scripts/build.mjs` 가 Vite 를 진입점마다 실행, `src/manifest.json` 에 `package.json` 버전 기록, 유니코드 비문자 검사). Dusk 는 설정 화면 ES 모듈, content·hook IIFE, service worker. Inkline 은 content IIFE, service worker, 빌드 표시 `__INKLINE_BUILD__`
- 개발: `npm run dev -w <폴더>` (watch), Chrome `chrome://extensions` > 압축해제된 확장 로드 > `<폴더>/dist`
- 테스트: `npm test` (Vitest, `src/**/*.test.ts`), `npm run typecheck`, `npm run e2e` (Playwright Chromium 에 `Extensions.loadUnpacked` 로 올려 `<폴더>/e2e/pages/` 검사, 스크린샷 `<폴더>/e2e/out/`). Inkline E2E 는 headless 가 확장 단축키를 받지 않아 `Extensions.triggerAction` 으로 아이콘을 누르고, 닫힌 shadow root 는 CDP `DOM.getDocument({ pierce: true })` 로 본다
- 아이콘: `npm run icons -w <폴더>` (`scripts/make-icons.mjs`, 의존성 없는 PNG 생성)
- 배포 패키징: 아직 없음 (EXT-8)

## 확인 필요
- 페이지 CSP 가 content script 가 넣은 `<style>` 을 막는 사이트가 있는지 (테스트 페이지에서는 문제 없음)
- 실제 대형 사이트에서의 첫 적용 시간: 개발 환경에서 외부 HTTPS 를 열 수 없어 미측정 (EXT-6)
- `adoptedStyleSheets.push()` 처럼 대입 없이 배열을 바꾸는 경우는 훅이 알리지 못한다
- Inkline: 본문이 문서가 아니라 안쪽 요소에서 스크롤되는 사이트에서는 선이 글자를 따라가지 않는다 (선 층이 문서 좌표 기준)
- Inkline: 실제 키보드 단축키 동작은 headless 에서 확인할 수 없어 사용자 확인이 필요하다 (같은 함수를 아이콘 경로로 E2E 확인)

## 메모
