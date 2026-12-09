# 다크 모드 확장 분석과 Dusk 엔진 설계 결정

- 작성: 2026-11-24 (EXT-3)
- 근거: Dark Reader 소스(v4.9.135, 커밋 `cdb9d2e`)와 Midnight Lizard 소스(v11.0.0)를 읽기만 하여 분석, Chromium·WebKit 소스와 문서, 스토어·GitHub 이슈 조사
- 다른 확장의 코드는 옮기지 않았다. 기법만 참고하고 Dusk 코드는 새로 작성했다.

## 1. 한눈에 보기

- 방식은 세 갈래다: **필터 반전**(빠르고 단순하지만 이미지·색이 틀어짐), **CSS 재작성**(Dark Reader Dynamic 류, 품질 최고·시작 비용 큼), **엔진 내장 변환**(Chrome force-dark, Safari 27.3 Adaptive Dark Mode: 확장으로는 흉내 불가).
- Dark Reader 의 품질은 색 공식보다 **CSSOM 을 끝까지 따라가는 처리**(교차 출처 CSS 재다운로드, `@import`·`@layer`·중첩, CSS 변수 역할 추론, CSS-in-JS 후킹, adopted 시트)와 **사이트별 수정 데이터 약 2,950건**에서 나온다.
- 사용자 불만 상위는 **성능**, **흰 화면 깜빡임**, **이미 어두운 사이트를 또 바꿈·사이트 단위 제어**, **이미지·지도·영상 손상**이다.
- 이 시장은 탈취·사칭 확장 사건이 반복됐다(2025-02 Super Dark Mode 탈취, 2025-07 Dark Reader 사칭 확장 URL 수집). **텔레메트리 0, 원격 코드 0** 자체가 차별점이다.

## 2. 렌더링 방식 비교

| 방식 | 대표 | 강점 | 대표 실패 | 비용 |
|---|---|---|---|---|
| CSS 필터 반전 | Dark Reader Filter, 소형 확장 다수 | 정적 CSS 한 장, 캔버스 앱(Docs·Office)에도 통함 | 역반전 목록 밖 사진·지도가 네거티브, 채도 높은 색 틀어짐, 루트가 아닌 요소에 걸면 `position: fixed` 깨짐 | 상시 GPU 합성, 큰 페이지 스크롤 렉 |
| SVG 필터 | Dark Reader Filter+ | 행렬 하나로 정밀 조정 | 필터 방식 실패 전부 + 브라우저 버그 회피 필요 | 필터 이상 |
| 정적 시트 | Dark Reader Static, "Dark Mode"(Grephy) | 가장 빠름 | 브랜드·상태색 의미 소실, 레이아웃 깨짐 | 매우 낮음 |
| **동적 CSSOM 재작성** | Dark Reader Dynamic, Night Eye, Noir | 색조 보존, 사진 원본 유지, fixed 영향 없음 | CSS 양에 비례하는 시작 비용, 교차 출처 재요청, CSS-in-JS 후킹 필요 | 시작 시 CPU, 안정 후 작음 |
| 요소별 계산 스타일 | Midnight Lizard | 실제 글자·배경 쌍으로 대비 제어 | 요소 수 비례 재계산, 페이지와 인라인 스타일 경쟁 | 가장 높음 |
| 엔진 내장 | Chrome `#enable-force-dark`, Safari 27.3 | 첫 페인트부터 적용, 저비용 | 확장이 켜거나 조정 불가, 회귀 잦음 (Chrome 141 이미지 반전) | 매우 낮음 |

참고한 엔진 내장 기준: Blink 는 글자 휘도 150 미만·배경 205 초과일 때만 바꾸고, 64×64 이하 이미지는 아이콘으로 보고 건드리지 않는다. Safari 는 글자 대비 WCAG 4.5:1 을 목표로 하고 단순 흑백 로고만 반전한다.

## 3. 제품 비교

