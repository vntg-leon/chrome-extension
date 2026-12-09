# extension

## 프로젝트
- 목적: Chrome MV3 확장 모음. TypeScript + Vite로 만들며 확장 API를 익힌다
  - **Dusk** (`dusk/`): 어떤 사이트든 다크 테마로 바꿔 준다. 단축키: Ctrl+Shift+S 이 사이트 (설정 화면·전체 켜기/끄기는 기본 단축키 없음, 툴바 아이콘으로 설정 화면)
  - **Inkline** (`inkline/`): 단축키(Ctrl+Shift+X)나 아이콘으로 현재 탭에 펜·형광펜을 띄워 밑줄을 긋는다
- 구성: 루트 `package.json` 은 npm workspaces (`dusk`, `inkline`). `npm install` 은 루트에서 한 번, 의존성은 루트 `node_modules/` 에 모인다
- 실행: `npm run build -w <폴더>` → Chrome `chrome://extensions` > 압축해제된 확장 로드 > `<폴더>/dist/` (개발 중 `npm run dev -w <폴더>` 는 watch, 바꾼 뒤 확장 카드 새로고침). 루트 `npm run build` 는 둘 다
- 테스트: 루트에서 `npm test`·`npm run typecheck`·`npm run e2e` 는 두 확장 모두, 하나만은 `-w dusk` / `-w inkline`
  - E2E 는 빌드한 `<폴더>/dist/` 를 Playwright Chromium 에 올려 `<폴더>/e2e/pages/` 를 판정, 스크린샷 `<폴더>/e2e/out/`
  - E2E 의 Chromium 은 WSL 에 없는 라이브러리(libnss3 등)를 `~/.cache/dusk-e2e-libs` 에서 읽는다 (root 없이 `apt-get download` 로 풀어 둠, 두 확장 공용). 한글 글꼴은 `~/.local/share/fonts`
  - 최근 Chromium 은 `--load-extension` 을 무시해서 DevTools 프로토콜 `Extensions.loadUnpacked` 로 올린다
  - headless 는 CDP 키 입력을 확장 단축키로 처리하지 않는다. 툴바 아이콘 클릭은 `Extensions.triggerAction`(tab 타깃)으로 흉내 낸다 (activeTab 도 준다)
- 설계 근거: `docs/DARK_MODE_RESEARCH.md` (Dusk: 경쟁 확장 분석과 결정), 구조: `docs/ARCHITECTURE.md`

## 스택
| 역할 | 선택 | 비고 |
|---|---|---|
| 언어 | TypeScript | |
| 번들러 | Vite | |
| 확장 규격 | Chrome Manifest V3 | Edge 호환 |
| 패키지 관리 | npm workspaces | Node 20+ |
| 테스트 | Vitest + Playwright | 단위는 Vitest, 확장 E2E 는 Playwright Chromium |

## 디렉터리
- `docs/` 설계·구조 문서. 확장 폴더 밖, 루트에 둔다
- `dusk/` 다크 모드 확장
  - `src/color/` 색 파싱·OKLCH 역할별 변환·CSS 값 치환 (순수 함수, 단위 테스트 대상)
  - `src/content/` content script: 사이트 판정, 동적 엔진(`dynamic/`), 필터 엔진, 다크 사이트 감지
  - `src/main-world/` 페이지(MAIN world) 훅: CSSOM·shadow root 변경 알림
  - `src/background/` service worker: 깜빡임 방지 CSS 등록, 교차 출처 CSS fetch, 단축키, 아이콘
  - `src/popup/` 설정 화면. 툴바 아이콘으로 열면 content script(`src/content/panel.ts`)가 **페이지 오른쪽 위에 iframe 으로** 띄운다. 팝업은 쓰지 않는다 (새 창이 느린 PC 에서 10초 넘게 걸림). content script 가 못 들어가는 페이지(chrome://, 웹 스토어, 로컬 파일)만 사이드 패널. 단축키 안내는 `chrome.commands.getAll()` 로 실제 값을 보여 준다, `src/shared/` 설정·메시지 형식, `src/manifest.json` (버전은 빌드가 `package.json` 에서 채움)
  - `public/` 아이콘·깜빡임 방지 CSS (그대로 `dist/` 로 복사), `scripts/` 빌드·아이콘 생성, `e2e/` E2E 실행기와 테스트 페이지
- `inkline/` 펜·형광펜 확장
  - `src/ink/` 선 다듬기·직선·지우개 판정, 색 밝기, 도구·색 정의 (순수 함수, 단위 테스트 대상)
  - `src/content/` content script: 그리기 본체(`app.ts`), SVG 선 층(`layer.ts`), 도구 막대(`toolbar.ts`), 페이지 밝기(`page.ts`)
  - `src/background/` service worker: 단축키·아이콘 → 현재 탭에 `content.js` 실행 (activeTab, 상주 content script 없음)
  - `src/shared/settings.ts` 마지막 도구·색 저장, `public/icons/` (`npm run icons -w inkline`), `e2e/`

## 코드 규칙
- content script 에는 U+FFFF 같은 유니코드 비문자를 넣지 않는다 (Chrome 이 확장 로드를 거부). 빌드가 검사해 실패시킨다
- 다른 확장(Dark Reader 등)의 코드를 옮기지 않는다. 기법만 참고한다
- 페이지 원본 스타일·인라인 값은 바꾸지 않는다. 덮어쓰기 스타일·`data-dusk*` 표시·`--dusk-*` 변수만 더하고, 끄면 모두 걷어 낸다. 설정 화면을 띄울 때만 `<html>` 끝에 `dusk-panel`(닫힌 shadow root + 확장 페이지 iframe)을 붙이고 닫으면 걷는다
- Inkline 은 페이지 DOM 을 건드리지 않고 `<html>` 끝에 자기 요소(`inkline-ink`, `inkline-ui`)만 붙인다. shadow root 는 닫아 두고(다른 확장·페이지가 선 색을 못 바꾸게), 스타일은 CSSOM·constructable stylesheet 로 넣는다 (페이지 CSP·Trusted Types 와 무관)
- 확장 폴더끼리 코드를 import 하지 않는다. 같은 도우미가 필요하면 복사하거나 공용 workspace 를 따로 만든다

## 기본 원칙
- 응답은 한국어, 실무형으로 짧게. 필요한 결정이 있으면 추천안과 이유를 한두 줄로 말한다.
- 작업 결과는 원인 → 결과 → 효과 → 테스트 → 남은 일 순서로 짧게 알린다.
- 완료 판단은 실제 명령(테스트, curl, 빌드, `docker compose ps` 등)으로 한다.
- 비밀값은 `.env`에 두고 커밋하지 않는다.
- 요청 범위를 넘는 기능이나 구조 변경은 하지 않고, 필요하면 제안만 한다.
- **사용자에게 터미널 출력을 복사하게 하지 않는다.** Claude Code는 긴 줄을 화면 폭에 맞춰 실제 줄바꿈과 공백으로 끊어 그리므로,
  복사한 코드·설정·명령은 깨진다.
  - 파일 생성·수정은 Claude가 직접 하고 실행 결과로 확인한다.
  - 대화의 내용을 꼭 가져가야 하면 `/copy`(마지막 응답을 원문 그대로 클립보드로)를 안내한다.
