import { describe, expect, it } from 'vitest';
import { isPrivateHost } from './net';
import {
  decide,
  DEFAULT_SETTINGS,
  editTheme,
  findSiteRule,
  forceSite,
  hostPatterns,
  normalizeSettings,
  resetTheme,
  setSiteActive,
  siteKeyFromUrl,
  themeFor,
  type Settings,
} from './settings';

const base = (): Settings => structuredClone(DEFAULT_SETTINGS);
/** 예전 동작: 모든 사이트에 기본 적용 */
const allSites = (): Settings => ({ ...base(), applyByDefault: true });

describe('siteKeyFromUrl', () => {
  it.each([
    ['https://www.example.com/a?b', 'example.com'],
    ['http://Docs.Example.com:8080/', 'docs.example.com'],
    ['http://127.0.0.1:5173/', '127.0.0.1'],
    ['chrome://extensions', null],
    ['file:///C:/a.html', null],
    [undefined, null],
    ['not a url', null],
  ])('%s → %s', (url, key) => expect(siteKeyFromUrl(url)).toBe(key));
});

describe('사이트 판정', () => {
  it('기본: 켠 사이트가 없으면 어디에도 적용하지 않는다', () => {
    expect(decide(base(), 'example.com', true)).toEqual({ active: false, reason: 'not-listed' });
  });

  it('모든 사이트에 기본 적용 모드', () => {
    expect(decide(allSites(), 'example.com', false)).toEqual({ active: true, forced: false });
  });

  it('전체 끄기가 우선', () => {
    expect(decide({ ...base(), enabled: false }, 'example.com', true)).toEqual({ active: false, reason: 'global-off' });
  });

  it('하위 도메인은 상위 규칙을 따르고, 더 구체적인 규칙이 이긴다', () => {
    const s = { ...allSites(), sites: { 'example.com': 'off', 'docs.example.com': 'on' } as Settings['sites'] };
    expect(decide(s, 'mail.example.com', true).active).toBe(false);
    expect(decide(s, 'docs.example.com', true)).toEqual({ active: true, forced: true });
    expect(findSiteRule(s.sites, 'notexample.com')).toBeNull();
  });

  it('시스템 따르기: 시스템이 라이트면 쉰다', () => {
    const s = { ...allSites(), automation: 'system' as const };
    expect(decide(s, 'a.com', false)).toEqual({ active: false, reason: 'system-light' });
    expect(decide(s, 'a.com', true).active).toBe(true);
  });

  it('목록에만 적용 모드', () => {
    const s = { ...base(), applyByDefault: false, sites: { 'a.com': 'on' } as Settings['sites'] };
    expect(decide(s, 'a.com', true).active).toBe(true);
    expect(decide(s, 'b.com', true)).toEqual({ active: false, reason: 'not-listed' });
  });
});

describe('setSiteActive', () => {
  it('기본(꺼짐): 켜면 on 규칙이 저장되고, 끄면 규칙을 지워 기본으로 돌아간다', () => {
    const s = setSiteActive(base(), 'a.com', true);
    expect(s.sites).toEqual({ 'a.com': 'on' });
    expect(decide(s, 'a.com', true).active).toBe(true);
    expect(decide(s, 'b.com', true).active).toBe(false);
    expect(setSiteActive(s, 'a.com', false).sites).toEqual({});
  });

  it('모든 사이트 적용 모드: 끄면 off 규칙, 다시 켜면 규칙을 지운다', () => {
    const s = setSiteActive(allSites(), 'a.com', false);
    expect(s.sites).toEqual({ 'a.com': 'off' });
    expect(setSiteActive(s, 'a.com', true).sites).toEqual({});
  });

  it('상위 도메인이 꺼져 있으면 하위 도메인 켜기는 on 규칙', () => {
    const s = { ...allSites(), sites: { 'example.com': 'off' } as Settings['sites'] };
    expect(setSiteActive(s, 'docs.example.com', true).sites['docs.example.com']).toBe('on');
  });

  it('전체가 꺼져 있을 때 사이트 켜기는 전체를 켠다', () => {
    const s = setSiteActive({ ...base(), enabled: false }, 'a.com', true);
    expect(s.enabled).toBe(true);
    expect(decide(s, 'a.com', true).active).toBe(true);
  });

  it('강제 적용(on)은 켜기 유지 시 남는다', () => {
    const s = forceSite(allSites(), 'dark.com');
    expect(setSiteActive(s, 'dark.com', true).sites['dark.com']).toBe('on');
  });
});

