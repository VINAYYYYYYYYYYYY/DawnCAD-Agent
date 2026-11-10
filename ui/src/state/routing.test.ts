import { beforeEach, describe, expect, it } from 'vitest';

import { allowRemoteFor, consentRequired, routingReady, useRouting } from './routing';

beforeEach(() => {
  useRouting.getState().reset();
});

describe('routing', () => {
  it('starts with no provider and no CAD target', () => {
    const state = useRouting.getState();
    expect(state.providerId).toBeNull();
    expect(state.cadProviderId).toBeNull();
    expect(state.baseDesignId).toBeNull();
  });

  it('requires consent for every remote provider except local servers', () => {
    expect(consentRequired('local')).toBe(false);
    expect(consentRequired('ollama')).toBe(false);
    expect(consentRequired('lmstudio')).toBe(false);
    expect(consentRequired('openai')).toBe(true);
    expect(consentRequired(null)).toBe(false);
  });

  it('grants consent only for the selected remote provider', () => {
    useRouting.getState().setProvider('openai');
    useRouting.getState().grantConsent();
    expect(allowRemoteFor(useRouting.getState())).toBe(true);
    useRouting.getState().setProvider('openrouter');
    expect(allowRemoteFor(useRouting.getState())).toBe(false);
  });

  it('clears consent and the model when the provider changes', () => {
    useRouting.getState().setProvider('openai');
    useRouting.getState().setModel('gpt-4o-mini');
    useRouting.getState().grantConsent();
    useRouting.getState().setProvider('openrouter');
    expect(useRouting.getState().modelId).toBeNull();
    expect(useRouting.getState().consentProviderId).toBeNull();
  });

  it('never grants consent for the local helper', () => {
    useRouting.getState().setProvider('local');
    useRouting.getState().grantConsent();
    expect(useRouting.getState().consentProviderId).toBeNull();
  });

  it('refuses an unknown CAD provider and keeps the target unset', () => {
    expect(() => useRouting.getState().setCadProvider('fusion')).toThrow();
    expect(useRouting.getState().cadProviderId).toBeNull();
    useRouting.getState().setCadProvider('freecad');
    expect(useRouting.getState().cadProviderId).toBe('freecad');
  });

  it('sets and clears an edit turn without a fabricated base', () => {
    useRouting.getState().beginEdit('a'.repeat(64), '  the hole  ');
    expect(useRouting.getState().baseDesignId).toBe('a'.repeat(64));
    expect(useRouting.getState().focus).toBe('the hole');
    useRouting.getState().setFocus('the upright junction');
    expect(useRouting.getState().focus).toBe('the upright junction');
    useRouting.getState().setFocus('  ');
    expect(useRouting.getState().focus).toBe('  ');
    useRouting.getState().clearEdit();
    expect(useRouting.getState().baseDesignId).toBeNull();
    expect(useRouting.getState().focus).toBeNull();
  });

  it('reports whether the turn can be sent', () => {
    expect(routingReady(useRouting.getState())).toBe(false);
    useRouting.getState().setProvider('local');
    expect(routingReady(useRouting.getState())).toBe(true);
    useRouting.getState().setProvider('openai');
    expect(routingReady(useRouting.getState())).toBe(false);
    useRouting.getState().grantConsent();
    expect(routingReady(useRouting.getState())).toBe(true);
  });
});