| 제품 | 방식 | 가격 | 규모 | 특징 | 신뢰 |
|---|---|---|---|---|---|
| Dark Reader | Dynamic(기본)·Filter·Filter+·Static | Chrome 무료 + 유료 등급(정확한 가격 미확인), Safari $4.99 | CWS 약 700만, 4.3점 | MIT 오픈소스, 사이트 수정 DB, 위치 기반 자동화, `darkreader-lock` opt-out | 수집 안 함 정책. 결제 요구 불만 리뷰 |
| Night Eye | 색 변환 | Lite 무료(5개 사이트), Pro $9/년 | CWS 30만 | PDF, 사용자 CSS | CWS 에 "개인 식별 정보" 표기 |
| Turn Off the Lights | 스타일시트 주입 | 무료, GPLv2 | CWS 100만 | 구성요소별 색 지정, OLED 검정 | 수집 없음 표기 |
| Noir (Safari) | 페이지 색 기반 스타일 생성 | Mac $3.99 일시불 | iOS 4.6점 | 감지 오류 신고, 테마 20+ | "No data collected" |
| Dark Mode (Grephy) | 테마 시트 + CSS 변수 | 무료 | CWS 약 200만, 3.6점 | 테마 50+ | 수집 없음 선언 |
| Midnight Lizard | 요소별 계산 + Filter | 무료, MIT | CWS 약 3만 | 구성요소별 색 이동 규칙 | 2021~2025 휴면 |
| Super Dark Mode | — | — | 삭제됨 | — | 2025-02 탈취: CSP 제거, 광고·추적 주입 |

## 4. 사용자 불만 Top 과 원인

| 불만 | 원인이 된 설계 | Dusk 의 대응 |
|---|---|---|
| 무겁다 (Gmail, Docs, Stripe 30초+) | 전 시트 파싱 + 교차 출처 재다운로드 + 변수 매칭 | 규칙 객체 단위 캐시, 교차 출처 CSS 캐시. 분할 처리·숨은 탭 지연은 EXT-16 |
| 흰 화면 깜빡임 | content script 가 설정을 받기 전 공백. Dark Reader 대체 스타일은 OS 가 다크일 때만 | **background 가 설정에 맞춰 정적 CSS 를 등록**해 OS 설정과 무관하게 첫 프레임부터 어둡게 |
| 이미 어두운 사이트를 또 바꿈 | 감지 부재·늦은 감지, 수동 교정 UI 부족 | 실측 감지(보수적) + 팝업 "그래도 적용" |
| 이미지·지도·영상 손상 | 전체 반전 후 역반전 규칙이 모든 경우를 못 덮음 | 동적 모드는 `<img>`·`<video>`·`<canvas>` 를 건드리지 않음 |
| 필터 모드 부작용 (fixed footer, 스크롤 렉) | 루트가 아닌 요소의 `filter` 는 fixed 자손의 기준 상자가 됨 | 필터는 `<html>` 에만, top layer(전체 화면·모달)는 따로 반전 |
| 대비 부족 | 글자·배경을 쌍으로 보지 않고 개별 변환 | 글자 곡선을 제곱형으로 해 본문 글자를 밝게, 단위 테스트로 대비 4.5:1 확인 |
| PDF·`chrome://`·새 탭 | 브라우저가 주입 금지 | 팝업에서 "브라우저가 확장을 막습니다" 안내 |
| 신뢰·과금 | 전체 호스트 권한 + 리소스 재요청, 탈취 사건 | 수집·원격 코드 없음, fetch 프록시 제한 |

## 5. Dusk 설계 결정

### 채택

