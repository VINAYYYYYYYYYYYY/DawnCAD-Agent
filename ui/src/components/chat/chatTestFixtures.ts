/**
 * Shared fixtures for the direct chat/picker/wizard tests. This file is not a
 * product module: nothing in the application imports it.
 */

import type {
  CadProviderRecord,
  ChatUsage,
  DesignResult,
  ModelRow,
  ProviderRecord,
} from '../../api/types';
import type { ComposerProps } from './PromptComposer';
import type { ConversationProps } from './ConversationView';
import type { OnboardingProps } from './WelcomeFlow';
import { newConversationRecord } from '../../state/conversations';
import type { ChatMessage, ConversationRecord } from '../../state/conversations';

export const DESIGN_ID = 'a'.repeat(64);
export const STEP_DIGEST = 'b'.repeat(64);
export const SCRIPT_DIGEST = 'c'.repeat(64);

export function makeDesign(overrides: Partial<DesignResult> = {}): DesignResult {
  const base: DesignResult = {
    design_id: DESIGN_ID,
    label: 'L-bracket 03',
    provider: 'freecad',
    provider_version: '1.1.4',
    measured_by: 'FreeCAD',
    script: {},
    measured: {
      volume_mm3: 84_120,
      surface_area_mm2: 18_450,
      centroid_mm: [20, 20, 10],
      bounds: { min: [0, 0, 0], max: [60, 45, 40] },
      size_mm: [60, 45, 40],
      valid: true,
      solid_count: 1,
      mass_g: null,
    },
    checks: [
      {
        id: 'volume',
        label: 'Volume',
        expected: [83_000, 85_000],
        measured: 84_120,
        tolerance: 10,
        unit: 'mm3',
        passed: true,
        status: 'passed',
      },
    ],
    verified: true,
    view: {
      positions: [],
      normals: [],
      indices: [],
      vertex_count: 0,
      triangle_count: 1_842,
      deflection_mm: 0.1,
      engine: 'ocp',
      bounds: { min: [0, 0, 0], max: [60, 45, 40] },
      solids: 1,
      warnings: [],
    },
    artifacts: {
      script_sha256: SCRIPT_DIGEST,
      step_sha256: STEP_DIGEST,
      native_sha256: null,
      native_kind: null,
    },
    journal_head: null,
    material: null,
    tolerances: [],
    declared_envelope: null,
    cached: false,
    warnings: [],
    component_count: 1,
    fused: false,
  };
  return {
    ...base,
    ...overrides,
    measured: { ...base.measured, ...(overrides.measured ?? {}) },
    view: { ...base.view, ...(overrides.view ?? {}) },
    artifacts: { ...base.artifacts, ...(overrides.artifacts ?? {}) },
  };
}

export function makeMessage(overrides: Partial<ChatMessage> = {}): ChatMessage {
  return {
    id: 'message-1',
    role: 'assistant',
    text: 'Here is a 60 × 45 × 40 mm bracket.',
    createdAt: '2026-11-03T14:32:00Z',
    provider: 'anthropic',
    model: 'claude-sonnet-4-5',
    usage: { input_tokens: 1_284, output_tokens: 96 },
    designId: null,
    elapsedMs: 1_200,
    cancelled: false,
    ...overrides,
  };
}

export function makeConversation(overrides: Partial<ConversationRecord> = {}): ConversationRecord {
  return {
    ...newConversationRecord(),
    title: 'L-bracket · 200 N',
    provider: 'anthropic',
    model: 'claude-sonnet-4-5',
    ...overrides,
  };
}

export function makeProvider(overrides: Partial<ProviderRecord> = {}): ProviderRecord {
  return {
    id: 'anthropic',
    name: 'Anthropic',
    kind: 'api_key',
    configured: true,
    notes: 'Remote API key.',
    available: null,
    reason: null,
    source: 'stored',
    key_env: 'ANTHROPIC_API_KEY',
    key_url: 'https://console.anthropic.com/settings/keys',
    options: [],
    default_model: 'claude-sonnet-4-5',
    ...overrides,
  };
}

export function makeModel(overrides: Partial<ModelRow> = {}): ModelRow {
  return {
    id: 'claude-sonnet-4-5',
    name: 'Claude Sonnet 4.5',
    free: false,
    ...overrides,
  };
}

export function makeCad(overrides: Partial<CadProviderRecord> = {}): CadProviderRecord {
  return {
    id: 'freecad',
    name: 'FreeCAD',
    available: true,
    version: '1.1.4',
    reason: null,
    measured_by: 'FreeCAD',
    mode: 'external',
    ...overrides,
  };
}

export function makeUsage(overrides: Partial<ChatUsage> = {}): ChatUsage {
  return { input_tokens: 1_284, output_tokens: 96, ...overrides };
}

export const COMPOSER_PROPS: ComposerProps = {
  draft: '',
  onDraftChange: () => undefined,
  onSend: () => undefined,
  onStop: () => undefined,
  sending: false,
  elapsedMs: null,
  providers: [makeProvider()],
  providerId: 'anthropic',
  onProviderChange: () => undefined,
  models: [makeModel()],
  modelId: 'claude-sonnet-4-5',
  onModelChange: () => undefined,
  modelsLoading: false,
  modelsError: null,
  cadProviders: [makeCad()],
  cadProviderId: null,
  onCadProviderChange: () => undefined,
  cadLoading: false,
  cadError: null,
  consentRequired: false,
  consentGranted: false,
  onConsentChange: () => undefined,
  offline: false,
  disabledReason: null,
};

export const CONVERSATION_PROPS: ConversationProps = {
  conversation: makeConversation(),
  activeDesign: null,
  panelOpen: false,
  onTogglePanel: () => undefined,
  onRename: () => true,
  onTogglePin: () => undefined,
  onExportTranscript: () => undefined,
  onDelete: () => undefined,
  onCopyDesignId: () => undefined,
  onNewChat: () => undefined,
  onOpenDesign: () => undefined,
  onOpenExport: () => undefined,
};

export const ONBOARDING_PROPS: OnboardingProps = {
  health: {
    status: 'ok',
    service: 'dawn-cad-studio',
    version: '0.1.0',
    offline: false,
    step_available: true,
    design_available: true,
    integrations: [],
    providers: ['local'],
  },
  settings: {
    credentials: [],
    providers: [makeProvider()],
    offline: false,
  },
  providers: [makeProvider()],
  selectedProviderId: 'anthropic',
  onChooseProvider: () => undefined,
  onNewChat: () => undefined,
  onOpenSettings: () => undefined,
};
