// service worker: 단축키나 툴바 아이콘을 누르면 그 탭에 content script 를 실행한다.
// activeTab 권한은 사용자가 단축키·아이콘을 누른 탭에만 잠깐 접근을 준다.
// 그래서 "모든 사이트의 데이터 읽기·변경" 권한 없이 동작한다.

const COMMAND = 'toggle-ink';

async function toggle(tab: chrome.tabs.Tab | undefined): Promise<void> {
  if (tab?.id === undefined) return;
  try {
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['content.js'] });
  } catch (err) {
    // chrome://, 웹 스토어, 새 탭, PDF 뷰어처럼 확장이 들어갈 수 없는 페이지
    console.warn('Inkline: 이 페이지에서는 그릴 수 없습니다', tab.url, err);
    await flashBadge(tab.id);
  }
}

async function flashBadge(tabId: number): Promise<void> {
  await chrome.action.setBadgeBackgroundColor({ tabId, color: '#e5484d' });
  await chrome.action.setBadgeText({ tabId, text: '!' });
  setTimeout(() => void chrome.action.setBadgeText({ tabId, text: '' }).catch(() => {}), 2500);
}

/** 그리기 화면에서 쓰는 키 (content/app.ts KEY_TOOLS·KEY_COLORS 와 같다) */
const DRAW_KEYS = '도구 변경 1~3 · 색 변경 Q~R';

/** 아이콘 툴팁에 실제 단축키와 그리기 화면 키를 보여 준다 (다른 확장과 겹치면 Chrome 이 단축키를 비워 둔다) */
async function updateTitle(): Promise<void> {
  const commands = await chrome.commands.getAll();
  const shortcut = commands.find((c) => c.name === COMMAND)?.shortcut;
  const toggle = shortcut
    ? `Inkline 펜·형광펜 켜기/끄기 (${shortcut})`
    : 'Inkline 펜·형광펜 켜기/끄기 (단축키 없음: chrome://extensions/shortcuts 에서 지정)';
  await chrome.action.setTitle({ title: `${toggle} · ${DRAW_KEYS}` });
}

chrome.action.onClicked.addListener((tab) => void toggle(tab));
chrome.commands.onCommand.addListener((command, tab) => {
  if (command === COMMAND) void toggle(tab);
});
chrome.runtime.onInstalled.addListener(() => void updateTitle());
chrome.runtime.onStartup.addListener(() => void updateTitle());
