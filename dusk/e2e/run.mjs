// E2E: 빌드한 확장(dist/)을 Chromium 에 올려 테스트 페이지를 열고, 계산된 스타일과
// 실제로 그려진 픽셀(스크린샷)로 다크 테마가 적용됐는지 판정한다.
// 사용: npm run build && npm run e2e         (테스트 페이지만)
//       npm run e2e -- --live                 (실제 사이트 몇 곳 스크린샷도, 네트워크 필요)
// 결과 스크린샷: e2e/out/*.png
import http from 'node:http';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { extname, join, resolve } from 'node:path';
import { inflateSync } from 'node:zlib';
import { chromium } from 'playwright';

const root = resolve(import.meta.dirname, '..');
const dist = resolve(root, 'dist');
const pagesDir = resolve(import.meta.dirname, 'pages');
const outDir = resolve(import.meta.dirname, 'out');
const LIVE = process.argv.includes('--live');

if (!existsSync(join(dist, 'manifest.json'))) {
  console.error('dist/ 가 없습니다. 먼저 npm run build');
  process.exit(1);
}

// ── 테스트 서버 (포트 두 개: 두 번째는 교차 출처 CSS 용) ─────────────────
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript' };
let crossPort = 0;
function startServer() {
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/slow.js') {
      await new Promise((r) => setTimeout(r, Number(url.searchParams.get('delay') ?? 1000)));
      res.writeHead(200, { 'content-type': 'text/javascript' }).end('');
      return;
    }
    const file = join(pagesDir, url.pathname.replace(/^\/+/, '') || 'light.html');
    if (!file.startsWith(pagesDir) || !existsSync(file)) {
      res.writeHead(404).end();
      return;
    }
    let body = await readFile(file);
    if (extname(file) === '.html') body = Buffer.from(body.toString('utf8').replaceAll('__CROSS_PORT__', String(crossPort)));
    res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store' });
    res.end(body);
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r({ server, port: server.address().port })));
}

// ── 색·픽셀 도우미 ──────────────────────────────────────────────
function rgbOf(css) {
  const m = /rgba?\(([^)]+)\)/.exec(css ?? '');
  if (!m) return null;
  const [r, g, b, a = 1] = m[1].split(/[\s,/]+/).filter(Boolean).map(Number);
  return { r, g, b, a };
}
const lin = (c) => ((c /= 255) <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const lum = (c) => (c ? 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b) : NaN);
const fmt = (c) => (c ? `rgb(${c.r},${c.g},${c.b})` : 'none');

/** Playwright 스크린샷(PNG, 8bit RGB/RGBA, 비인터레이스) 디코더 */
function decodePng(buf) {
  let pos = 8;
  let width = 0, height = 0, channels = 4;
  const idat = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('ascii', pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      channels = data[9] === 6 ? 4 : 3;
    } else if (type === 'IDAT') idat.push(data);
    pos += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const px = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)];
    for (let x = 0; x < stride; x++) {
      const v = raw[y * (stride + 1) + 1 + x];
      const a = x >= channels ? px[y * stride + x - channels] : 0;
      const b = y > 0 ? px[(y - 1) * stride + x] : 0;
      const c = x >= channels && y > 0 ? px[(y - 1) * stride + x - channels] : 0;
      let p = 0;
      if (f === 1) p = a;
      else if (f === 2) p = b;
      else if (f === 3) p = (a + b) >> 1;
      else if (f === 4) {
        const q = a + b - c;
        const pa = Math.abs(q - a), pb = Math.abs(q - b), pc = Math.abs(q - c);
        p = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      px[y * stride + x] = (v + p) & 255;
    }
  }
  return {
    width,
    height,
    at(x, y) {
      const i = Math.round(y) * stride + Math.round(x) * channels;
      return { r: px[i], g: px[i + 1], b: px[i + 2] };
    },
  };
}

async function shot(page, name, opts = {}) {
  const buf = await page.screenshot({ path: join(outDir, `${name}.png`), ...opts });
  return decodePng(buf);
}

/** --remote-debugging-port=0 으로 띄운 브라우저의 디버깅 대상 목록 */
async function debugTargets(userDataDir) {
  const [port] = (await readFile(join(userDataDir, 'DevToolsActivePort'), 'utf8')).split('\n');
  return (await fetch(`http://127.0.0.1:${port}/json`)).json();
}

/** 디버깅 대상(사이드 패널처럼 Playwright 가 페이지로 잡지 않는 문서)에서 식을 평가한다. 대상이 없으면 null */
async function evalInTarget(userDataDir, match, expression) {
  const t = (await debugTargets(userDataDir)).find(match);
  if (!t) return null;
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  const res = await new Promise((r) => {
    ws.onmessage = (m) => { const d = JSON.parse(m.data); if (d.id === 1) r(d); };
    ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, returnByValue: true } }));
    setTimeout(() => r({}), 3000);
  });
  ws.close();
  return res.result?.result?.value ?? null;
}

/** fn() 의 값이 ok 를 만족할 때까지 기다린다. 시간이 지나면 마지막 값 */
async function waitValue(fn, ok, timeout) {
  const end = Date.now() + timeout;
  let v;
  do {
    v = await fn().catch(() => null);
    if (ok(v)) return v;
    await new Promise((r) => setTimeout(r, 100));
  } while (Date.now() < end);
  return v;
}

