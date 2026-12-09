import { describe, expect, it } from 'vitest';
import { isDarkShade, parseCssColor } from './color';

const dark = (s: string) => isDarkShade(parseCssColor(s)!);

describe('parseCssColor', () => {
  it('rgb / rgba / 공백 문법', () => {
    expect(parseCssColor('rgb(255, 255, 255)')).toEqual({ luminance: 1, alpha: 1 });
    expect(parseCssColor('rgba(0, 0, 0, 0)')).toEqual({ luminance: 0, alpha: 0 });
    expect(parseCssColor('rgb(0 0 0 / 50%)')?.alpha).toBe(0.5);
  });
  it('transparent', () => {
    expect(parseCssColor('transparent')?.alpha).toBe(0);
  });
  it('color(srgb), oklch, lab', () => {
    expect(parseCssColor('color(srgb 1 1 1)')?.luminance).toBeCloseTo(1);
    expect(parseCssColor('oklch(0.2 0.02 260)')?.luminance).toBeCloseTo(0.008);
    expect(parseCssColor('oklch(95% 0 0 / 0.5)')?.alpha).toBe(0.5);
    expect(parseCssColor('lab(100 0 0)')?.luminance).toBeCloseTo(1);
  });
  it('모르는 형식은 null', () => {
    expect(parseCssColor('currentcolor')).toBeNull();
    expect(parseCssColor('hwb(0 0% 0%)')).toBeNull();
  });
});

describe('isDarkShade', () => {
  it('흰색·옅은 회색은 밝다', () => {
    expect(dark('rgb(255, 255, 255)')).toBe(false);
    expect(dark('rgb(246, 248, 250)')).toBe(false);
    expect(dark('rgb(160, 160, 160)')).toBe(false);
  });
  it('다크 테마 배경은 어둡다', () => {
    expect(dark('rgb(18, 18, 18)')).toBe(true);
    expect(dark('rgb(32, 35, 52)')).toBe(true);
    expect(dark('oklch(0.25 0.01 260)')).toBe(true);
  });
});
