import { DEFAULT_COLOR_THEME, type ColorTheme } from '../color/transform';

/**
 * dynamic: 페이지 CSS 의 색을 하나하나 다크 색으로 바꾼다 (기본, 품질 높음)
 * filter:  페이지 전체를 CSS 필터로 반전하고 이미지·영상은 다시 반전한다 (빠름, 호환성 높음)
 */
export type Mode = 'dynamic' | 'filter';

/** always: 켜져 있으면 항상 / system: OS·브라우저가 다크 모드일 때만 */
export type Automation = 'always' | 'system';

export interface Theme extends ColorTheme {
  mode: Mode;
}

export interface Settings {
  /** 저장 형식 버전. 옛 형식을 읽을 때 한 번 옮긴다 (normalizeSettings) */
  version: number;
  /** 전체 켜기/끄기 */
  enabled: boolean;
  automation: Automation;
  /** true: 모든 사이트에 기본 적용 (sites 의 'off' 만 제외) / false: sites 의 'on' 에만 적용 */
  applyByDefault: boolean;
  /** 사이트(호스트)별 강제 설정. 'on' 은 원래 어두운 사이트 감지도 건너뛴다 */
  sites: Record<string, 'on' | 'off'>;
  /** 원래 어두운 사이트는 건드리지 않기 */
  detectDarkSites: boolean;
  /** 사이트별 테마가 없을 때 쓰는 기본 테마 */
  theme: Theme;
  /** 사이트(호스트)에서 바꾼 테마. 사이트를 꺼도 남겨 두어 다시 켜면 그대로 돌아온다 */
  siteThemes: Record<string, Theme>;
}

/** 2: 기본은 적용하지 않음 (켠 사이트에만), 사이트별 테마 */
export const SETTINGS_VERSION = 2;

export const DEFAULT_SETTINGS: Settings = {
  version: SETTINGS_VERSION,
  enabled: true,
  automation: 'always',
  applyByDefault: false,
  sites: {},
  detectDarkSites: true,
  theme: { mode: 'dynamic', ...DEFAULT_COLOR_THEME },
  siteThemes: {},
};

export const STORAGE_KEY = 'settings';

/** 테마 값 검사: 빠진 값은 기본값, 범위 밖 숫자는 잘라 낸다 */
export function normalizeTheme(raw: unknown): Theme {
  const theme = { ...DEFAULT_SETTINGS.theme, ...(raw && typeof raw === 'object' ? raw : {}) } as Theme;
  const num = (v: unknown, min: number, max: number, fallback: number) =>
    typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback;
  return {
    mode: theme.mode === 'filter' ? 'filter' : 'dynamic',
    background: typeof theme.background === 'string' ? theme.background : DEFAULT_COLOR_THEME.background,
    text: typeof theme.text === 'string' ? theme.text : DEFAULT_COLOR_THEME.text,
    brightness: num(theme.brightness, 50, 150, 100),
    contrast: num(theme.contrast, 50, 150, 100),
    sepia: num(theme.sepia, 0, 100, 0),
    grayscale: num(theme.grayscale, 0, 100, 0),
  };
}

/** 저장된 값이 일부만 있거나 옛 형식이어도 기본값으로 채운다 */
export function normalizeSettings(raw: unknown): Settings {
  const s = (raw && typeof raw === 'object' ? raw : {}) as Partial<Settings>;
  const obj = <T>(v: unknown) => Object.entries(v && typeof v === 'object' ? (v as Record<string, T>) : {});
  // 버전 1(모든 사이트에 기본 적용)은 설치 때 applyByDefault: true 를 저장해 두었다. 한 번 꺼서 새 기본을 따르게 한다
  const legacy = typeof s.version !== 'number' || s.version < SETTINGS_VERSION;
  return {
    version: SETTINGS_VERSION,
    enabled: typeof s.enabled === 'boolean' ? s.enabled : DEFAULT_SETTINGS.enabled,
    automation: s.automation === 'system' ? 'system' : 'always',
    applyByDefault: !legacy && typeof s.applyByDefault === 'boolean' ? s.applyByDefault : DEFAULT_SETTINGS.applyByDefault,
    sites: Object.fromEntries(obj(s.sites).filter(([host, v]) => isValidHostKey(host) && (v === 'on' || v === 'off'))) as Settings['sites'],
    detectDarkSites: typeof s.detectDarkSites === 'boolean' ? s.detectDarkSites : DEFAULT_SETTINGS.detectDarkSites,
    theme: normalizeTheme(s.theme),
    siteThemes: Object.fromEntries(
      obj(s.siteThemes)
        .filter(([host, t]) => isValidHostKey(host) && t && typeof t === 'object')
        .map(([host, t]) => [host, normalizeTheme(t)]),
    ),
  };
}

export async function loadSettings(): Promise<Settings> {
  const got = await chrome.storage.local.get(STORAGE_KEY);
  return normalizeSettings(got[STORAGE_KEY]);
}

