import { describe, expect, it } from 'vitest';
import { formatColor, parseColor } from './parse';
import { relativeLuminance, rgbToOklch } from './spaces';
import { createColorTransformer, DEFAULT_COLOR_THEME } from './transform';
import { rewriteCustomProperty, rewriteScrollbarColor, rewriteValue } from './value';

const t = createColorTransformer();
const ctx = { transformer: t, baseUrl: 'https://cdn.example.com/css/site.css' };
const lum = (css: string) => relativeLuminance(parseColor(css)!);
const hueOf = (css: string) => rgbToOklch(parseColor(css)!).h;

describe('parseColor', () => {
  it.each([
    ['#fff', 'rgb(255, 255, 255)'],
    ['#0080ff80', 'rgba(0, 128, 255, 0.502)'],
    ['white', 'rgb(255, 255, 255)'],
    ['rgb(10, 20, 30)', 'rgb(10, 20, 30)'],
    ['rgba(10,20,30,.5)', 'rgba(10, 20, 30, 0.5)'],
    ['rgb(10 20 30 / 25%)', 'rgba(10, 20, 30, 0.25)'],
    ['rgb(100% 0% 0%)', 'rgb(255, 0, 0)'],
    ['hsl(120, 100%, 50%)', 'rgb(0, 255, 0)'],
    ['hsl(0.5turn 100% 50% / .5)', 'rgba(0, 255, 255, 0.5)'],
    ['hwb(0 0% 0%)', 'rgb(255, 0, 0)'],
    ['oklch(1 0 0)', 'rgb(255, 255, 255)'],
    ['oklab(0 0 0)', 'rgb(0, 0, 0)'],
    ['lab(100 0 0)', 'rgb(255, 255, 255)'],
    ['color(srgb 1 0 0)', 'rgb(255, 0, 0)'],
    ['transparent', 'rgba(0, 0, 0, 0)'],
  ])('%s → %s', (input, expected) => {
    expect(formatColor(parseColor(input)!)).toBe(expected);
  });

  it.each(['currentcolor', 'var(--x)', 'rgb(var(--x))', 'Canvas', 'inherit', '#ggg', 'rgb(from red r g b)', ''])(
    '%s 는 해석하지 않는다',
    (input) => expect(parseColor(input)).toBeNull(),
  );

  it('sRGB 밖의 oklch 는 채도를 줄여 안으로 넣는다', () => {
    const c = parseColor('oklch(0.7 0.4 150)')!;
    for (const v of [c.r, c.g, c.b]) {
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(1);
    }
  });
});

describe('역할별 변환', () => {
  it('흰 배경은 기준 배경색이 된다', () => {
    expect(t.css('#fff', 'bg')).toBe(t.background);
    expect(lum(t.css('#fff', 'bg')!)).toBeLessThan(0.03);
  });

  it('밝은 회색 배경들은 어둡게 되고 서로 구분된다', () => {
    const a = lum(t.css('#ffffff', 'bg')!);
    const b = lum(t.css('#f0f0f0', 'bg')!);
    const c = lum(t.css('#dddddd', 'bg')!);
    expect(c).toBeGreaterThan(b);
    expect(b).toBeGreaterThan(a);
    expect(c).toBeLessThan(0.08);
  });

  it('이미 어두운 배경은 그대로 어둡다', () => {
    expect(t.css('#000', 'bg')).toBe('rgb(0, 0, 0)');
    expect(lum(t.css('#222', 'bg')!)).toBeLessThan(0.03);
  });

  it('검은 글자는 기준 글자색, 회색 글자도 밝아진다', () => {
    expect(t.css('#000', 'fg')).toBe(t.text);
    expect(lum(t.css('#666', 'fg')!)).toBeGreaterThan(0.35);
  });

  it('흰 글자는 밝게 유지된다 (어두운 버튼 위 글자)', () => {
    expect(lum(t.css('#fff', 'fg')!)).toBeGreaterThan(0.6);
  });

  it('글자와 배경의 대비가 WCAG AA(4.5) 이상', () => {
    const fg = lum(t.css('#333', 'fg')!);
    const bg = lum(t.css('#fff', 'bg')!);
    expect((fg + 0.05) / (bg + 0.05)).toBeGreaterThan(4.5);
  });

  it('파란 링크는 밝아지되 파란 계열을 유지한다', () => {
    const out = t.css('#1a0dab', 'fg')!;
    expect(lum(out)).toBeGreaterThan(0.3);
    expect(Math.abs(hueOf(out) - hueOf('#1a0dab'))).toBeLessThan(12);
  });

  it('색 있는 버튼 배경은 어두워지되 색조를 유지한다', () => {
    const out = t.css('#1a73e8', 'bg')!;
    expect(lum(out)).toBeLessThan(lum('#1a73e8'));
    expect(Math.abs(hueOf(out) - hueOf('#1a73e8'))).toBeLessThan(12);
  });

  it('테두리는 배경보다 밝은 중간 톤', () => {
    const border = lum(t.css('#ddd', 'bd')!);
    expect(border).toBeGreaterThan(lum(t.background));
    expect(border).toBeLessThan(lum(t.css('#000', 'bd')!));
  });

  it('알파는 유지된다', () => {
    expect(t.css('rgba(255, 255, 255, 0.5)', 'bg')).toMatch(/^rgba\(.*, 0\.5\)$/);
  });

  it('밝기 조정은 결과를 어둡게 한다', () => {
    const dim = createColorTransformer({ ...DEFAULT_COLOR_THEME, brightness: 80 });
    expect(lum(dim.css('#000', 'fg')!)).toBeLessThan(lum(t.css('#000', 'fg')!));
  });

  it('흑백 100% 는 채도를 없앤다', () => {
    const gray = createColorTransformer({ ...DEFAULT_COLOR_THEME, grayscale: 100 });
    const c = parseColor(gray.css('#ff0000', 'fg')!)!;
    expect(Math.abs(c.r - c.g)).toBeLessThan(0.01);
    expect(Math.abs(c.g - c.b)).toBeLessThan(0.01);
  });
});