| 결정 | 내용 | 이유 |
|---|---|---|
| 엔진 두 개 | **동적(기본) + 필터(대피용)** | 동적이 품질 최고, 필터는 수십 줄로 "깨지면 바꿔 보세요" 탈출구 |
| 색 공간 | **OKLCH** (Dark Reader 는 HSL) | HSL 명도는 색조마다 체감 밝기가 달라 노랑·파랑이 튐. OKLCH 는 지각 균일해 역할별 명도 매핑이 색조와 무관하게 고르다. 범위 밖 색은 채도만 줄여 넣는다 |
| 역할별 변환 | 배경(밝으면 뒤집고 어두우면 유지) / 글자(어두우면 밝게, 제곱 곡선) / 테두리(배경보다 조금 밝은 대역). 무채색만 테마 색조, 유채색은 색조 유지 | 빨간 버튼은 청록이 아니라 어두운 빨강이 된다 |
| 덮어쓰기 위치 | 원본 `<style>`·`<link>` **바로 뒤**, 같은 선택자, 색 선언만. `@media`·`@layer`·`@container`·`@scope` 래퍼와 중첩 구조 유지 | 같은 우선순위에서 뒤라서 이기고, 레이어·반응형 조건이 원본과 같다. 끄기 = 우리 노드 삭제로 완전 복구 |
| 기본 스타일 위치 | `@layer dusk-base` 로 문서 맨 앞 | 페이지의 모든 규칙(레이어 포함)보다 약한 "기본값" 이어야 Tailwind v4 같은 레이어 기반 CSS 를 덮지 않는다 |
| CSS 변수 | 정의마다 역할별 파생 변수(`--dusk-bg--x`, `--dusk-fg--x`, `--dusk-bd--x`), 사용처는 `var(--dusk-bg--x, var(--x))` | 같은 변수를 배경·글자에 함께 써도 각자 맞는 값. 파생 변수가 없으면 원래 값으로 떨어져 안전 |
| 채널 튜플 | `255, 255, 255`(Bootstrap), `0 0% 100%`(shadcn) 을 같은 형식으로 변환 | 이 두 계열이 빠지면 체감 품질이 크게 떨어진다 |
| 인라인 스타일 | 원본은 두고 요소에 변수 + `data-dusk-i` 표시, 전역 `!important` 규칙 | 페이지 JS 는 원래 값을 읽고, 끄면 깨끗이 복구 |
| CSS-in-JS·웹 컴포넌트 | MAIN world 훅이 `insertRule`·`replaceSync`·`adoptedStyleSheets`·`attachShadow` 를 DOM 이벤트로 알림 | content script 는 이런 변경을 DOM 변이로 볼 수 없다 |
| 교차 출처 CSS | background 가 대신 fetch. `credentials: omit`, `text/css` 만, **사설망·루프백 주소는 페이지도 사설망일 때만** | 페이지가 확장 권한으로 내부망 CSS 를 읽는 통로(SSRF)를 막는다 |
| 깜빡임 방지 | 1) background 가 `registerContentScripts` 로 꺼 둔 사이트를 뺀 정적 CSS 등록 → 2) 엔진 적용 → 3) `DOMContentLoaded` + 시트 로딩 완료 후 `<html data-dusk="on">` 로 정적 CSS 해제 (최대 3초) | 저장소 읽기는 비동기라 첫 프레임에 늦을 수 있다. 정적 CSS 는 문서 생성 직후 주입이 보장된다 |
| 다크 사이트 감지 | 우리 스타일을 한 프레임 안에서 끄고, 화면 7개 지점의 실제 배경 휘도 측정. **밝은 지점이 하나라도 있으면 어둡지 않음**, 70% 이상 어두워야 다크. `meta[name=darkreader-lock]` 존중 | 밝은 사이트를 다크로 오판하면 테마가 아예 안 들어간다. 오탐 비용이 미탐보다 크다 |
| iframe | 최상위 페이지의 사이트 설정을 따름 (`location.ancestorOrigins`) | 사이트를 끄면 그 안의 임베드도 같이 꺼져야 자연스럽다 |
| 저장소 | `chrome.storage.local` | `sync` 는 항목당 8KB 제한으로 사이트 목록이 커지면 실패. 동기화는 E2 에서 내보내기/가져오기로 |
| 권한 | `storage`, `scripting`, `<all_urls>` (`tabs` 없음) | 로드 시 자동 적용에는 전체 호스트 권한이 필수. 탭 주소는 호스트 권한으로 읽힌다 |

### 보류 (백로그)

- CSS 배경 이미지 밝기 분석 후 어둡게/반전, svg `fill` 크기 기반 역할 (EXT-15)
- 사이트별 수정 규칙, 캔버스 앱(Docs·Office) 기본 필터 모드 (EXT-13)
- 변환 색을 CSS 변수 팔레트로 등록해 슬라이더 변경 시 시트 재생성 없이 반영, 숨은 탭 처리 지연, 큰 시트 분할 처리 (EXT-16)
- 다크 사이트 감지 결과를 호스트별로 저장해 다음 방문 때 정적 CSS 생략, "이 사이트는 이미 다크" 수동 교정 (EXT-17)
- 시간 예약 (EXT-14), 옵션 페이지·설정 내보내기 (EXT-7)

### 기각

