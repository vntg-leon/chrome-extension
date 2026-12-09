import { PANEL_CLOSE_MESSAGE, type PanelEvent, type StatusRequest, type StatusResponse } from '../shared/messages';
import {
  decide,
  editTheme,
  forceSite,
  loadSettings,
  normalizeSettings,
  resetTheme,
  saveSettings,
  setSiteActive,
  siteKeyFromUrl,
  STORAGE_KEY,
  themeFor,
  type Settings,
} from '../shared/settings';

const $ = <T extends HTMLElement>(sel: string) => document.querySelector<T>(sel)!;

const els = {
  app: $('.app'),
  enabled: $<HTMLInputElement>('#enabled'),
  host: $('#host'),
  status: $('#status'),
  site: $<HTMLInputElement>('#site'),
  force: $<HTMLButtonElement>('#force'),
  mode: $('#mode'),
  modeHint: $('#mode-hint'),
  automation: $('#automation'),
  detect: $<HTMLInputElement>('#detect'),
  reset: $<HTMLButtonElement>('#reset'),
  close: $<HTMLButtonElement>('#close'),
  keys: $('#keys'),
  sliders: [...document.querySelectorAll<HTMLElement>('.slider')],
};

const MODE_HINT = {
  dynamic: '페이지 색을 하나하나 분석해 바꿉니다. 대부분의 사이트에 권장.',
  filter: '화면 전체를 반전합니다. 빠르고 어떤 사이트든 동작하지만 배경 이미지가 반전될 수 있어요.',
};

const SLIDER_KEYS = ['brightness', 'contrast', 'sepia', 'grayscale'] as const;
type SliderKey = (typeof SLIDER_KEYS)[number];

let settings: Settings;
let tabId: number | undefined;
let windowId: number | undefined;
/** 탭을 바꿀 때마다 늘린다. 늦게 온 이전 탭의 상태 답을 버린다 */
let target = 0;
let host: string | null = null;
/** undefined: 아직 페이지에 묻는 중, null: 답이 없음 (content script 없음) */
let status: StatusResponse | null | undefined;
let saveTimer = 0;

async function queryStatus(): Promise<StatusResponse | null> {
  if (tabId === undefined || !host) return null;
  try {
    const req: StatusRequest = { type: 'dusk:status' };
    return ((await chrome.tabs.sendMessage(tabId, req, { frameId: 0 })) as StatusResponse) ?? null;
  } catch {
    return null; // content script 가 없음 (확장 설치 전에 연 탭, 막힌 페이지)
  }
}

function statusText(): { cls: string; text: string } {
  if (!host) return { cls: 'off', text: '이 페이지는 브라우저가 확장을 막습니다' };
  const d = decide(settings, host, matchMedia('(prefers-color-scheme: dark)').matches);
  if (!d.active) {
    const why = {
      'global-off': '전체 꺼짐',
      'site-off': '이 사이트에서 꺼짐',
      'not-listed': '꺼짐 · 켜면 이 사이트에 저장됩니다',
      'system-light': '시스템이 라이트 모드라 쉬는 중',
    }[d.reason];
    return { cls: 'off', text: why };
  }
  if (status === undefined) return { cls: 'off', text: '확인 중…' };
  if (!status) return { cls: 'off', text: '새로고침하면 적용됩니다' };
  if (status.state === 'dark-site') return { cls: 'dark-site', text: '원래 어두운 사이트라 그대로 둠' };
  if (status.state === 'on') {
    const mode = themeFor(settings, host).mode === 'filter' ? '필터' : '동적';
    return { cls: 'on', text: `적용 중 · ${mode} 모드` };
  }
  return { cls: 'off', text: '준비 중…' };
}

function setSeg(group: HTMLElement, value: string) {
  group.querySelectorAll('button').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.v === value)));
}

function render() {
  const s = settings;
  els.app.classList.toggle('disabled', !s.enabled);
  els.enabled.checked = s.enabled;

  els.host.textContent = host ?? '이 페이지';
  els.site.disabled = !host;
  els.site.checked = !!host && decide(s, host, true).active;
  const st = statusText();
  els.status.className = `status ${st.cls}`;
  els.status.querySelector('span')!.textContent = st.text;
  els.force.hidden = !(status?.state === 'dark-site' && s.enabled);

  const theme = themeFor(s, host);
  setSeg(els.mode, theme.mode);
  els.modeHint.textContent = MODE_HINT[theme.mode];
  setSeg(els.automation, s.automation);
  els.detect.checked = s.detectDarkSites;

  for (const box of els.sliders) {
    const key = box.dataset.key as SliderKey;
    const input = box.querySelector('input')!;
    const value = theme[key];
    if (document.activeElement !== input) input.value = String(value);
    paintSlider(box, value);
  }
  // 테마는 사이트마다 저장된다. 이 사이트에 저장한 값이 있을 때만 초기화할 수 있다
  const own = !!host && !!s.siteThemes[host];
  els.reset.hidden = !!host && !own;
  els.reset.textContent = host ? '이 사이트 테마 초기화' : '기본 테마 초기화';
}