/** service worker 의 오류 로그를 모은다. "Unchecked runtime.lastError" 는 확장 오류 목록에 쌓이는 것과 같다 */
async function watchWorkerLog(userDataDir, swUrl) {
  const list = await debugTargets(userDataDir);
  const target = list.find((t) => t.url === swUrl);
  const logs = [];
  if (!target) return { logs, close() {} };
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data);
    if (d.method === 'Log.entryAdded' && d.params.entry.level === 'error') logs.push(d.params.entry.text);
    if (d.method === 'Runtime.exceptionThrown') logs.push(d.params.exceptionDetails.exception?.description ?? d.params.exceptionDetails.text);
  };
  ws.send(JSON.stringify({ id: 1, method: 'Log.enable' }));
  ws.send(JSON.stringify({ id: 2, method: 'Runtime.enable' }));
  return { logs, close: () => ws.close() };
}

// ── 판정 기록 ───────────────────────────────────────────────────
const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
}
const DARK = 0.05; // 배경: 이보다 어두워야
const LIGHT = 0.35; // 글자: 이보다 밝아야

// ── 실행 ────────────────────────────────────────────────────────
await rm(outDir, { recursive: true, force: true });
await mkdir(outDir, { recursive: true });
const main = await startServer();
const cross = await startServer();
crossPort = cross.port;
const BASE = `http://127.0.0.1:${main.port}`;

const libDir = join(homedir(), '.cache/dusk-e2e-libs/root/usr/lib/x86_64-linux-gnu');
const env = existsSync(libDir)
  ? { ...process.env, LD_LIBRARY_PATH: [libDir, process.env.LD_LIBRARY_PATH].filter(Boolean).join(':') }
  : process.env;
const userDataDir = await mkdtemp(join(tmpdir(), 'dusk-e2e-'));
// 최근 Chromium 은 --load-extension 을 무시한다. DevTools 프로토콜(Extensions.loadUnpacked)로 올린다
const ctx = await chromium.launchPersistentContext(userDataDir, {
  channel: 'chromium', // 새 headless: 확장 지원
  headless: true,
  env,
  colorScheme: 'light',
  viewport: { width: 1100, height: 760 },
  ignoreDefaultArgs: ['--disable-extensions'],
  // remote-debugging-port: service worker 콘솔을 따로 붙어 본다 (Playwright 는 확장 오류 로그를 넘겨주지 않는다)
  args: ['--enable-unsafe-extension-debugging', '--remote-debugging-port=0'],
});
try {
  const cdp = await ctx.browser().newBrowserCDPSession();
  await cdp.send('Extensions.loadUnpacked', { path: dist });
} catch (err) {
  console.error(`확장 로드 실패: ${err.message}`);
  await ctx.close();
  process.exit(1);
}
// 페이지마다 <html data-dusk> 가 처음 생긴 시각을 남긴다 (성능 참고)
await ctx.addInitScript(() => {
  const t0 = performance.now();
  new MutationObserver((_, o) => {
    const v = document.documentElement?.getAttribute('data-dusk');
    if (v && !window.__duskAt) {
      window.__duskAt = { value: v, ms: Math.round(performance.now() - t0) };
      o.disconnect();
    }
  }).observe(document, { attributes: true, subtree: true, attributeFilter: ['data-dusk'] });
});

const failExit = async (msg) => {
  console.error(msg);
  await ctx.close();
  process.exit(1);
};