export async function saveSettings(settings: Settings): Promise<void> {
  await chrome.storage.local.set({ [STORAGE_KEY]: settings });
}

export async function updateSettings(fn: (s: Settings) => Settings | void): Promise<Settings> {
  const current = await loadSettings();
  const next = fn(structuredClone(current)) ?? current;
  const normalized = normalizeSettings(next);
  await saveSettings(normalized);
  return normalized;
}

// ── 사이트 판정 ────────────────────────────────────────────

/** 호스트 키는 소문자 도메인·IP·localhost 만 (match pattern 으로 바꿀 수 있어야 한다) */
export const isValidHostKey = (host: string) => /^[a-z0-9-]+(\.[a-z0-9-]+)*$/.test(host);

/** 사이트 키: 호스트에서 `www.` 를 뗀 값. 웹 주소가 아니면 null */
export function siteKeyFromUrl(url: string | undefined): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    const host = u.hostname.toLowerCase().replace(/^www\./, '');
    return isValidHostKey(host) ? host : null;
  } catch {
    return null;
  }
}

/** 호스트 키 목록에서 이 호스트에 해당하는 가장 구체적인 항목 (하위 도메인 포함) */
function findByHost<T>(map: Record<string, T>, host: string | null): { key: string; value: T } | null {
  if (!host) return null;
  let best: { key: string; value: T } | null = null;
  for (const [key, value] of Object.entries(map)) {
    if ((host === key || host.endsWith('.' + key)) && (!best || key.length > best.key.length)) best = { key, value };
  }
  return best;
}

/** sites 에서 이 호스트에 해당하는 가장 구체적인 항목 (하위 도메인 포함) */
export const findSiteRule = (sites: Settings['sites'], host: string | null) => findByHost(sites, host);

/** 이 사이트에 쓸 테마: 사이트(또는 상위 도메인)에 저장한 테마, 없으면 기본 테마 */
export const themeFor = (s: Settings, host: string | null): Theme => findByHost(s.siteThemes, host)?.value ?? s.theme;

/** 설정 화면에서 바꾼 테마는 그 사이트에 저장한다. 사이트가 없는 페이지(chrome:// 등)에서는 기본 테마를 바꾼다 */
export function editTheme(s: Settings, host: string | null, fn: (t: Theme) => void): Settings {
  if (!host) {
    fn(s.theme);
    return s;
  }
  const t = structuredClone(themeFor(s, host));
  fn(t);
  s.siteThemes[host] = t;
  return s;
}

/** 테마 초기화: 이 사이트에 저장한 테마를 지운다. 사이트가 없으면 기본 테마를 처음 값으로 */
export function resetTheme(s: Settings, host: string | null): Settings {
  if (host) delete s.siteThemes[host];
  else s.theme = structuredClone(DEFAULT_SETTINGS.theme);
  return s;
}

export type SiteDecision =
  | { active: false; reason: 'global-off' | 'site-off' | 'not-listed' | 'system-light' }
  | { active: true; forced: boolean };

/** 이 사이트에 테마를 적용할지. prefersDark 는 automation 이 system 일 때만 본다 */
export function decide(settings: Settings, host: string | null, prefersDark: boolean): SiteDecision {
  if (!settings.enabled) return { active: false, reason: 'global-off' };
  const rule = findSiteRule(settings.sites, host);
  if (rule?.value === 'off') return { active: false, reason: 'site-off' };
  if (!rule && !settings.applyByDefault) return { active: false, reason: 'not-listed' };
  if (settings.automation === 'system' && !prefersDark) return { active: false, reason: 'system-light' };
  return { active: true, forced: rule?.value === 'on' };
}

/**
 * 이 사이트에서 켜기/끄기 (팝업·단축키 공통). 가능하면 기본 동작으로 되돌리고,
 * 기본과 다를 때만 sites 에 남긴다. 전체가 꺼져 있으면 켜기는 전체를 켠다.
 */
export function setSiteActive(s: Settings, host: string, active: boolean): Settings {
  if (active && !s.enabled) s.enabled = true;
  const own = s.sites[host];
  delete s.sites[host];
  const byDefault = decide(s, host, true).active;
  if (byDefault !== active) s.sites[host] = active ? 'on' : 'off';
  else if (own === 'on' && active) s.sites[host] = 'on'; // 어두운 사이트 감지를 건너뛰는 강제 켜기 유지
  return s;
}

/** 원래 어두운 사이트로 감지돼 건너뛴 사이트에 그래도 적용 */
export function forceSite(s: Settings, host: string): Settings {
  s.enabled = true;
  s.sites[host] = 'on';
  return s;
}

/** 호스트 키 → match pattern 두 개 (그 도메인과 하위 도메인) */
export const hostPatterns = (key: string) => [`*://${key}/*`, `*://*.${key}/*`];