function paintSlider(box: HTMLElement, value: number) {
  const min = Number(box.dataset.min);
  const max = Number(box.dataset.max);
  box.querySelector('output')!.textContent = `${value}%`;
  box.querySelector('input')!.style.setProperty('--p', `${((value - min) / (max - min)) * 100}%`);
}

/** 슬라이더처럼 연속으로 바뀌는 값은 모아서 저장 (페이지가 매번 다시 그리지 않게) */
function save(delay = 0) {
  clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => void saveSettings(settings), delay);
}

function change(fn: (s: Settings) => void, delay = 0) {
  fn(settings);
  settings = normalizeSettings(settings);
  render();
  save(delay);
}

function bind() {
  els.enabled.addEventListener('change', () => change((s) => void (s.enabled = els.enabled.checked)));
  els.site.addEventListener('change', () => {
    if (host) change((s) => void setSiteActive(s, host!, els.site.checked));
  });
  els.force.addEventListener('click', () => {
    if (host) change((s) => void forceSite(s, host!));
  });
  els.mode.addEventListener('click', (e) => {
    const v = (e.target as HTMLElement).closest('button')?.dataset.v;
    if (v === 'dynamic' || v === 'filter') change((s) => void editTheme(s, host, (t) => (t.mode = v)));
  });
  els.automation.addEventListener('click', (e) => {
    const v = (e.target as HTMLElement).closest('button')?.dataset.v;
    if (v === 'always' || v === 'system') change((s) => void (s.automation = v));
  });
  els.detect.addEventListener('change', () => change((s) => void (s.detectDarkSites = els.detect.checked)));
  for (const box of els.sliders) {
    const key = box.dataset.key as SliderKey;
    const input = box.querySelector('input')!;
    input.addEventListener('input', () => change((s) => void editTheme(s, host, (t) => (t[key] = Number(input.value))), 150));
  }
  els.reset.addEventListener('click', () => change((s) => void resetTheme(s, host)));

  // 다른 곳(단축키, 다른 창)에서 바뀐 설정도 반영하고, 페이지 상태를 다시 묻는다
  let refresh = 0;
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes[STORAGE_KEY]) return;
    settings = normalizeSettings(changes[STORAGE_KEY].newValue);
    render();
    clearTimeout(refresh);
    refresh = window.setTimeout(() => void refreshStatus(), 350);
  });
}

/** 페이지 상태를 묻는다. content script 가 아직 준비 중이면 조금 뒤 다시 묻는다 */
async function refreshStatus(token = target, tries = 6): Promise<void> {
  const st = await queryStatus();
  if (token !== target) return; // 그 사이 다른 탭으로 바뀌었다
  status = st;
  render();
  if (st?.state === 'starting' && tries > 1) setTimeout(() => void refreshStatus(token, tries - 1), 500);
}

/** 패널이 보여 줄 탭을 바꾼다. 사이트 이름·스위치는 바로, 상태 줄은 답이 오면 */
function retarget(tab: chrome.tabs.Tab | undefined, ask = true): void {
  target++;
  tabId = tab?.id;
  windowId = tab?.windowId ?? windowId;
  host = siteKeyFromUrl(tab?.url);
  status = undefined;
  render();
  if (ask) void refreshStatus();
}

/** 사이드 패널은 열어 둔 채 탭을 옮기거나 페이지를 이동하므로 이 창의 활성 탭을 따라간다 */
function followActiveTab(): void {
  chrome.tabs.onActivated.addListener(async (info) => {
    if (info.windowId !== windowId) return;
    retarget(await chrome.tabs.get(info.tabId).catch(() => undefined));
  });
  chrome.tabs.onUpdated.addListener((id, info, tab) => {
    if (id !== tabId) return;
    if (info.url) retarget(tab, false); // 이동 시작: 새 페이지의 content script 가 아직 없다
    else if (info.status === 'complete') void refreshStatus();
  });
}

