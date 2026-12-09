import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, normalizeSettings } from './settings';

describe('normalizeSettings', () => {
  it('없으면 기본값', () => {
    expect(normalizeSettings(undefined)).toEqual(DEFAULT_SETTINGS);
  });
  it('모르는 도구·색은 기본값으로', () => {
    expect(normalizeSettings({ tool: 'laser', colors: { pen: 'gold', highlighter: 'pink' } })).toEqual({
      tool: 'pen',
      inkTool: 'pen',
      colors: { pen: 'red', highlighter: 'pink' },
    });
  });
  it('형광펜을 마지막으로 썼으면 그 도구', () => {
    expect(normalizeSettings({ tool: 'highlighter' }).inkTool).toBe('highlighter');
    expect(normalizeSettings({ tool: 'eraser', inkTool: 'highlighter' })).toMatchObject({ tool: 'eraser', inkTool: 'highlighter' });
  });
});
