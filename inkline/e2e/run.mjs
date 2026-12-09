// E2E: 빌드한 확장(dist/)을 Chromium 에 올리고, 툴바 아이콘으로 켠 뒤 마우스로 선을 그어
// SVG 요소와 스크린샷 픽셀로 판정한다.
// headless Chromium 은 CDP 로 보낸 키 입력을 확장 단축키로 처리하지 않는다. 그래서 켜기는
// 아이콘 클릭(CDP Extensions.triggerAction)으로 한다: 단축키와 같은 함수를 부르고 activeTab 도 똑같이 준다.
// 단축키 쪽은 chrome.commands.getAll() 로 키가 실제로 잡혔는지만 확인한다.
// 사용: npm run build && npm run e2e     결과 스크린샷: e2e/out/*.png
import http from 'node:http';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { extname, join, resolve } from 'node:path';
import { inflateSync } from 'node:zlib';
import { chromium } from 'playwright';

const root = resolve(import.meta.dirname, '..');
const dist = resolve(root, 'dist');
const pagesDir = resolve(import.meta.dirname, 'pages');
const outDir = resolve(import.meta.dirname, 'out');
const SHORTCUT = 'Ctrl+Shift+X';

if (!existsSync(join(dist, 'manifest.json'))) {
  console.error('dist/ 가 없습니다. 먼저 npm run build');
  process.exit(1);
}

// ── 테스트 서버 ────────────────────────────────────────────────
function startServer() {
  const server = http.createServer(async (req, res) => {
    const file = join(pagesDir, new URL(req.url, 'http://x').pathname.replace(/^\/+/, '') || 'light.html');
    if (!file.startsWith(pagesDir) || !existsSync(file)) return void res.writeHead(404).end();
    res.writeHead(200, { 'content-type': extname(file) === '.html' ? 'text/html; charset=utf-8' : 'text/plain', 'cache-control': 'no-store' });
    res.end(await readFile(file));
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r({ server, port: server.address().port })));
}

// ── 픽셀 ───────────────────────────────────────────────────────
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
    at(x, y) {
      const i = Math.round(y) * stride + Math.round(x) * channels;
      return { r: px[i], g: px[i + 1], b: px[i + 2] };
    },
  };
}
const shot = async (page, name) => decodePng(await page.screenshot({ path: join(outDir, `${name}.png`) }));
const fmt = (c) => `rgb(${c.r},${c.g},${c.b})`;
const near = (c, hex, tol = 40) => {
  const n = parseInt(hex.slice(1), 16);
  return Math.abs(c.r - (n >> 16)) <= tol && Math.abs(c.g - ((n >> 8) & 255)) <= tol && Math.abs(c.b - (n & 255)) <= tol;
};
const lum = (c) => (0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b) / 255;

// ── 판정 기록 ───────────────────────────────────────────────────
const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
}

// ── 페이지 조작 도우미 ──────────────────────────────────────────
// Inkline 은 shadow root 를 닫아 둔다. page.evaluate·Playwright 선택자로는 안이 안 보이므로
// CDP DOM.getDocument({ pierce: true }) 로 닫힌 root 까지 읽고, 누를 위치는 DOM.getBoxModel 로 얻는다.
const sessions = new WeakMap();
async function cdpOf(page) {
  if (!sessions.has(page)) sessions.set(page, await page.context().newCDPSession(page));
  return sessions.get(page);
}
function* walk(n) {
  yield n;
  for (const c of n.children ?? []) yield* walk(c);
  for (const r of n.shadowRoots ?? []) yield* walk(r);
}
const attr = (n, name) => {
  const a = n?.attributes ?? [];
  for (let i = 0; i < a.length; i += 2) if (a[i] === name) return a[i + 1];
  return null;
};
const hasClass = (n, c) => (attr(n, 'class') ?? '').split(' ').includes(c);