- **요소별 `getComputedStyle` + 인라인 `!important`** (Midnight Lizard 식): 요소 수에 비례하는 재계산, 페이지와 인라인 스타일 경쟁
- **원본 `<style>`·`<link>` 수정·교체**: CSS-in-JS 가 덮어쓰거나 페이지 JS 가 바뀐 값을 읽음
- **필터를 기본 모드로**: fixed·이미지·색 왜곡, 상시 GPU 비용
- **정적 테마**: 사이트 고유 색의 의미가 사라짐
- **원격 수정 데이터·분석 SDK**: 신뢰 비용이 이득보다 큼

## 6. MV3 에서 부딪힌 것

| 주제 | 함정 | 대응 |
|---|---|---|
| service worker 수명 | 30초 유휴 종료, 전역 변수 소실 | 상태는 `storage` 에, 리스너는 최상위 동기 등록 |
| 확장 재로드 | 이전 content script 의 `chrome.runtime` 무효화 | 새 스크립트가 `dusk:takeover` 이벤트로 이전 것을 물러나게 함, 변이 감시에서 `chrome.runtime.id` 확인 |
| 설치 직후 | 이미 열린 탭에는 content script 가 없음 | `onInstalled` 에서 `executeScript` 로 주입 |
| UTF-8 검사 | content script 에 U+FFFF 같은 비문자가 있으면 "It isn't UTF-8 encoded" 로 **확장 로드 거부** | 정규식의 `￿` 범위를 문자 코드 비교로 바꾸고, 빌드 스크립트가 비문자를 검사해 실패시킴 |
| E2E 로드 | Chromium 159 는 `--load-extension` 을 무시 | DevTools 프로토콜 `Extensions.loadUnpacked` 로 로드 |
| top layer | 전체 화면·모달 `dialog`·popover 는 `<html>` 필터를 받지 않음 | 필터 모드에서 따로 반전 |

## 7. 확인하지 못한 것

- Reddit·Firefox AMO·Edge 리뷰 (수집 차단), Dark Reader 의 정확한 가격
- content script 가 넣은 `<style>` 에 대한 페이지 CSP 면제 범위 (지금까지 테스트 페이지에서는 문제 없음)
- 실제 대형 사이트(위키백과·네이버·GitHub)에서의 모양과 속도: 이 개발 환경은 사내 TLS 검사 때문에 headless Chromium 이 외부 HTTPS 를 열지 못한다. EXT-6 에서 사용자가 확인한다

## 출처

- Dark Reader: https://github.com/darkreader/darkreader (MIT), 블로그 [Dynamic theme](https://darkreader.org/blog/dynamic-theme/) · [Detect dark theme](https://darkreader.org/blog/detect-dark-theme/), 개인정보 [privacy](https://darkreader.org/privacy/)
- Midnight Lizard: https://github.com/Midnight-Lizard/Midnight-Lizard
- Chromium 다크 모드: [dark_mode_filter.h](https://chromium.googlesource.com/chromium/src/+/main/third_party/blink/renderer/platform/graphics/dark_mode_filter.h), [Auto Dark Theme 블로그](https://developer.chrome.com/blog/auto-dark-theme)
- Safari: [Introducing Adaptive Dark Mode](https://webkit.org/blog/18541/introducing-adaptive-dark-mode/)
- 명세: [Filter Effects 1](https://www.w3.org/TR/filter-effects-1/), [CSS Color Adjust 1](https://drafts.csswg.org/css-color-adjust-1/)
- Chrome 확장: [scripting API](https://developer.chrome.com/docs/extensions/reference/api/scripting), [service worker 수명](https://developer.chrome.com/docs/extensions/develop/concepts/service-workers/lifecycle), [storage](https://developer.chrome.com/docs/extensions/reference/api/storage)
- 보안 사건: [GitLab 위협 인텔 2025-02](https://gitlab-com.gitlab.io/gl-security/security-tech-notes/threat-intelligence-tech-notes/malicious-browser-extensions-feb-2025/), [BleepingComputer 2025-07](https://www.bleepingcomputer.com/news/security/malicious-chrome-extensions-with-17m-installs-found-on-web-store/)
- 제품: [Night Eye](https://nighteye.app/), [Noir](https://getnoir.app/), [Turn Off the Lights](https://www.turnoffthelights.com/dark-mode-extension/), [Dark Mode](https://mybrowseraddon.com/dark-mode.html)
