import { describe, expect, it, vi } from 'vitest';

import type { ProviderRecord } from '../api/types';
import { motionMs, exitMs, resolveMotion } from '../lib/motion';
import {
  nextTheme,
  PANEL_MAX_WIDTH,
  PANEL_MIN_WIDTH,
  resolveLegacyProvider,
  usePreferences,
} from './preferences';

function provider(overrides: Partial<ProviderRecord> = {}): ProviderRecord {
  return {
    id: 'anthropic',
    name: 'Anthropic',
    kind: 'api_key',
    configured: true,
    notes: '',
    available: null,
    reason: null,
    source: 'stored',
    key_env: 'ANTHROPIC_API_KEY',
    key_url: null,
    options: [],
    default_model: null,
    ...overrides,
  };
}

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
  it('persists reasoning effort and defaults to auto', () => {
    usePreferences.getState().reset();
    expect(usePreferences.getState().reasoningEffort).toBe('auto');
    usePreferences.getState().setReasoningEffort('high');
    expect(localStorage.getItem('dawn-cad-studio.preferences.v1')).toContain('"reasoningEffort":"high"');
    usePreferences.getState().reset();
  });

  it('switches a saved files-only choice to live once, then keeps the choice', async () => {
    localStorage.setItem('dawn-cad-studio.preferences.v1', JSON.stringify({ freecadAfterBuild: 'files' }));
    vi.resetModules();
    const fresh = await import('./preferences');
    expect(fresh.usePreferences.getState().freecadAfterBuild).toBe('live');
    fresh.usePreferences.getState().setFreecadAfterBuild('files');
    vi.resetModules();
    const again = await import('./preferences');
    expect(again.usePreferences.getState().freecadAfterBuild).toBe('files');
    again.usePreferences.getState().reset();
  });

  it('remembers the CAD tool across restarts', () => {
    usePreferences.getState().reset();
    expect(usePreferences.getState().cadProviderId).toBeNull();
    usePreferences.getState().setCadProvider('freecad');
    expect(localStorage.getItem('dawn-cad-studio.preferences.v1')).toContain('"cadProviderId":"freecad"');
    usePreferences.getState().reset();
  });

  it('cycles theme light → dark → system', () => {
    expect(nextTheme('light')).toBe('dark');
    expect(nextTheme('dark')).toBe('system');
    expect(nextTheme('system')).toBe('light');
  });

  it('defaults to live and persists the FreeCAD action', () => {
    usePreferences.getState().reset();
    expect(usePreferences.getState().freecadAfterBuild).toBe('live');
    usePreferences.getState().setFreecadAfterBuild('files');
    expect(localStorage.getItem('dawn-cad-studio.preferences.v1')).toContain('"freecadAfterBuild":"files"');
    usePreferences.getState().reset();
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
    const raw = localStorage.getItem('dawn-cad-studio.preferences.v1') ?? '';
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
    const raw = localStorage.getItem('dawn-cad-studio.preferences.v1') ?? '';
    expect(raw).toContain('"startup":"restore"');
    expect(raw).toContain('"openai":"gpt-5"');
    expect(usePreferences.getState().defaultModels['openai']).toBe('gpt-5');
    usePreferences.getState().rememberModel('openai', null);
    expect(usePreferences.getState().defaultModels['openai']).toBeUndefined();
    usePreferences.getState().reset();
  });

  it('persists the chat and generation animation switches', () => {    usePreferences.getState().reset();
    expect(usePreferences.getState().chatAnimations).toBe(true);
    expect(usePreferences.getState().generationAnimations).toBe(true);
    expect(usePreferences.getState().autoScroll).toBe(true);
    expect(usePreferences.getState().showStageLines).toBe(true);

    usePreferences.getState().setChatAnimations(false);
    usePreferences.getState().setGenerationAnimations(false);
    usePreferences.getState().setAutoScroll(false);
    usePreferences.getState().setShowStageLines(false);
    const raw = localStorage.getItem('dawn-cad-studio.preferences.v1') ?? '';
    expect(raw).toContain('"chatAnimations":false');
    expect(raw).toContain('"generationAnimations":false');
    expect(raw).toContain('"autoScroll":false');
    expect(raw).toContain('"showStageLines":false');
    expect(document.documentElement.getAttribute('data-chat-animations')).toBe('off');
    expect(document.documentElement.getAttribute('data-generation-animations')).toBe('off');

    usePreferences.getState().reset();
    expect(document.documentElement.getAttribute('data-chat-animations')).toBe('on');
    expect(document.documentElement.getAttribute('data-generation-animations')).toBe('on');
  });
});

describe('CLI provider preference migration', () => {
  it('maps a removed id to the first configured API-key provider', () => {
    expect(
      resolveLegacyProvider('codex_cli', [
        provider({ id: 'local', kind: 'builtin' }),
        provider({ id: 'openai', configured: false }),
        provider({ id: 'anthropic', configured: true }),
        provider({ id: 'deepseek', configured: true }),
      ]),
    ).toBe('anthropic');
  });

  it('falls back to OpenCode Go and then the local helper', () => {
    expect(
      resolveLegacyProvider('claude_code', [
        provider({ id: 'openai', configured: false }),
        provider({ id: 'opencode_go', configured: false }),
      ]),
    ).toBe('opencode_go');
    expect(
      resolveLegacyProvider('dsh', [provider({ id: 'openai', configured: false })]),
    ).toBe('local');
  });

  it('runs once, remaps the saved provider and drops stale model ids', () => {
    usePreferences.setState({
      providerId: 'codex_cli',
      providerMigrationDone: false,
      defaultModels: { codex_cli: 'gpt-5', anthropic: 'claude-sonnet-4-5' },
    });
    const result = usePreferences.getState().migrateLegacyProvider([
      provider({ id: 'anthropic', configured: true }),
    ]);
    expect(result).toEqual({ providerId: 'anthropic', migrated: true });
    expect(usePreferences.getState().providerId).toBe('anthropic');
    expect(usePreferences.getState().defaultModels).toEqual({
      anthropic: 'claude-sonnet-4-5',
    });

    usePreferences.setState({ providerId: 'codex_cli' });
    const second = usePreferences.getState().migrateLegacyProvider([
      provider({ id: 'openai', configured: true }),
    ]);
    expect(second.migrated).toBe(false);
    expect(usePreferences.getState().providerId).toBe('codex_cli');
    usePreferences.getState().reset();
  });

  it('keeps an ordinary saved provider untouched', () => {
    usePreferences.setState({
      providerId: 'openai',
      providerMigrationDone: false,
      defaultModels: {},
    });
    const result = usePreferences.getState().migrateLegacyProvider([provider()]);
    expect(result).toEqual({ providerId: 'openai', migrated: false });
    expect(usePreferences.getState().providerId).toBe('openai');
    usePreferences.getState().reset();
  });
});