/** 닫힌 shadow root 안: 선(path) 목록, 도구 막대 노드 */
async function inspect(page) {
  const { root } = await (await cdpOf(page)).send('DOM.getDocument', { depth: -1, pierce: true });
  const all = [...walk(root)];
  const inside = (host) => (host?.shadowRoots ?? []).flatMap((r) => [...walk(r)]);
  const ink = (name) =>
    inside(all.find((n) => n.localName === 'inkline-ink' && attr(n, 'data-inkline') === name)).filter((n) => n.localName === 'path');
  const ui = inside(all.find((n) => n.localName === 'inkline-ui'));
  const find = (pred) => ui.find(pred) ?? null;
  return {
    pens: ink('pen'),
    marks: ink('highlighter'),
    find,
    tool: attr(find((n) => attr(n, 'data-action') && attr(n, 'aria-pressed') === 'true'), 'data-action'),
    color: attr(find((n) => attr(n, 'data-color') && attr(n, 'aria-pressed') === 'true'), 'data-color'),
    barDark: hasClass(find((n) => hasClass(n, 'bar')), 'dark'),
  };
}

/** 그리기 화면 상태: 도구 막대가 보이는지, 눌린 도구, 선 개수, 형광펜 층 섞기 */
async function state(page) {
  const d = await inspect(page);
  const host = await page.evaluate(() => {
    const ui = document.querySelector('inkline-ui');
    const h = document.querySelector('inkline-ink[data-inkline="highlighter"]');
    return {
      visible: !!ui && getComputedStyle(ui).display !== 'none',
      blend: h ? `${getComputedStyle(h).mixBlendMode}/${getComputedStyle(h).opacity}` : null,
    };
  });
  return { ...host, tool: d.tool, pens: d.pens.length, marks: d.marks.length };
}

/** 도구 막대 안 노드의 화면 위치 */
async function boxOf(page, pred) {
  const node = (await inspect(page)).find(pred);
  if (!node) throw new Error('도구 막대에서 노드를 찾지 못함');
  const { model } = await (await cdpOf(page)).send('DOM.getBoxModel', { nodeId: node.nodeId });
  const [x1, y1, x2, , , y3] = model.border;
  return { x: x1, y: y1, width: x2 - x1, height: y3 - y1 };
}
async function clickUi(page, pred) {
  const b = await boxOf(page, pred);
  await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
}
const action = (name) => (n) => attr(n, 'data-action') === name;
const swatch = (id) => (n) => hasClass(n, 'swatch') && attr(n, 'data-color') === id;
const isBar = (n) => hasClass(n, 'bar');

async function waitFor(page, pred, ms = 3000) {
  const end = Date.now() + ms;
  let s = await state(page);
  while (!pred(s) && Date.now() < end) {
    await page.waitForTimeout(50);
    s = await state(page);
  }
  return s;
}

async function drag(page, from, to, { steps = 20, shift = false, wobble = 0, button = 'left' } = {}) {
  if (shift) await page.keyboard.down('Shift');
  await page.mouse.move(from.x, from.y);
  await page.mouse.down({ button });
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const dy = wobble ? Math.sin(t * Math.PI * 4) * wobble : 0;
    await page.mouse.move(from.x + (to.x - from.x) * t, from.y + (to.y - from.y) * t + dy);
  }
  await page.mouse.up({ button });
  if (shift) await page.keyboard.up('Shift');
}

/** 한 단락 글자 줄의 화면 위치 (첫 줄 가운데 높이) */
const lineOf = (page, id) =>
  page.evaluate((id) => {
    const r = document.getElementById(id).getClientRects()[0];
    const range = document.createRange();
    range.selectNodeContents(document.getElementById(id));
    const first = range.getClientRects()[0];
    return { left: r.left, right: r.right, top: first.top, bottom: first.bottom, mid: (first.top + first.bottom) / 2 };
  }, id);

// ── 실행 ────────────────────────────────────────────────────────
await rm(outDir, { recursive: true, force: true });
await mkdir(outDir, { recursive: true });
const { server, port } = await startServer();
const BASE = `http://127.0.0.1:${port}`;