/** 단축키 안내: Chrome 에 실제로 지정된 값 (사용자가 바꿨거나 다른 확장과 겹쳐 비어 있을 수 있다) */
const SHORTCUTS = [
  ['toggle-site', '이 사이트'],
  ['toggle-global', '전체'],
  ['_execute_action', '설정'],
] as const;

async function renderShortcuts(): Promise<void> {
  const all = await chrome.commands.getAll().catch(() => [] as chrome.commands.Command[]);
  const keyOf = (name: string) => all.find((c) => c.name === name)?.shortcut ?? '';
  const items = SHORTCUTS.filter(([name]) => keyOf(name)).map(([name, label]) => {
    const item = document.createElement('span');
    item.className = 'key';
    keyOf(name)
      .split('+')
      .forEach((part, i) => {
        if (i) item.append('+');
        item.append(Object.assign(document.createElement('kbd'), { textContent: part }));
      });
    item.append(` ${label}`);
    return item;
  });
  if (items.length) els.keys.replaceChildren(...items);
  else els.keys.textContent = '단축키: chrome://extensions/shortcuts';
  const titled = (input: HTMLElement, text: string, name: string) => {
    const key = keyOf(name);
    input.closest('label')!.title = key ? `${text} (${key})` : text;
  };
  titled(els.enabled, '전체 켜기/끄기', 'toggle-global');
  titled(els.site, '이 사이트에서 켜기/끄기', 'toggle-site');
}

/** 페이지 위에 띄운 설정 화면(content script 가 넣은 iframe): 닫기·높이를 그 탭의 content script 에 알린다 */
function setupOverlay(): void {
  document.documentElement.classList.add('overlay');
  const tell = (msg: PanelEvent) => {
    if (tabId === undefined) return;
    // 확장을 다시 불러오면 열려 있던 이 화면(옛 버전)의 chrome API 는 promise 가 아니라 바로 예외를 던진다
    // ("Extension context invalidated"). 그때는 닫기만 iframe 밖으로 직접 알린다 (높이는 의미 없다)
    try {
      if (!chrome.runtime?.id) throw new Error('extension context invalidated');
      void chrome.tabs.sendMessage(tabId, msg, { frameId: 0 }).catch(() => {});
    } catch {
      if (msg.event === 'close') parent.postMessage(PANEL_CLOSE_MESSAGE, '*');
    }
  };
  const close = () => tell({ type: 'dusk:panel-event', event: 'close' });
  els.close.hidden = false;
  els.close.addEventListener('click', close);
  addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
    }
  });
  let last = 0;
  new ResizeObserver(() => {
    const height = Math.ceil(els.app.getBoundingClientRect().height);
    if (height !== last) tell({ type: 'dusk:panel-event', event: 'size', height: (last = height) });
  }).observe(els.app);
}

async function init() {
  // 확장을 다시 불러오면 Chrome 이 페이지에 떠 있던 이 화면도 다시 불러오는데, 그 순간에는 chrome API 가 없다
  // (chrome.tabs 등이 undefined). 쓸 수 없는 화면이 닫히지도 않고 남지 않게 바로 닫아 달라고 한다
  if (!chrome.runtime?.id || !chrome.tabs) {
    if (new URLSearchParams(location.search).has('overlay')) parent.postMessage(PANEL_CLOSE_MESSAGE, '*');
    return;
  }
  // 개발·E2E 용: popup/index.html?tab=<id> 로 열면 그 탭에 고정한다 (탭으로 열면 자기 자신이 활성 탭이라)
  const forced = Number(new URLSearchParams(location.search).get('tab'));
  const [tab] = forced
    ? [await chrome.tabs.get(forced)]
    : await chrome.tabs.query({ active: true, currentWindow: true });
  settings = await loadSettings();
  // 설정만으로 먼저 그린다. 페이지 상태는 그 탭의 메인 스레드가 한가해야 답이 와서(무거운 사이트는 1초 가까이)
  // 기다렸다 그리면 그동안 HTML 기본값(스위치 꺼짐)이 보여 꺼진 것처럼 보인다
  retarget(tab, false);
  els.app.classList.remove('loading');
  bind();
  if (!forced) followActiveTab();
  if (new URLSearchParams(location.search).has('overlay')) setupOverlay();
  void renderShortcuts();
  await refreshStatus();
}

// 중간에 실패해도 팝업이 빈 채로 남지 않게
void init().finally(() => els.app.classList.remove('loading'));
