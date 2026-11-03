import { describe, expect, it } from 'vitest';

import { motionMs, exitMs, resolveMotion } from '../lib/motion';
import { nextTheme, PANEL_MAX_WIDTH, PANEL_MIN_WIDTH, usePreferences } from './preferences';
describe('motion tokens', () => {
  it('matches SPEC §8.2', () => {
    expect(motionMs('instant')).toBe(90);
    expect(motionMs('fast')).toBe(140);
    expect(motionMs('base')).toBe(200);
    expect(motionMs('panel')).toBe(260);
    expect(motionMs('slow')).toBe(320);
    expect(exitMs('base')).toBe(140);
  });

  it('resolves the reduced preference without reading the OS when forced', () => {
    expect(resolveMotion('reduced')).toBe('reduced');
    expect(resolveMotion('full')).toBe('full');
  });
});

describe('preferences', () => {
  it('cycles theme light → dark → system', () => {
    expect(nextTheme('light')).toBe('dark');
    expect(nextTheme('dark')).toBe('system');
    expect(nextTheme('system')).toBe('light');
  });

  it('clamps the panel width to 320–720', () => {
    usePreferences.getState().setPanelWidth(100);
    expect(usePreferences.getState().panelWidth).toBe(PANEL_MIN_WIDTH);
    usePreferences.getState().setPanelWidth(2000);
    expect(usePreferences.getState().panelWidth).toBe(PANEL_MAX_WIDTH);
    usePreferences.getState().setPanelWidth(500);
    expect(usePreferences.getState().panelWidth).toBe(500);
  });

  it('persists only appearance and layout, never a secret', () => {
    usePreferences.getState().setTheme('dark');
    usePreferences.getState().setDensity('compact');
    usePreferences.getState().setMotion('reduced');
    const raw = localStorage.getItem('kala-studio.preferences.v1') ?? '';
    expect(raw).toContain('"theme":"dark"');
    expect(raw).toContain('"density":"compact"');
    expect(raw).toContain('"motion":"reduced"');
    expect(raw.toLowerCase()).not.toContain('token');
    expect(raw.toLowerCase()).not.toContain('key');
    usePreferences.getState().reset();
  });

  it('defaults to a new chat and remembers the last model per provider', () => {
    usePreferences.getState().reset();
    expect(usePreferences.getState().startup).toBe('new');
    usePreferences.getState().setStartup('restore');
    usePreferences.getState().rememberModel('openai', 'gpt-5');
    const raw = localStorage.getItem('kala-studio.preferences.v1') ?? '';
    expect(raw).toContain('"startup":"restore"');
    expect(raw).toContain('"openai":"gpt-5"');
    expect(usePreferences.getState().defaultModels['openai']).toBe('gpt-5');
    usePreferences.getState().rememberModel('openai', null);
    expect(usePreferences.getState().defaultModels['openai']).toBeUndefined();
    usePreferences.getState().reset();
  });
});