// WSL 에 없는 Chromium 라이브러리 (Dusk E2E 와 같은 곳, CLAUDE.md 참고)
const libDir = join(homedir(), '.cache/dusk-e2e-libs/root/usr/lib/x86_64-linux-gnu');
const env = existsSync(libDir)
  ? { ...process.env, LD_LIBRARY_PATH: [libDir, process.env.LD_LIBRARY_PATH].filter(Boolean).join(':') }
  : process.env;
const userDataDir = await mkdtemp(join(tmpdir(), 'inkline-e2e-'));
// 최근 Chromium 은 --load-extension 을 무시한다. DevTools 프로토콜(Extensions.loadUnpacked)로 올린다
const ctx = await chromium.launchPersistentContext(userDataDir, {
  channel: 'chromium', // 새 headless: 확장 지원
  headless: true,
  env,
  colorScheme: 'light',
  viewport: { width: 1100, height: 700 },
  ignoreDefaultArgs: ['--disable-extensions'],
  args: ['--enable-unsafe-extension-debugging'],
});

try {
  const cdp = await ctx.browser().newBrowserCDPSession();
  await cdp.send('Extensions.loadUnpacked', { path: dist });
  let [sw] = ctx.serviceWorkers();
  sw ??= await ctx.waitForEvent('serviceworker', { timeout: 15000 });
  const extId = new URL(sw.url()).host;
  check('확장이 오류 없이 로드된다', true, extId);
  /** 툴바 아이콘 클릭 = 단축키와 같은 동작 */
  const clickIcon = async (page) => {
    const { targetInfos } = await cdp.send('Target.getTargets', { filter: [{ type: 'tab' }] });
    const tab = targetInfos.find((t) => t.url === page.url());
    await cdp.send('Extensions.triggerAction', { id: extId, targetId: tab.targetId });
  };

  const shortcut = await sw.evaluate(async () => (await chrome.commands.getAll()).find((c) => c.name === 'toggle-ink')?.shortcut);
  check(`단축키가 ${SHORTCUT} 로 잡힌다`, shortcut === SHORTCUT, shortcut || '없음');

  // ── 밝은 페이지 ──────────────────────────────────────────────
  const page = ctx.pages()[0] ?? (await ctx.newPage());
  await page.goto(`${BASE}/light.html`);
  await page.waitForTimeout(300);
  check('켜기 전에는 아무것도 넣지 않는다 (activeTab: 누른 탭에만)', (await page.$('inkline-ui')) === null);

  await clickIcon(page);
  // state() 는 도구 버튼(CDP DOM)을 먼저, 보이는지(evaluate)를 나중에 읽는다. 그 사이에 켜지면 '보임·도구 없음'으로
  // 읽히므로 둘 다 찰 때까지 기다린다 (확장은 도구를 정한 뒤 막대를 보여 준다)
  let s = await waitFor(page, (x) => x.visible && !!x.tool);
  check('아이콘(단축키)을 누르면 도구 막대가 뜬다', s.visible, JSON.stringify(s));
  check('처음 도구는 펜', s.tool === 'pen', s.tool);
  const ui = await inspect(page);
  const titles = [attr(ui.find(action('pen')), 'title'), attr(ui.find(action('eraser')), 'title'), attr(ui.find(swatch('red')), 'title')];
  check(
    '도구·색 버튼에 마우스를 올리면 키 설명이 보인다',
    titles[0]?.includes('도구 변경 (1)') && titles[1]?.includes('도구 변경 (3)') && titles[2] === '펜 빨강 · 색 변경 (Q)',
    titles.join(' | '),
  );
  const iconTitle = await sw.evaluate(() => chrome.action.getTitle({}));
  check(
    '아이콘에 마우스를 올리면 단축키와 그리기 키가 보인다',
    iconTitle === `Inkline 펜·형광펜 켜기/끄기 (${SHORTCUT}) · 도구 변경 1~3 · 색 변경 Q~R`,
    iconTitle,
  );
  check('밝은 페이지: 형광펜 층은 곱하기', s.blend === 'multiply/1', s.blend);

  // 펜: 왼쪽 빈 곳에 가로선
  await drag(page, { x: 60, y: 200 }, { x: 320, y: 200 });
  s = await state(page);
  check('펜으로 그으면 선이 하나 생긴다', s.pens === 1, `pens=${s.pens}`);
  let img = await shot(page, 'light-1-pen');
  const penPx = img.at(190, 200);
  check('펜 선 픽셀이 빨강', near(penPx, '#e5484d'), fmt(penPx));
  check('펜 선 밖은 그대로 흰색', near(img.at(190, 215), '#ffffff', 6), fmt(img.at(190, 215)));

  // 오른쪽 버튼으로 그으면 Shift 없이도 반듯한 직선. 확인 뒤 Ctrl+Z 로 되돌린다
  await drag(page, { x: 60, y: 260 }, { x: 320, y: 266 }, { button: 'right', wobble: 5 });
  s = await state(page);
  const pens = (await inspect(page)).pens;
  const rd = attr(pens[pens.length - 1], 'd');
  const rys = [...rd.matchAll(/(-?[\d.]+) (-?[\d.]+)/g)].map((m) => Number(m[2]));
  check('오른쪽 버튼으로 그으면 떨려도 반듯한 수평선', s.pens === 2 && /^M[\d. ]+L[\d. ]+$/.test(rd) && new Set(rys).size === 1, rd);
  await page.keyboard.press('Control+z');
  s = await state(page);
  check('오른쪽 버튼 직선도 Ctrl+Z 로 되돌린다', s.pens === 1, `pens=${s.pens}`);

  // 형광펜: 2 키로 바꾸고 첫 단락 첫 줄 위를 Shift 직선으로 (손 떨림 섞어서)
  await page.keyboard.press('2');
  s = await state(page);
  check('2 키로 형광펜', s.tool === 'highlighter', s.tool);
  const line = await lineOf(page, 'p0');
  await drag(page, { x: line.left + 4, y: line.mid }, { x: line.left + 300, y: line.mid + 6 }, { shift: true, wobble: 5 });
  s = await state(page);
  check('형광펜 선이 하나 생긴다', s.marks === 1, `marks=${s.marks}`);
  const d = attr((await inspect(page)).marks[0], 'd');
  const ys = [...d.matchAll(/(-?[\d.]+) (-?[\d.]+)/g)].map((m) => Number(m[2]));
  check('Shift 를 누르고 그으면 떨려도 반듯한 수평선', /^M[\d. ]+L[\d. ]+$/.test(d) && new Set(ys).size === 1, d);
  img = await shot(page, 'light-2-highlighter');
  // 줄 높이 안에서 글자 없는 곳(가장 밝은 픽셀)은 노랑, 글자(가장 어두운 픽셀)는 여전히 어둡다
  let brightest = null, darkest = null;
  for (let x = line.left + 20; x < line.left + 280; x += 2) {
    for (const y of [line.mid - 4, line.mid, line.mid + 4]) {
      const c = img.at(x, y);
      if (!brightest || lum(c) > lum(brightest)) brightest = c;
      if (!darkest || lum(c) < lum(darkest)) darkest = c;
    }
  }
  check('형광펜 아래 바탕이 노랑', near(brightest, '#ffe14d', 30), fmt(brightest));
  check('형광펜 아래 글자가 그대로 보인다 (곱하기)', lum(darkest) < 0.25, fmt(darkest));

  // 스크롤해도 선이 문서에 붙어 따라간다
  await page.evaluate(() => scrollTo(0, 120));
  await page.waitForTimeout(100);
  img = await shot(page, 'light-3-scrolled');
  check('스크롤하면 펜 선이 함께 올라간다', near(img.at(190, 80), '#e5484d') && near(img.at(190, 200), '#ffffff', 6), `${fmt(img.at(190, 80))} / ${fmt(img.at(190, 200))}`);
  await page.keyboard.press('1');
  s = await state(page);
  check('1 키로 펜', s.tool === 'pen', s.tool);
  await drag(page, { x: 60, y: 300 }, { x: 320, y: 300 }); // 스크롤한 상태에서 그은 선은 문서 y=420
  await page.evaluate(() => scrollTo(0, 0));
  await page.waitForTimeout(100);
  img = await shot(page, 'light-4-scrolled-back');
  check('스크롤한 상태에서 그은 선도 문서 위치에 남는다', near(img.at(190, 420), '#e5484d'), fmt(img.at(190, 420)));

  // 지우개·되돌리기·모두 지우기
  await page.keyboard.press('3');
  s = await state(page);
  check('3 키로 지우개', s.tool === 'eraser', s.tool);
  await drag(page, { x: 190, y: 170 }, { x: 190, y: 230 }, { steps: 4 }); // 첫 펜 선을 세로로 가로지른다
  s = await state(page);
  check('지우개로 가로지른 펜 선만 지워진다', s.pens === 1 && s.marks === 1, JSON.stringify(s));
  await page.keyboard.press('Control+z');
  s = await state(page);
  check('Ctrl+Z 로 지운 선이 돌아온다', s.pens === 2, `pens=${s.pens}`);
  await clickUi(page, action('clear'));
  s = await state(page);
  check('모두 지우기', s.pens === 0 && s.marks === 0, JSON.stringify(s));
  await page.keyboard.press('Control+z');
  s = await state(page);
  check('모두 지우기도 되돌린다', s.pens === 2 && s.marks === 1, JSON.stringify(s));

  // 색 버튼: 펜 파랑
  await clickUi(page, action('pen'));
  await clickUi(page, swatch('blue'));
  await drag(page, { x: 60, y: 560 }, { x: 320, y: 560 });
  img = await shot(page, 'light-5-blue');
  check('색 버튼으로 바꾼 펜 색 (파랑)', near(img.at(190, 560), '#2f6feb'), fmt(img.at(190, 560)));

  // 도구 막대 끌어 옮기기
  const before = await boxOf(page, isBar);
  const g = await boxOf(page, (n) => hasClass(n, 'grip'));
  await page.mouse.move(g.x + g.width / 2, g.y + g.height / 2);
  await page.mouse.down();
  await page.mouse.move(g.x + 200, g.y + 400, { steps: 5 });
  await page.mouse.up();
  const after = await boxOf(page, isBar);
  check('손잡이로 도구 막대를 옮긴다', Math.abs(after.y - before.y - 400 + g.height / 2) < 30, `${Math.round(before.y)} → ${Math.round(after.y)}`);
  s = await state(page);
  check('막대를 옮기는 동안에는 선이 생기지 않는다', s.pens === 3, `pens=${s.pens}`);

  // Esc 한 번: 선이 있으면 모두 지우기 (막대는 남는다), Ctrl+Z 로 되돌린다
  await page.keyboard.press('Escape');
  s = await state(page);
  check('선이 있을 때 Esc 는 모두 지우기, 막대는 남는다', s.visible && s.pens === 0 && s.marks === 0, JSON.stringify(s));
  await page.keyboard.press('Control+z');
  s = await state(page);
  check('Esc 로 지운 것도 Ctrl+Z 로 돌아온다', s.pens === 3 && s.marks === 1, JSON.stringify(s));

  // 닫기 버튼: 선은 남기고 끄기 → 페이지를 다시 쓸 수 있다
  await clickUi(page, action('close'));
  s = await state(page);
  check('닫기 버튼으로 도구 막대가 사라진다', !s.visible);
  check('닫기로 끈 뒤에도 그린 선은 남는다', s.pens === 3 && s.marks === 1, JSON.stringify(s));
  await page.click('#counter');
  check('끈 뒤에는 페이지를 클릭할 수 있다', (await page.textContent('#counter')) === '1');
  await clickIcon(page);
  s = await waitFor(page, (x) => x.visible);
  check('다시 누르면 이어서 그린다', s.visible && s.pens === 3, JSON.stringify(s));
  await clickIcon(page);
  s = await waitFor(page, (x) => !x.visible);
  check('그리기 중 한 번 더 누르면 끝난다', !s.visible);

  // 마지막 도구·색 기억 (새로고침 뒤)
  await page.reload();
  await page.waitForTimeout(200);
  await clickIcon(page);
  s = await waitFor(page, (x) => x.visible);
  const blue = (await inspect(page)).color;
  check('새로고침 뒤 마지막 도구·색이 그대로 (펜·파랑)', s.tool === 'pen' && blue === 'blue', `${s.tool}/${blue}`);
  check('새로고침하면 그린 선은 사라진다 (저장하지 않음)', s.pens === 0 && s.marks === 0);

  // ── 어두운 페이지 ────────────────────────────────────────────
  await page.goto(`${BASE}/dark.html`);
  await page.waitForTimeout(200);
  await clickIcon(page);
  s = await waitFor(page, (x) => x.visible);
  check('어두운 페이지: 형광펜 층은 반투명', s.blend === 'normal/0.4', s.blend);
  check('어두운 페이지: 도구 막대도 어두운 색', (await inspect(page)).barDark);
  check('shadow root 가 닫혀 있다 (페이지·다른 확장이 선 색을 못 바꾼다)', await page.evaluate(() =>
    [...document.querySelectorAll('inkline-ink, inkline-ui')].every((h) => h.shadowRoot === null)));
  await page.keyboard.press('2');
  const dl = await lineOf(page, 'p1');
  await drag(page, { x: dl.left + 4, y: dl.mid }, { x: dl.left + 300, y: dl.mid }, { shift: true });
  await page.keyboard.press('1');
  await page.keyboard.press('r'); // 4번째 색(검정) → 어두운 페이지에서는 흰색
  check('R 키로 4번째 색', (await inspect(page)).color === 'ink', (await inspect(page)).color);
  await drag(page, { x: 60, y: 260 }, { x: 320, y: 260 });
  img = await shot(page, 'dark-1');
  brightest = null;
  let tinted = null;
  for (let x = dl.left + 20; x < dl.left + 280; x += 2) {
    const c = img.at(x, dl.mid);
    if (!brightest || lum(c) > lum(brightest)) brightest = c;
    if (!tinted || lum(c) < lum(tinted)) tinted = c;
  }
  check('어두운 페이지: 형광펜 바탕이 어두운 노랑', tinted.r > 80 && tinted.r < 160 && tinted.b < 70 && tinted.r > tinted.b + 40, fmt(tinted));
  check('어두운 페이지: 형광펜 아래 글자가 밝게 보인다', lum(brightest) > 0.6, fmt(brightest));
  check('어두운 페이지: 4번(검정) 펜은 흰색으로', near(img.at(190, 260), '#f2f2f2', 20), fmt(img.at(190, 260)));
  await page.keyboard.press('q');
  check('Q 키로 1번째 색', (await inspect(page)).color === 'red', (await inspect(page)).color);

  // Esc 두 번: 모두 지우고 → 끄기
  await page.keyboard.press('Escape');
  s = await state(page);
  check('Esc 1번: 모두 지우기', s.visible && s.pens === 0 && s.marks === 0, JSON.stringify(s));
  await page.keyboard.press('Escape');
  s = await state(page);
  check('Esc 2번: 지울 선이 없으면 끈다', !s.visible, JSON.stringify(s));

  // ── 들어갈 수 없는 페이지 ────────────────────────────────────
  await page.goto('chrome://version');
  await clickIcon(page);
  await page.waitForTimeout(500);
  const badge = await sw.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    return chrome.action.getBadgeText({ tabId: tab.id });
  });
  check('chrome:// 페이지에서는 아이콘에 ! 표시', badge === '!', JSON.stringify(badge));
} catch (err) {
  check(`예외: ${err.message.split('\n')[0]}`, false);
} finally {
  await ctx.close();
  server.close();
  await rm(userDataDir, { recursive: true, force: true });
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed. 스크린샷: e2e/out/`);
process.exit(failed.length ? 1 : 0);