let swLog = { logs: [], close() {} };
try {
  let [sw] = ctx.serviceWorkers();
  sw ??= await ctx.waitForEvent('serviceworker', { timeout: 15000 });
  const extId = new URL(sw.url()).host;
  swLog = await watchWorkerLog(userDataDir, sw.url());

  const getSettings = () => sw.evaluate(async () => (await chrome.storage.local.get('settings')).settings);
  const putSettings = (s) => sw.evaluate((v) => chrome.storage.local.set({ settings: v }), s);
  // 툴바 아이콘을 몇 번, 어떤 형식으로 바꾸는지 센다 (아이콘 판정과 무관한 설정 변경에는 다시 그리지 않아야 한다)
  await sw.evaluate(() => {
    const calls = (globalThis.__duskIconCalls = []);
    const original = chrome.action.setIcon.bind(chrome.action);
    chrome.action.setIcon = (details, cb) => {
      calls.push(details.imageData ? 'imageData' : 'path');
      return original(details, cb);
    };
  });
  const iconCalls = () => sw.evaluate(() => [...globalThis.__duskIconCalls]);
  const registeredScripts = () => sw.evaluate(() => chrome.scripting.getRegisteredContentScripts());

  // 0) 기본값: 어느 사이트에도 적용하지 않는다. 사이트에서 켜고 바꾼 테마는 그 사이트에 저장된다
  {
    const installed = await waitValue(getSettings, (v) => !!v, 5000);
    check('기본: 설치 직후 "모든 사이트 적용"이 꺼져 있다', installed?.applyByDefault === false && installed?.version === 2, JSON.stringify(installed));
    await new Promise((r) => setTimeout(r, 300));
    const none = await registeredScripts();
    check('기본: 깜빡임 방지 CSS 를 어느 사이트에도 등록하지 않는다', none.length === 0, JSON.stringify(none));

    const p = await ctx.newPage();
    await p.goto(`${BASE}/light.html`);
    await p.waitForFunction(() => document.documentElement.dataset.dusk === 'off', null, { timeout: 10000 });
    const bg0 = await p.evaluate(() => getComputedStyle(document.body).backgroundColor);
    check('기본: 켜지 않은 사이트는 원래 흰색 그대로', bg0 === 'rgb(255, 255, 255)', bg0);

    const tabId = (await sw.evaluate(() => chrome.tabs.query({}))).find((t) => t.url?.startsWith(BASE) && t.url.endsWith('light.html'))?.id;
    const pop = await ctx.newPage();
    await pop.goto(`chrome-extension://${extId}/popup/index.html?tab=${tabId}`);
    await pop.waitForFunction(() => !document.querySelector('.app').classList.contains('loading'), null, { timeout: 5000 });
    const offText = await pop.textContent('#status');
    check('기본: 패널이 "꺼짐"으로 보이고 사이트 스위치가 꺼져 있다', /꺼짐/.test(offText) && !(await pop.isChecked('#site')), offText);

    await pop.click('.site .switch');
    await p.waitForFunction(() => document.documentElement.dataset.dusk === 'on', null, { timeout: 10000 });
    const onBg = rgbOf(await p.evaluate(() => getComputedStyle(document.body).backgroundColor));
    check('사이트 켜기: 바로 어두워진다', lum(onBg) < DARK, fmt(onBg));
    check('사이트 켜기: 이 사이트가 설정에 저장된다', (await getSettings()).sites['127.0.0.1'] === 'on', JSON.stringify((await getSettings()).sites));
    const reg = await waitValue(registeredScripts, (v) => v?.[0]?.matches?.includes('*://127.0.0.1/*'), 3000);
    // Chrome 은 matches 순서를 보장하지 않는다
    check('사이트 켜기: 깜빡임 방지 CSS 는 켠 사이트에만', [...(reg?.[0]?.matches ?? [])].sort().join() === '*://*.127.0.0.1/*,*://127.0.0.1/*', JSON.stringify(reg?.[0]?.matches));

    // 패널에서 밝기·모드를 바꾸면 이 사이트 테마로 저장된다
    await pop.evaluate(() => {
      const input = document.querySelector('#brightness');
      input.value = '80';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await pop.click('#mode button[data-v="filter"]');
    await p.waitForFunction(() => document.querySelector('[data-dusk-style="filter"]'), null, { timeout: 5000 });
    const saved = await waitValue(getSettings, (v) => v?.siteThemes?.['127.0.0.1']?.brightness === 80, 3000);
    check(
      '사이트 테마: 바꾼 밝기·모드가 이 사이트에 저장되고 기본 테마는 그대로',
      saved?.siteThemes?.['127.0.0.1']?.mode === 'filter' && saved?.theme?.brightness === 100 && saved?.theme?.mode === 'dynamic',
      JSON.stringify({ site: saved?.siteThemes, theme: saved?.theme }),
    );
    const filterCss = await p.evaluate(() => getComputedStyle(document.documentElement).filter);
    check('사이트 테마: 페이지에 이 사이트 밝기(80%)가 적용된다', /brightness\(0\.8\)/.test(filterCss), filterCss);
    check('패널: 사이트 테마가 있으면 "이 사이트 테마 초기화"가 보인다', (await pop.isVisible('#reset')) && /이 사이트/.test(await pop.textContent('#reset')));

    // 다른 사이트(localhost)는 여전히 꺼져 있다
    const other = await ctx.newPage();
    await other.goto(`http://localhost:${main.port}/light.html`);
    await other.waitForFunction(() => document.documentElement.dataset.dusk === 'off', null, { timeout: 10000 });
    check('다른 사이트: 켜지 않은 사이트는 꺼진 그대로', true);
    await other.close();

    // 껐다 다시 켜면 저장한 사이트 테마로 돌아온다
    await pop.click('.site .switch');
    await p.waitForFunction(() => document.documentElement.dataset.dusk === 'off', null, { timeout: 5000 });
    const afterOff = await getSettings();
    check('사이트 끄기: 켜기 규칙은 지우고 사이트 테마는 남긴다', !afterOff.sites['127.0.0.1'] && afterOff.siteThemes['127.0.0.1']?.brightness === 80, JSON.stringify(afterOff));
    await pop.click('.site .switch');
    await p.waitForFunction(() => document.querySelector('[data-dusk-style="filter"]'), null, { timeout: 5000 });
    check('사이트 다시 켜기: 저장한 테마(필터 모드)로 돌아온다', true);

    await pop.click('#reset');
    await p.waitForFunction(() => document.querySelector('[data-dusk-style="override"]'), null, { timeout: 5000 });
    const reset = await getSettings();
    check('사이트 테마 초기화: 이 사이트 테마를 지우고 기본 테마(동적)로', !reset.siteThemes['127.0.0.1'], JSON.stringify(reset.siteThemes));
    await pop.close();
    await p.close();

    // 아래 테스트는 "모든 사이트 적용" 모드에서 엔진을 검사한다
    await putSettings({ ...reset, applyByDefault: true, sites: {}, siteThemes: {} });
  }

  // 1) 깜빡임 방지 CSS 등록 확인
  // 앞 단계(사이트 켜기)의 등록이 남아 있을 수 있어, 비어 있지 않은 것이 아니라 <all_urls> 로 바뀔 때까지 기다린다
  const registered =
    (await waitValue(() => sw.evaluate(() => chrome.scripting.getRegisteredContentScripts()), (v) => v?.[0]?.matches?.includes('<all_urls>'), 5000)) ?? [];
  check(
    'background 가 깜빡임 방지 CSS 를 모든 사이트에 등록',
    registered[0]?.matches?.includes('<all_urls>') && registered[0]?.css?.includes('fallback.css'),
    JSON.stringify(registered[0]?.matches),
  );

  // 2) 동적 모드: 흰 배경 테스트 페이지
  const page = await ctx.newPage();
  await page.goto(`${BASE}/light.html`);
  await page.waitForFunction(() => document.documentElement.dataset.dusk === 'on', null, { timeout: 10000 });
  await page.waitForTimeout(700); // insertRule(300ms 후) 반영 대기
  const timing = await page.evaluate(() => window.__duskAt);
  console.log(`      data-dusk="${timing?.value}" 까지 ${timing?.ms}ms`);

  const styles = await page.evaluate(() => {
    const q = (sel) => {
      if (!sel.includes('>>>')) return document.querySelector(sel);
      const [host, inner] = sel.split('>>>').map((s) => s.trim());
      return document.querySelector(host)?.shadowRoot?.querySelector(inner);
    };
    const out = {};
    for (const sel of [
      'body', '#same', '#cross', '#cross-imported', '#imported', '#var', '#var a', '#tuple', '#rgb-tuple', '#btn',
      '#shorthand', '#gradient', '#media', '#layer', '#nested', '#inline', '#legacy', '#font', '#svgpath',
      '#cssinjs', 'x-card >>> .in', 'x-adopted >>> .in', '#img',
    ]) {
      const el = q(sel);
      if (!el) {
        out[sel] = null;
        continue;
      }
      const cs = getComputedStyle(el);
      out[sel] = { bg: cs.backgroundColor, fg: cs.color, fill: cs.fill, bgi: cs.backgroundImage, filter: cs.filter };
    }
    return out;
  });
  const bgDark = (sel) => {
    const c = rgbOf(styles[sel]?.bg);
    check(`동적: ${sel} 배경이 어둡다`, lum(c) < DARK, fmt(c));
  };
  const fgLight = (sel) => {
    const c = rgbOf(styles[sel]?.fg);
    check(`동적: ${sel} 글자가 밝다`, lum(c) > LIGHT, fmt(c));
  };
  for (const sel of ['body', '#same', '#cross', '#cross-imported', '#imported', '#var', '#tuple', '#media', '#layer',
    '#nested', '#inline', '#cssinjs', 'x-card >>> .in', 'x-adopted >>> .in']) {
    bgDark(sel);
    fgLight(sel);
  }
  bgDark('#shorthand');
  bgDark('#legacy');
  fgLight('#font');
  fgLight('#var a');
  {
    const c = rgbOf(styles['#rgb-tuple']?.bg);
    check('동적: rgb 채널 변수(Bootstrap 형식) 색이 어두운 파랑으로', c && lum(c) < 0.1 && c.b > c.r, `${styles['#rgb-tuple']?.bg}`);
    const btn = rgbOf(styles['#btn']?.bg);
    check('동적: 파란 버튼은 어두운 파랑 (색조 유지)', btn && btn.b > btn.r && btn.b > btn.g && lum(btn) < lum({ r: 26, g: 115, b: 232 }), fmt(btn));
    const grad = styles['#gradient']?.bgi ?? '';
    const stops = [...grad.matchAll(/rgba?\([^)]+\)/g)].map((m) => rgbOf(m[0]));
    check('동적: 그라데이션 색이 어둡다', stops.length > 0 && stops.every((s) => lum(s) < DARK), grad.slice(0, 80));
    const fill = rgbOf(styles['#svgpath']?.fill);
    check('동적: svg fill 속성이 밝다', lum(fill) > LIGHT, fmt(fill));
    check('동적: 이미지에는 필터를 걸지 않는다', styles['#img']?.filter === 'none', styles['#img']?.filter);
  }
  const frame = page.frames().find((f) => f.url().endsWith('frame.html'));
  const frameBg = frame && rgbOf(await frame.evaluate(() => getComputedStyle(document.body).backgroundColor));
  check('동적: iframe 안도 어둡다', lum(frameBg) < DARK, fmt(frameBg));
  {
    const img = await shot(page, 'dynamic-light', { fullPage: false });
    const corner = img.at(img.width - 6, img.height - 6);
    check('동적: 화면 아래 빈 영역(캔버스) 픽셀이 어둡다', lum(corner) < DARK, fmt(corner));
  }

  // 3) 원래 어두운 페이지는 건드리지 않는다
  const dark = await ctx.newPage();
  await dark.goto(`${BASE}/dark.html`);
  await dark.waitForFunction(() => document.documentElement.dataset.dusk, null, { timeout: 10000 });
  await dark.waitForTimeout(500);
  const darkState = await dark.evaluate(() => ({
    attr: document.documentElement.dataset.dusk,
    body: getComputedStyle(document.body).backgroundColor,
    card: getComputedStyle(document.getElementById('card')).backgroundColor,
    ours: document.querySelectorAll('[data-dusk-style]').length,
  }));
  check('감지: 어두운 페이지는 data-dusk="off" 이고 우리 스타일이 없다', darkState.attr === 'off' && darkState.ours === 0, JSON.stringify(darkState));
  check('감지: 어두운 페이지 색이 그대로', darkState.body === 'rgb(17, 17, 17)' && darkState.card === 'rgb(28, 28, 28)', `${darkState.body} / ${darkState.card}`);

  // 4) 느린 페이지: content script 준비 전에도 깜빡임 방지 CSS 로 어둡다
  const slow = await ctx.newPage();
  const slowNav = slow.goto(`${BASE}/slow.html`, { waitUntil: 'commit' });
  await slow.waitForSelector('#box', { state: 'attached', timeout: 10000 });
  await slow.waitForTimeout(300);
  const during = await slow.evaluate(() => ({
    attr: document.documentElement.getAttribute('data-dusk'),
    body: getComputedStyle(document.body).backgroundColor,
    ready: document.readyState,
  }));
  const slowImg = await shot(slow, 'slow-loading');
  const slowPx = slowImg.at(40, 40);
  check('깜빡임 방지: DOMContentLoaded 전에도 화면이 어둡다', during.ready === 'loading' && lum(slowPx) < DARK, `${JSON.stringify(during)} pixel=${fmt(slowPx)}`);
  await slowNav;
  await slow.waitForFunction(() => document.documentElement.dataset.dusk === 'on', null, { timeout: 10000 });
  const after = rgbOf(await slow.evaluate(() => getComputedStyle(document.getElementById('box')).backgroundColor));
  check('깜빡임 방지: 로드 후 실제 테마로 넘어간다', lum(after) < DARK, fmt(after));
  await slow.close();

  // 5) 팝업: 상태 표시와 사이트 끄기/켜기
  const tabs = await sw.evaluate(() => chrome.tabs.query({}));
  const tabOf = (suffix) => tabs.find((t) => t.url?.endsWith(suffix))?.id;
  const popup = await ctx.newPage();
  await popup.setViewportSize({ width: 360, height: 640 });
  await popup.goto(`chrome-extension://${extId}/popup/index.html?tab=${tabOf('light.html')}`);
  await popup.waitForFunction(() => document.querySelector('#status span')?.textContent?.includes('적용'), null, { timeout: 5000 });
  check('패널: 흰 페이지 상태가 "적용 중"', true, await popup.textContent('#status'));
  await popup.locator('.app').screenshot({ path: join(outDir, 'popup.png') });
  await popup.click('.site .switch');
  await page.waitForFunction(() => document.documentElement.dataset.dusk === 'off', null, { timeout: 5000 });
  const offBg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  check('패널: 이 사이트 끄기 → 페이지가 원래 흰색으로', offBg === 'rgb(255, 255, 255)', offBg);
  const offRules = (await getSettings()).sites;
  check('패널: 끄기가 설정에 저장된다', offRules['127.0.0.1'] === 'off', JSON.stringify(offRules));
  let excluded = [];
  for (let i = 0; i < 30 && !excluded.includes('*://127.0.0.1/*'); i++) {
    await page.waitForTimeout(100);
    excluded = (await sw.evaluate(() => chrome.scripting.getRegisteredContentScripts()))[0]?.excludeMatches ?? [];
  }
  if (!excluded.length) console.log('      registered:', JSON.stringify(await sw.evaluate(() => chrome.scripting.getRegisteredContentScripts())));
  check('background: 끈 사이트가 깜빡임 방지 CSS 의 excludeMatches 에 들어간다', excluded.includes('*://127.0.0.1/*'), JSON.stringify(excluded));
  await popup.click('.site .switch');
  await page.waitForFunction(() => document.documentElement.dataset.dusk === 'on', null, { timeout: 5000 });
  const onBg = rgbOf(await page.evaluate(() => getComputedStyle(document.body).backgroundColor));
  check('패널: 다시 켜기 → 다시 어둡다', lum(onBg) < DARK, fmt(onBg));

  await popup.goto(`chrome-extension://${extId}/popup/index.html?tab=${tabOf('dark.html')}`);
  await popup.waitForTimeout(400);
  const darkPopup = { text: await popup.textContent('#status'), force: await popup.isVisible('#force') };
  check('패널: 어두운 사이트는 "그대로 둠" + 그래도 적용 버튼', /어두운/.test(darkPopup.text) && darkPopup.force, JSON.stringify(darkPopup));
  await popup.locator('.app').screenshot({ path: join(outDir, 'popup-dark-site.png') });

  // 바쁜 페이지: 상태 답이 늦어도 스위치는 설정대로 바로 보인다 (꺼진 모양으로 기다리지 않는다)
  const busy = await ctx.newPage();
  await busy.goto(`${BASE}/busy.html`);
  await busy.waitForFunction(() => document.documentElement.dataset.dusk === 'on', null, { timeout: 10000 });
  const busyTab = (await sw.evaluate(() => chrome.tabs.query({}))).find((t) => t.url?.endsWith('busy.html'))?.id;
  await busy.evaluate(() => new Promise((r) => setTimeout(r, 990))); // 다음 0.8초 바쁜 구간 직전에 팝업을 연다
  const opened = Date.now();
  await popup.goto(`chrome-extension://${extId}/popup/index.html?tab=${busyTab}`);
  const shown = await popup
    .waitForFunction(() => !document.querySelector('.app').classList.contains('loading') && document.querySelector('#enabled').checked && document.querySelector('#site').checked, null, { timeout: 300, polling: 10 })
    .then(() => popup.evaluate(() => document.querySelector('#status span').textContent))
    .catch(() => null);
  check('패널: 바쁜 페이지에서도 0.3초 안에 스위치가 켜진 모양으로 보인다', shown !== null, `${Date.now() - opened}ms, 상태 줄 "${shown}"`);
  await popup.waitForFunction(() => document.querySelector('#status span')?.textContent?.includes('적용'), null, { timeout: 5000 }).catch(() => {});
  check('패널: 바쁜 페이지도 답이 오면 상태 줄이 "적용 중"', /적용/.test(await popup.textContent('#status')), `${Date.now() - opened}ms`);
  await busy.close();

  // 5-2) 툴바 아이콘·단축키 → 설정 화면을 페이지 오른쪽 위에 띄운다.
  //      팝업은 새 창이라 새 창이 느린 PC 에서 10초 넘게 걸리고, 사이드 패널은 페이지 폭을 줄인다
  const manifest = JSON.parse(await readFile(join(dist, 'manifest.json'), 'utf8'));
  check(
    '패널: 아이콘에 팝업이 없고, 설정 화면을 페이지에 띄울 수 있다 (manifest)',
    !manifest.action.default_popup && manifest.web_accessible_resources?.[0]?.resources?.includes('popup/index.html') && manifest.side_panel?.default_path === 'popup/index.html',
    JSON.stringify({ war: manifest.web_accessible_resources?.[0]?.resources, side: manifest.side_panel }),
  );
  const keys = Object.fromEntries((await sw.evaluate(() => chrome.commands.getAll())).map((c) => [c.name, c.shortcut]));
  check(
    '단축키: 이 사이트는 Ctrl+Shift+S, 설정·전체는 기본 단축키가 없다',
    keys['toggle-site'] === 'Ctrl+Shift+S' && !keys._execute_action && !keys['toggle-global'],
    JSON.stringify(keys),
  );
  const iconTitle = await waitValue(() => sw.evaluate(() => chrome.action.getTitle({})), (t) => t.includes('Ctrl+Shift+S'), 3000);
  check('단축키: 아이콘에 마우스를 올리면 단축키가 보인다', iconTitle === 'Dusk 다크 모드 · 이 사이트 켜기/끄기 (Ctrl+Shift+S)', iconTitle);
  const bcdp = await ctx.browser().newBrowserCDPSession();
  const tabTarget = async (suffix) => (await bcdp.send('Target.getTargets', { filter: [{ type: 'tab' }] })).targetInfos.find((t) => t.url.endsWith(suffix));
  const clickIcon = async (suffix) => bcdp.send('Extensions.triggerAction', { id: extId, targetId: (await tabTarget(suffix)).targetId });
  const panelFrame = (p) => p.frames().find((f) => f.url().includes('overlay=1'));
  const panelStatus = async (p) => {
    const f = panelFrame(p);
    return f ? f.evaluate(() => { const a = document.querySelector('.app'); return a && !a.classList.contains('loading') ? document.querySelector('#status span').textContent : null; }) : null;
  };
  const panelBox = (p) =>
    p.evaluate(() => {
      const h = document.querySelector('dusk-panel');
      if (!h) return null;
      const r = h.getBoundingClientRect();
      return { x: r.x, y: r.y, w: r.width, h: r.height, cw: document.documentElement.clientWidth, vh: innerHeight, vw: innerWidth };
    });
  const panelOpen = (p) => waitValue(() => panelStatus(p), (v) => !!v, 5000);
  const panelClosed = async (p) => (await waitValue(() => panelBox(p), (b) => b === null, 3000)) === null;

  await page.bringToFront();
  const widthBefore = await page.evaluate(() => innerWidth);
  const clicked = Date.now();
  await clickIcon('light.html');
  const shownText = await waitValue(() => panelStatus(page), (v) => v?.includes('적용 중'), 5000);
  const openedMs = Date.now() - clicked;
  const box = await panelBox(page);
  check(
    '패널: 아이콘을 누르면 페이지 오른쪽 위에 설정 화면이 뜬다',
    !!shownText?.includes('적용 중') && !!box && Math.abs(box.x + box.w - (box.cw - 8)) <= 1 && box.y === 8,
    `${openedMs}ms, "${shownText}", ${JSON.stringify(box)}`,
  );
  check('패널: 페이지 폭은 그대로다 (사이드 패널처럼 밀지 않는다)', box?.vw === widthBefore, `${widthBefore} → ${box?.vw}`);
  const appH = await panelFrame(page).evaluate(() => Math.ceil(document.querySelector('.app').getBoundingClientRect().height));
  const fitted = await waitValue(() => panelBox(page), (b) => b && Math.abs(b.h - Math.min(appH, b.vh - 16)) <= 1, 3000);
  check('패널: 높이가 설정 화면 내용에 맞는다', !!fitted && Math.abs(fitted.h - Math.min(appH, fitted.vh - 16)) <= 1, `내용 ${appH}px → 패널 ${fitted?.h}px`);
  const keysText = await panelFrame(page).evaluate(() => document.querySelector('#keys').textContent);
  check('패널: 단축키 안내가 Chrome 에 지정된 단축키로 나온다', keysText.trim() === 'Ctrl+Shift+S 이 사이트', keysText);
  await page.waitForTimeout(200);
  await shot(page, 'panel-overlay');

  await panelFrame(page).locator('body').press('Escape');
  check('패널: 패널 안에서 Esc 를 누르면 닫힌다', await panelClosed(page));
  await clickIcon('light.html');
  await panelOpen(page);
  await page.mouse.click(30, box.vh - 30);
  check('패널: 바깥(페이지)을 누르면 닫힌다', await panelClosed(page));
  await clickIcon('light.html');
  await panelOpen(page);
  {
    // 실제 마우스로 누른다 (Playwright 의 frame.click 은 닫힌 shadow root 안 iframe 을 가려진 것으로 본다)
    const b = await panelBox(page);
    const r = await panelFrame(page).evaluate(() => document.querySelector('#close').getBoundingClientRect().toJSON());
    await page.mouse.click(b.x + r.x + r.width / 2, b.y + r.y + r.height / 2);
  }
  check('패널: 닫기 버튼으로 닫힌다', await panelClosed(page));
  await clickIcon('light.html');
  await panelOpen(page);
  await clickIcon('light.html');
  check('패널: 아이콘을 다시 누르면 닫힌다', await panelClosed(page));

  // 6) 테마 변경: 밝기 슬라이더 값이 즉시 반영
  const before = lum(onBg);
  const s1 = await getSettings();
  const iconsBefore = await iconCalls();
  await putSettings({ ...s1, theme: { ...s1.theme, brightness: 70 } });
  await page.waitForTimeout(500);
  const iconsAfter = await iconCalls();
  check(
    '아이콘: 이미지 파일 경로 대신 미리 만든 ImageData 를 넘긴다',
    iconsBefore.length > 0 && iconsBefore.every((k) => k === 'imageData'),
    `${iconsBefore.length}회 ${[...new Set(iconsBefore)].join(',')}`,
  );
  check('아이콘: 밝기만 바꾸면 다시 그리지 않는다', iconsAfter.length === iconsBefore.length, `${iconsBefore.length} → ${iconsAfter.length}`);
  const dimmed = rgbOf(await page.evaluate(() => getComputedStyle(document.getElementById('same')).color));
  const sameBefore = rgbOf(styles['#same'].fg);
  check('테마: 밝기 70% → 글자가 더 어두워진다', lum(dimmed) < lum(sameBefore), `${fmt(sameBefore)} → ${fmt(dimmed)} (body ${before.toFixed(3)})`);
  await putSettings({ ...s1, theme: { ...s1.theme, brightness: 100 } });

  // 7) 필터 모드
  await putSettings({ ...s1, theme: { ...s1.theme, mode: 'filter' } });
  await page.waitForFunction(() => document.querySelector('[data-dusk-style="filter"]'), null, { timeout: 5000 });
  await page.waitForTimeout(300);
  const filterInfo = await page.evaluate(() => ({
    html: getComputedStyle(document.documentElement).filter,
    img: getComputedStyle(document.getElementById('img')).filter,
    dynamicLeft: document.querySelectorAll('[data-dusk-style="override"], [data-dusk-i]').length,
  }));
  check('필터: html 에 반전 필터, 이미지는 다시 반전', /invert/.test(filterInfo.html) && /invert/.test(filterInfo.img), JSON.stringify(filterInfo));
  check('필터: 동적 모드 흔적이 남지 않는다', filterInfo.dynamicLeft === 0, String(filterInfo.dynamicLeft));
  {
    const img = await shot(page, 'filter-light');
    const box = await page.locator('#img').boundingBox();
    const red = img.at(box.x + box.width / 2, box.y + box.height / 2);
    const bg = img.at(img.width - 6, img.height - 6);
    check('필터: 화면 픽셀이 어둡다', lum(bg) < DARK, fmt(bg));
    check('필터: 이미지(빨간 사각형)는 원래 색', red.r > 150 && red.g < 100 && red.b < 100, fmt(red));
  }
  {
    // 필터 모드는 <html> 전체를 반전한다. 페이지 위에 띄운 설정 화면은 다시 반전해 원래(어두운) 색이어야 한다
    await page.bringToFront();
    await clickIcon('light.html');
    await panelOpen(page);
    await page.waitForTimeout(300);
    const b = await panelBox(page);
    const img = await shot(page, 'filter-panel');
    const px = img.at(b.x + 4, b.y + b.h / 2); // 설정 화면 가장자리 여백 (배경색)
    check('필터: 페이지 위 설정 화면은 반전되지 않는다 (어둡다)', lum(px) < DARK, fmt(px));
    await clickIcon('light.html');
    await panelClosed(page);
  }
  await putSettings({ ...s1, theme: { ...s1.theme, mode: 'dynamic' } });
  await page.waitForFunction(() => document.querySelector('[data-dusk-style="override"]'), null, { timeout: 5000 });
  check('필터 → 동적 전환이 다시 적용된다', true);

  // 8) 실제 사이트처럼 꾸민 샘플: 적용 전/후 스크린샷 (사람이 눈으로 보는 용도)
  {
    const p = await ctx.newPage();
    const s = await getSettings();
    await putSettings({ ...s, sites: { '127.0.0.1': 'off' } });
    await p.goto(`${BASE}/sample.html`);
    await p.waitForFunction(() => document.documentElement.dataset.dusk === 'off', null, { timeout: 5000 });
    await shot(p, 'sample-before');
    await putSettings({ ...s, sites: {} });
    await p.waitForFunction(() => document.documentElement.dataset.dusk === 'on', null, { timeout: 5000 });
    await p.waitForTimeout(300);
    const img = await shot(p, 'sample-after');
    const px = img.at(img.width - 20, 400);
    check('샘플: 적용 후 본문 영역 픽셀이 어둡다', lum(px) < DARK, fmt(px));
    await putSettings({ ...s, theme: { ...s.theme, mode: 'filter' } });
    await p.waitForFunction(() => document.querySelector('[data-dusk-style="filter"]'), null, { timeout: 5000 });
    await p.waitForTimeout(300);
    await shot(p, 'sample-filter');
    await putSettings({ ...s });
    await p.close();
  }

  // 8-2) content script 가 못 들어가는 페이지(chrome://)는 사이드 패널로 연다. 사이드 패널은 활성 탭을 따라간다
  {
    const ver = await ctx.newPage();
    await ver.goto('chrome://version');
    const isSidePanel = (t) => t.url === `chrome-extension://${extId}/popup/index.html`; // ?tab= 으로 연 것은 빼고
    await clickIcon('chrome://version/');
    const sideOpened = await waitValue(async () => (await debugTargets(userDataDir)).some(isSidePanel), (v) => v === true, 5000);
    check('패널: chrome:// 페이지에서는 사이드 패널로 연다', sideOpened === true);
    await page.bringToFront();
    const followed = await waitValue(
      () => evalInTarget(userDataDir, isSidePanel, `(() => { const a = document.querySelector('.app'); return a && !a.classList.contains('loading') ? document.querySelector('#status span').textContent : null })()`),
      (v) => v?.includes('적용 중'),
      5000,
    );
    check('패널: 사이드 패널은 다른 탭으로 옮기면 그 탭 상태로 바뀐다', !!followed?.includes('적용 중'), `"${followed}"`);
    await sw.evaluate(async () => {
      const w = await chrome.windows.getLastFocused();
      await chrome.sidePanel.close?.({ windowId: w.id });
    }).catch(() => {});
    await ver.close();
  }

  // 9) 탭을 열자마자 닫기: 아이콘을 바꾸려던 탭이 사라져도 오류 목록에 쌓이지 않는다
  for (let i = 0; i < 25; i++) {
    const p = await ctx.newPage();
    p.goto(`${BASE}/light.html`).catch(() => {});
    await new Promise((r) => setTimeout(r, i % 5));
    await p.close();
  }
  await new Promise((r) => setTimeout(r, 1500));
  const lastErrors = swLog.logs.filter((l) => /runtime\.lastError|Uncaught/.test(l));
  check('background: 탭을 열자마자 닫아도 service worker 오류가 없다 (테스트 전체)', lastErrors.length === 0, lastErrors.length ? `${lastErrors.length}개: ${lastErrors[0]}` : '0개');

  // 10) 실제 사이트 (선택)
  if (LIVE) {
    const sites = [
      ['wikipedia', 'https://en.wikipedia.org/wiki/Dark_mode'],
      ['hn', 'https://news.ycombinator.com/'],
      ['mdn', 'https://developer.mozilla.org/en-US/docs/Web/CSS/color-scheme'],
      ['naver', 'https://www.naver.com/'],
      ['github', 'https://github.com/microsoft/TypeScript'],
    ];
    for (const [name, url] of sites) {
      const p = await ctx.newPage();
      try {
        await p.goto(url, { waitUntil: 'load', timeout: 30000 });
        await p.waitForFunction(() => document.documentElement.dataset.dusk, null, { timeout: 10000 });
        await p.waitForTimeout(1500);
        const info = await p.evaluate(() => ({ at: window.__duskAt, attr: document.documentElement.dataset.dusk, n: document.querySelectorAll('[data-dusk-style]').length }));
        const img = await shot(p, `live-${name}`);
        const px = img.at(img.width / 2, img.height - 20);
        console.log(`LIVE  ${name}: data-dusk=${info.attr} 스타일 ${info.n}개, 첫 표시 ${info.at?.ms}ms, 아래쪽 픽셀 ${fmt(px)}`);
      } catch (err) {
        console.log(`LIVE  ${name}: 건너뜀 (${String(err).split('\n')[0]})`);
      }
      await p.close();
    }
  }
} catch (err) {
  await failExit(`E2E 중단: ${err?.stack ?? err}`);
}

swLog.close();
await ctx.close();
main.server.close();
cross.server.close();
await rm(userDataDir, { recursive: true, force: true });
const failed = results.filter((r) => !r.ok);
await writeFile(join(outDir, 'result.json'), JSON.stringify(results, null, 2));
console.log(`\n${results.length - failed.length}/${results.length} passed. 스크린샷: e2e/out/`);
process.exit(failed.length ? 1 : 0);