describe('사이트별 테마', () => {
  it('사이트에서 바꾼 테마는 그 사이트에만 저장되고, 다른 사이트는 기본 테마', () => {
    const s = editTheme(base(), 'a.com', (t) => (t.brightness = 80));
    editTheme(s, 'a.com', (t) => (t.mode = 'filter'));
    expect(themeFor(s, 'a.com')).toMatchObject({ brightness: 80, mode: 'filter' });
    expect(themeFor(s, 'b.com')).toEqual(DEFAULT_SETTINGS.theme);
    expect(s.theme).toEqual(DEFAULT_SETTINGS.theme);
  });

  it('하위 도메인은 상위 도메인 테마를 따르고, 바꾸면 자기 것으로 저장', () => {
    const s = editTheme(base(), 'example.com', (t) => (t.sepia = 30));
    expect(themeFor(s, 'docs.example.com').sepia).toBe(30);
    editTheme(s, 'docs.example.com', (t) => (t.contrast = 120));
    expect(s.siteThemes['docs.example.com']).toMatchObject({ sepia: 30, contrast: 120 });
    expect(themeFor(s, 'example.com').contrast).toBe(100);
  });

  it('사이트를 껐다 켜도 테마가 남는다', () => {
    let s = setSiteActive(editTheme(base(), 'a.com', (t) => (t.brightness = 70)), 'a.com', true);
    s = setSiteActive(setSiteActive(s, 'a.com', false), 'a.com', true);
    expect(themeFor(s, 'a.com').brightness).toBe(70);
  });

  it('초기화: 사이트 테마를 지우면 기본 테마, 사이트가 없으면 기본 테마를 처음 값으로', () => {
    const s = editTheme(base(), 'a.com', (t) => (t.brightness = 70));
    expect(themeFor(resetTheme(s, 'a.com'), 'a.com')).toEqual(DEFAULT_SETTINGS.theme);
    editTheme(s, null, (t) => (t.grayscale = 50));
    expect(s.theme.grayscale).toBe(50);
    expect(resetTheme(s, null).theme).toEqual(DEFAULT_SETTINGS.theme);
  });
});

describe('normalizeSettings', () => {
  it('깨진 값은 기본값으로, 범위 밖 숫자는 잘라 낸다', () => {
    const s = normalizeSettings({
      enabled: 'yes',
      theme: { mode: 'weird', brightness: 999, sepia: -5 },
      sites: { 'ok.com': 'off', 'bad host': 'off', 'x.com': 'maybe' },
    });
    expect(s.enabled).toBe(true);
    expect(s.theme.mode).toBe('dynamic');
    expect(s.theme.brightness).toBe(150);
    expect(s.theme.sepia).toBe(0);
    expect(s.sites).toEqual({ 'ok.com': 'off' });
  });

  it('사이트 테마도 검사한다', () => {
    const s = normalizeSettings({ version: 2, siteThemes: { 'a.com': { brightness: 999 }, 'bad host': {}, 'b.com': 'x' } });
    expect(Object.keys(s.siteThemes)).toEqual(['a.com']);
    expect(s.siteThemes['a.com']).toMatchObject({ brightness: 150, mode: 'dynamic', contrast: 100 });
  });

  it('옛 형식(버전 없음)의 "모든 사이트 적용"은 한 번 꺼서 새 기본을 따른다', () => {
    const old = normalizeSettings({ enabled: true, applyByDefault: true, sites: { 'a.com': 'on' } });
    expect(old.applyByDefault).toBe(false);
    expect(old.version).toBe(2);
    expect(decide(old, 'a.com', true).active).toBe(true);
    expect(decide(old, 'b.com', true).active).toBe(false);
    // 옮긴 뒤 저장한 값은 그대로 읽는다
    expect(normalizeSettings({ ...old, applyByDefault: true }).applyByDefault).toBe(true);
  });

  it('저장값이 없으면 기본 설정', () => {
    expect(normalizeSettings(undefined)).toEqual(DEFAULT_SETTINGS);
  });
});

describe('기타', () => {
  it('match pattern 은 도메인과 하위 도메인', () => {
    expect(hostPatterns('a.com')).toEqual(['*://a.com/*', '*://*.a.com/*']);
  });

  it.each([
    ['localhost', true],
    ['127.0.0.1', true],
    ['192.168.0.10', true],
    ['172.20.1.1', true],
    ['172.32.1.1', false],
    ['10.1.2.3', true],
    ['printer.local', true],
    ['[::1]', true],
    ['example.com', false],
    ['8.8.8.8', false],
  ])('isPrivateHost(%s) = %s', (h, v) => expect(isPrivateHost(h)).toBe(v));
});
