# Chrome 확장 모음

TypeScript + Vite 로 만든 Chrome Manifest V3 확장 두 개. Edge 에서도 동작한다.

| 확장 | 폴더 | 하는 일 | 단축키 |
|---|---|---|---|
| **Dusk** | `dusk/` | 어떤 사이트든 다크 테마로 바꾼다. 사이트별 켜기/끄기, 밝기·대비 조절, 흰 화면 깜빡임 방지 | Ctrl+Shift+S 이 사이트 켜기/끄기 (설정 화면은 툴바 아이콘) |
| **Inkline** | `inkline/` | 현재 탭에 펜·형광펜을 띄워 밑줄을 긋는다 | Ctrl+Shift+X (툴바 아이콘도 같음) |

Inkline 을 켠 뒤: `1~3` 도구 변경(펜·형광펜·지우개), `Q~R` 색 변경, Shift 를 누른 채 그으면 직선, Ctrl+Z 되돌리기, Esc 모두 지우기(선이 없으면 끄기).

## 설치

Node 20 이상이 필요하다. 루트는 npm workspaces 라서 `npm install` 은 루트에서 한 번만 한다.

```bash
npm install
npm run build              # 두 확장 모두
npm run build -w dusk      # 하나만
```

빌드한 뒤 [Chrome 에 올리기](#chrome-에-올리기) 를 따라 `dist/` 폴더를 올린다.

개발 중에는 `npm run dev -w <폴더>` 로 watch 빌드를 띄우고, 코드를 바꾼 뒤 확장 카드의 새로고침을 누른다.

## 테스트

```bash
npm test             # 단위 테스트 (Vitest)
npm run typecheck    # 타입 검사
npm run e2e          # 빌드한 dist/ 를 Playwright Chromium 에 올려 확인
```

`-w dusk` / `-w inkline` 을 붙이면 하나만 돈다. E2E 스크린샷은 `<폴더>/e2e/out/` 에 남는다.

## Chrome 에 올리기

zip 으로 묶지 않고 빌드된 폴더를 그대로 올린다.

1. Chrome 주소창에 `chrome://extensions` 를 연다
2. 오른쪽 위 **개발자 모드** 를 켠다
3. 왼쪽 위 **압축해제된 확장 프로그램 로드** 를 누른다
4. 폴더를 고른다. `manifest.json` 이 바로 들어 있는 `dist` 폴더를 골라야 한다

   | 확장 | 고를 폴더 |
   |---|---|
   | Dusk | `dusk/dist` |
   | Inkline | `inkline/dist` |

   `dusk/` 나 저장소 루트를 고르면 매니페스트 파일이 없다는 오류가 나며 실패한다.
5. 목록에 **Dusk 다크 모드**, **Inkline 펜·형광펜** 카드가 생기면 끝. 툴바 퍼즐 아이콘에서 고정해 두면 편하다

코드를 바꿔 다시 빌드했으면 확장 카드의 새로고침(↻)을 누른다. 폴더를 다시 고를 필요는 없다. 단축키는 왼쪽 **단축키** 메뉴에서 바꿀 수 있다.

## 구조

```
dusk/      다크 모드 확장 (src/color 색 변환, src/content 페이지 적용, src/background 서비스 워커, src/popup 설정 화면)
inkline/   펜·형광펜 확장 (src/ink 선 계산, src/content 그리기·도구 막대, src/background 단축키)
```