describe('rewriteValue', () => {
  it('그라데이션 안의 색을 모두 바꾼다', () => {
    const out = rewriteValue('linear-gradient(to right, #fff 0%, rgba(240, 240, 240, 0.5) 100%)', 'bg', ctx)!;
    expect(out).toContain(`to right, ${t.background} 0%`);
    expect(out).toMatch(/rgba\([^)]*0\.5\) 100%\)$/);
  });

  it('그림자의 오프셋은 두고 색만 바꾼다', () => {
    expect(rewriteValue('0 1px 2px white, inset 0 0 0 1px #000', 'bg', ctx)).toBe(
      `0 1px 2px ${t.background}, inset 0 0 0 1px rgb(0, 0, 0)`,
    );
  });

  it('var() 는 역할별 파생 변수로 바꾸고 원래 변수를 대체값으로 둔다', () => {
    expect(rewriteValue('var(--bg)', 'bg', ctx)).toBe('var(--dusk-bg--bg, var(--bg))');
    expect(rewriteValue('var(--c, #000)', 'fg', ctx)).toBe(`var(--dusk-fg--c, var(--c, ${t.text}))`);
  });

  it('rgb(var(--rgb)) 같은 채널 변수도 파생 변수로', () => {
    expect(rewriteValue('rgba(var(--bs-body-bg-rgb), 0.5)', 'bg', ctx)).toBe(
      'rgba(var(--dusk-bg--bs-body-bg-rgb, var(--bs-body-bg-rgb)), 0.5)',
    );
  });

  it('url() 은 원래 CSS 위치 기준 절대 경로로 바꾸고, 색이 없으면 null', () => {
    expect(rewriteValue('url(img/a.png)', 'bg', ctx)).toBeNull();
    expect(rewriteValue('url(img/a.png), linear-gradient(#fff, #fff)', 'bg', ctx)).toContain(
      'url("https://cdn.example.com/css/img/a.png")',
    );
  });

  it('색이 아닌 값·키워드는 건드리지 않는다', () => {
    expect(rewriteValue('none', 'bg', ctx)).toBeNull();
    expect(rewriteValue('transparent', 'bg', ctx)).toBeNull();
    expect(rewriteValue('currentcolor', 'bd', ctx)).toBeNull();
    expect(rewriteValue('#main-id', 'bg', ctx)).toBeNull();
  });

  it('scrollbar-color 는 손잡이·트랙을 따로 바꾼다', () => {
    const out = rewriteScrollbarColor('#ccc #fff', ctx)!;
    expect(out.endsWith(t.background)).toBe(true);
  });
});

describe('rewriteCustomProperty', () => {
  it('색 변수는 bg·fg·bd 파생 변수를 만든다', () => {
    const out = new Map(rewriteCustomProperty('--surface', '#ffffff', ctx));
    expect(out.get('--dusk-bg--surface')).toBe(t.background);
    expect(lum(out.get('--dusk-fg--surface')!)).toBeGreaterThan(0.6);
    expect(out.has('--dusk-bd--surface')).toBe(true);
  });

  it('rgb 채널 튜플은 같은 형식으로', () => {
    const out = new Map(rewriteCustomProperty('--bs-body-bg-rgb', '255, 255, 255', ctx));
    expect(out.get('--dusk-bg--bs-body-bg-rgb')).toMatch(/^\d+, \d+, \d+$/);
  });

  it('hsl 채널 튜플(shadcn 형식)은 같은 형식으로', () => {
    const out = new Map(rewriteCustomProperty('--background', '0 0% 100%', ctx));
    expect(out.get('--dusk-bg--background')).toMatch(/^[\d.]+ [\d.]+% [\d.]+%$/);
    const l = parseFloat(out.get('--dusk-bg--background')!.split(' ')[2]);
    expect(l).toBeLessThan(20);
  });

  it('다른 변수를 참조하면 파생 변수끼리 잇는다', () => {
    const out = new Map(rewriteCustomProperty('--a', 'var(--b)', ctx));
    expect(out.get('--dusk-fg--a')).toBe('var(--dusk-fg--b, var(--b))');
  });

  it('색이 없는 변수는 건너뛴다', () => {
    expect(rewriteCustomProperty('--gap', '8px', ctx)).toBeNull();
    expect(rewriteCustomProperty('--font', 'Helvetica, Arial, sans-serif', ctx)).toBeNull();
    expect(rewriteCustomProperty('--zero', '0 0 0', ctx)).toBeNull();
  });

  it('CSS 전역 키워드는 그대로 전달한다', () => {
    expect(rewriteCustomProperty('--x', 'initial', ctx)).toEqual([
      ['--dusk-bg--x', 'initial'],
      ['--dusk-fg--x', 'initial'],
      ['--dusk-bd--x', 'initial'],
    ]);
  });
});
