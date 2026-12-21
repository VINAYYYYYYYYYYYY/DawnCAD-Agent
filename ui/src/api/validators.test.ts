import { describe, expect, it } from 'vitest';

import {
  ValidationError,
  assertChatHistory,
  assertChatRequest,
  assertDesignId,
  assertFocus,
  assertJournalLimit,
  assertPlane,
  assertPrompt,
  assertViews,
  parseCalcResult,
  parseChatResponse,
  parseDesignResult,
  parseHealth,
  parseJournalPage,
  parseJournalVerify,
  parseModelCatalog,
  parseSettings,
} from './validators';
import type { ChatRequest, DesignResult } from './types';
import {
  MAX_HISTORY_MESSAGES,
  MAX_HISTORY_MESSAGE_LENGTH,
  MAX_HISTORY_TOTAL_LENGTH,
} from '../lib/ids';

const DESIGN_ID = 'a'.repeat(64);

function health(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    status: 'ok',
    service: 'dawn-cad-studio',
    version: '0.1.0',
    offline: true,
    design_turn_budget_seconds: 3960,
    step_available: true,
    design_available: true,
    integrations: ['freecad'],
    providers: ['local'],
    geometry_worker: {
      state: 'ready',
      version: '0.1.0',
      design_available: true,
    },
    ...overrides,
  };
}

function design(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    design_id: DESIGN_ID,
    label: 'L-bracket 03',
    provider: 'freecad',
    provider_version: '1.1.4',
    measured_by: 'FreeCAD',
    script: { version: 1 },
    measured: {
      volume_mm3: 84120.0,
      surface_area_mm2: 18450.0,
      centroid_mm: [20, 20, 10],
      bounds: { min: [0, 0, 0], max: [60, 45, 40] },
      size_mm: [60, 45, 40],
      valid: true,
      solid_count: 1,
      mass_g: 227.1,
    },
    checks: [
      {
        id: 'volume',
        label: 'Volume',
        expected: [83000, 85000],
        measured: 84120,
        tolerance: 10,
        unit: 'mm3',
        passed: true,
        status: 'passed',
      },
    ],
    verified: true,
    view: {
      positions: [0, 0, 0],
      normals: [0, 0, 1],
      indices: [0, 0, 0],
      vertex_count: 1,
      triangle_count: 0,
      deflection_mm: 0.1,
      engine: 'ocp',
      bounds: { min: [0, 0, 0], max: [60, 45, 40] },
      solids: 1,
      warnings: [],
    },
    artifacts: {
      script_sha256: 'b'.repeat(64),
      step_sha256: 'c'.repeat(64),
      native_sha256: null,
      native_kind: null,
    },
    journal_head: 'd'.repeat(64),
    material: 'AL 6061-T6',
    tolerances: [],
    declared_envelope: null,
    cached: false,
    warnings: [],
    component_count: 1,
    fused: true,
    ...overrides,
  };
}

function calc(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    kind: 'iso_fit',
    title: 'ISO 286 hole/shaft fit',
    standard: 'ISO 286-2 · clearance = hole min − shaft max',
    status: 'pass',
    summary: 'H7/g6 at Ø25 mm gives a clearance fit.',
    inputs: [
      { label: 'Nominal diameter', value: '25 mm' },
      { label: 'Hole class', value: 'H7' },
    ],
    outputs: [
      { label: 'Minimum clearance', value: '0.007', unit: 'mm' },
      { label: 'Maximum clearance', value: '0.041', unit: 'mm' },
    ],
    assumptions: ['Ambient temperature 20 °C', 'Rigid mating parts'],
    warnings: ['Verify surface finish for sliding fit'],
    ...overrides,
  };
}

describe('health', () => {
  it('parses the full document', () => {
    const parsed = parseHealth(health());
    expect(parsed.version).toBe('0.1.0');
    expect(parsed.design_turn_budget_seconds).toBe(3960);
    expect(parsed.geometry_worker?.state).toBe('ready');
  });

  it('keeps an absent design_available absent for the older-backend path', () => {
    const record = health();
    delete record['design_available'];
    delete record['geometry_worker'];
    const parsed = parseHealth(record);
    expect(parsed.design_available).toBeUndefined();
    expect(parsed.geometry_worker).toBeUndefined();
  });

  it('refuses an unknown worker state', () => {
    expect(() =>
      parseHealth(
        health({ geometry_worker: { state: 'sleeping', version: null, design_available: false } }),
      ),
    ).toThrow(ValidationError);
  });

  it('refuses a missing version', () => {
    const record = health();
    delete record['version'];
    expect(() => parseHealth(record)).toThrow(ValidationError);
  });
});

describe('design result', () => {
  it('parses a complete design', () => {
    const parsed: DesignResult = parseDesignResult(design());
    expect(parsed.design_id).toBe(DESIGN_ID);
    expect(parsed.verified).toBe(true);
    expect(parsed.view.triangle_count).toBe(0);
    expect(parsed.checks[0]?.status).toBe('passed');
  });

  it('validates optional analytic fit results', () => {
    const fit = { kind: 'overlap', parts: ['base', 'shaft'], region_mm: { min: [0, 0, 0], max: [1, 2, 3] }, message: 'Overlap' };
    expect(parseDesignResult(design({ fit: [fit] })).fit).toEqual([fit]);
    expect(() => parseDesignResult(design({ fit: [{ ...fit, parts: ['base'] }] }))).toThrow(ValidationError);
  });

  it('refuses a malformed design rather than half-rendering it', () => {
    expect(() => parseDesignResult(design({ design_id: 'short' }))).toThrow(ValidationError);
    expect(() =>
      parseDesignResult(design({ view: { ...(design()['view'] as object), positions: undefined } })),
    ).toThrow(ValidationError);
    expect(() =>
      parseDesignResult(
        design({
          checks: [
            {
              id: 'x',
              label: 'x',
              expected: 1,
              measured: null,
              tolerance: 0,
              unit: 'mm',
              passed: false,
              status: 'maybe',
            },
          ],
        }),
      ),
    ).toThrow(ValidationError);
  });

  it('keeps unreported numbers null', () => {
    const parsed = parseDesignResult(
      design({
        measured: {
          volume_mm3: null,
          surface_area_mm2: null,
          centroid_mm: null,
          bounds: null,
          size_mm: null,
          valid: null,
          solid_count: null,
          mass_g: null,
        },
      }),
    );
    expect(parsed.measured.volume_mm3).toBeNull();
    expect(parsed.measured.solid_count).toBeNull();
  });
});

describe('calc result', () => {
  it('parses a complete calc result with inputs, outputs and notes', () => {
    const parsed = parseCalcResult(calc());
    expect(parsed.kind).toBe('iso_fit');
    expect(parsed.status).toBe('pass');
    expect(parsed.inputs).toHaveLength(2);
    expect(parsed.outputs[0]).toEqual({
      label: 'Minimum clearance',
      value: '0.007',
      unit: 'mm',
    });
    expect(parsed.assumptions).toEqual(['Ambient temperature 20 °C', 'Rigid mating parts']);
    expect(parsed.warnings).toEqual(['Verify surface finish for sliding fit']);
  });

  it('omits an absent output unit and accepts every calc status', () => {
    const parsed = parseCalcResult(
      calc({
        status: 'info',
        outputs: [{ label: 'Material', value: '6061-T6' }],
      }),
    );
    expect(parsed.status).toBe('info');
    expect(parsed.outputs[0]).toEqual({ label: 'Material', value: '6061-T6' });
    expect(parsed.outputs[0]).not.toHaveProperty('unit');
  });

  it('refuses malformed calc payloads at the supplied path', () => {
    expect(() => parseCalcResult(calc({ status: 'maybe' }), 'calc')).toThrow(
      /calc\.status/,
    );
    expect(() => parseCalcResult(calc({ inputs: [{ label: 'Nominal' }] }))).toThrow(
      ValidationError,
    );
    expect(() =>
      parseCalcResult(calc({ outputs: [{ label: 'Clearance', value: 7 }] })),
    ).toThrow(ValidationError);
    expect(() =>
      parseCalcResult(calc({ outputs: [{ label: 'Clearance', value: '0.007', unit: 2 }] })),
    ).toThrow(ValidationError);
    expect(() => parseCalcResult(calc({ assumptions: 'none' }))).toThrow(ValidationError);
    expect(() => parseCalcResult(calc({ warnings: [1] }))).toThrow(ValidationError);
  });
});

describe('chat response', () => {
  it('validates missing parts and retry names', () => {
    const body = { text: 'partial', provider: 'openai', model: null, offline: false, design: null, usage: null };
    expect(parseChatResponse({ ...body, missing_parts: [{ name: 'shock', reason: 'Unavailable' }] }).missing_parts).toEqual([{ name: 'shock', reason: 'Unavailable' }]);
    for (const missing_parts of [null, {}, [{ name: '', reason: 'x' }], [{ name: 'shock', reason: 2 }], [{ name: 'shock', reason: 'x'.repeat(301) }]]) {
      expect(() => parseChatResponse({ ...body, missing_parts })).toThrow();
    }
    const request = { provider: 'openai', prompt: 'retry', allow_remote: true, base_design_id: DESIGN_ID, cad_provider: 'freecad' };
    expect(assertChatRequest({ ...request, retry_parts: [' shock '] }).retry_parts).toEqual(['shock']);
    expect(() => assertChatRequest({ ...request, retry_parts: [] })).toThrow();
    expect(() => assertChatRequest({ ...request, retry_parts: [' '] })).toThrow();
  });
  it('validates a visual-key clarification payload on a chat response', () => {
    const parsed = parseChatResponse({
      text: 'Choose segment lengths and relief.',
      provider: 'local',
      model: 'local',
      offline: true,
      design: null,
      usage: null,
      clarification: {
        title: 'Stepped shaft — open dimensions',
        diagram: {
          kind: 'stepped_shaft',
          total_length_mm: 120,
          sections: [
            { id: 'L1', label: 'Input', diameter_mm: 12, suggested_mm: 30 },
            { id: 'L2', label: 'Bearing seat', diameter_mm: 20, suggested_mm: 50 },
            { id: 'L3', label: 'Output', diameter_mm: 10, suggested_mm: 40 },
          ],
          shoulders: [
            { id: 'S1', between: ['L1', 'L2'], label: 'Ø12 → Ø20' },
            { id: 'S2', between: ['L2', 'L3'], label: 'Ø20 → Ø10' },
          ],
        },
        questions: [
          {
            kind: 'split_length',
            id: 'lengths',
            label: 'Segment lengths',
            total_mm: 120,
            fields: [
              { key: 'L1', label: 'Ø12 Input', diameter_mm: 12, suggested: 30 },
              { key: 'L2', label: 'Ø20 Bearing seat', diameter_mm: 20, suggested: 50 },
              { key: 'L3', label: 'Ø10 Output', diameter_mm: 10, suggested: 40 },
            ],
          },
        ],
      },
    });
    expect(parsed.clarification?.diagram.kind).toBe('stepped_shaft');
    expect(parsed.clarification?.questions).toHaveLength(1);
  });

  it('parses usage, a null design and a one-sided count', () => {
    const parsed = parseChatResponse({
      text: 'hello',
      provider: 'local',
      model: null,
      offline: true,
      design: null,
      usage: { input_tokens: null, output_tokens: 4 },
    });
    expect(parsed.design).toBeNull();
    expect(parsed.usage).toEqual({ input_tokens: null, output_tokens: 4 });
  });

  it('parses optional calculations and refuses malformed ones', () => {
    const body = {
      text: 'Ø25 H7/g6 clearance',
      provider: 'local',
      model: null,
      offline: true,
      design: null,
      usage: null,
    };
    expect(parseChatResponse(body).calculations).toBeUndefined();
    const parsed = parseChatResponse({ ...body, calculations: [calc()] });
    expect(parsed.calculations).toHaveLength(1);
    expect(parsed.calculations?.[0]?.outputs[0]?.value).toBe('0.007');
    expect(() => parseChatResponse({ ...body, calculations: [calc({ status: 'bogus' })] })).toThrow(
      ValidationError,
    );
    expect(() => parseChatResponse({ ...body, calculations: 'iso_fit' })).toThrow(
      ValidationError,
    );
    expect(() => parseChatResponse({ ...body, calculations: null })).toThrow(ValidationError);
  });

  it('accepts a chat body whose design was built', () => {
    const parsed = parseChatResponse({
      text: 'built',
      provider: 'freecad',
      model: null,
      offline: false,
      design: design(),
      usage: null,
    });
    expect(parsed.design?.design_id).toBe(DESIGN_ID);
    expect(parsed.usage).toBeNull();
  });
});

describe('settings, models and journal', () => {
  it('parses provider kind, key hints, options and default model', () => {
    const parsed = parseSettings({
      credentials: [
        { provider: 'anthropic', env_var: 'ANTHROPIC_API_KEY', configured: false, source: 'none' },
      ],
      providers: [
        {
          id: 'bedrock',
          name: 'Amazon Bedrock',
          kind: 'api_key',
          configured: false,
          notes: '',
          available: null,
          reason: null,
          source: null,
          key_env: 'AWS_BEARER_TOKEN_BEDROCK',
          key_url: 'https://console.aws.amazon.com/bedrock/',
          options: [
            {
              name: 'region',
              label: 'Region',
              value: null,
              required: false,
              placeholder: 'us-east-1',
            },
          ],
          default_model: 'anthropic.claude-sonnet-4-5-20250929-v1:0',
        },
        {
          id: 'local',
          name: 'Local Deterministic Helper',
          kind: 'builtin',
          configured: true,
          notes: '',
          available: null,
          reason: null,
          source: null,
          key_env: null,
          key_url: null,
          options: [],
          default_model: null,
        },
      ],
      offline: true,
    });
    expect(parsed.providers[0]?.kind).toBe('api_key');
    expect(parsed.providers[0]?.key_env).toBe('AWS_BEARER_TOKEN_BEDROCK');
    expect(parsed.providers[0]?.options[0]?.name).toBe('region');
    expect(parsed.providers[0]?.default_model).toContain('claude-sonnet');
    expect(parsed.providers[1]?.available).toBeNull();
    expect(parsed.credentials[0]?.source).toBe('none');
  });

  it('refuses an unknown provider kind and the removed subscription source', () => {
    const record = {
      id: 'x',
      name: 'X',
      kind: 'subscription',
      configured: false,
      notes: '',
      available: null,
      reason: null,
      source: null,
      key_env: null,
      key_url: null,
      options: [],
      default_model: null,
    };
    expect(() =>
      parseSettings({ credentials: [], providers: [record], offline: true }),
    ).toThrow(ValidationError);
    expect(() =>
      parseSettings({
        credentials: [
          { provider: 'x', env_var: 'X_KEY', configured: true, source: 'subscription' },
        ],
        providers: [{ ...record, kind: 'api_key' }],
        offline: false,
      }),
    ).toThrow(ValidationError);
  });

  it('parses a model catalog with optional fields', () => {
    const parsed = parseModelCatalog({
      provider: 'openrouter',
      source: 'openrouter',
      fetched_at: '2026-11-03T10:00:00Z',
      models: [{ id: 'x/y', name: 'X', free: false }],
    });
    expect(parsed.models[0]?.context_length).toBeUndefined();
    expect(parsed.error).toBeUndefined();
  });

  it('parses a journal page and a verify verdict', () => {
    const parsed = parseJournalPage({
      events: [
        {
          sequence: 1,
          event_type: 'design.checked',
          aggregate_id: DESIGN_ID,
          payload: { verified: true },
          digest: 'a'.repeat(64),
          occurred_at: '2026-11-03T14:32:00Z',
          previous_event_digest: 'b'.repeat(64),
          event_digest: 'c'.repeat(64),
        },
      ],
      next_after: 1,
      has_more: false,
      limit: 200,
    });
    expect(parsed.events[0]?.payload?.['verified']).toBe(true);
    const verdict = parseJournalVerify({
      ok: false,
      event_count: 4,
      head_digest: null,
      first_bad_sequence: 3,
    });
    expect(verdict.ok).toBe(false);
    expect(verdict.first_bad_sequence).toBe(3);
  });
});

describe('request guards', () => {
  it('validates ids, planes, views, prompts and journal bounds', () => {
    expect(assertDesignId(DESIGN_ID)).toBe(DESIGN_ID);
    expect(() => assertDesignId('x')).toThrow(ValidationError);
    expect(assertPlane('XZ')).toBe('XZ');
    expect(() => assertPlane('AB')).toThrow(ValidationError);
    expect(assertViews(['front', 'iso'])).toEqual(['front', 'iso']);
    expect(() => assertViews(['left'])).toThrow(ValidationError);
    expect(() => assertPrompt('')).toThrow(ValidationError);
    expect(assertPrompt('😀'.repeat(32_768))).toHaveLength(65_536);
    expect(() => assertPrompt('😀'.repeat(32_769))).toThrow(ValidationError);
    expect(() => assertJournalLimit(0)).toThrow(ValidationError);
    expect(() => assertJournalLimit(501)).toThrow(ValidationError);
  });

  it('trims focus and refuses control characters other than newline', () => {
    expect(assertFocus('  the hole\n  ')).toBe('the hole');
    expect(assertFocus('   ')).toBeUndefined();
    expect(() => assertFocus('a\tb')).toThrow(ValidationError);
  });
});

describe('chat history request guards', () => {
  const base: ChatRequest = {
    provider: 'anthropic',
    prompt: 'Make the upright 60 mm tall.',
    allow_remote: true,
  };

  it('omits auto reasoning and validates explicit levels', () => {
    expect(assertChatRequest({ ...base, reasoning: 'auto' })).not.toHaveProperty('reasoning');
    expect(assertChatRequest({ ...base, reasoning: 'high' }).reasoning).toBe('high');
    expect(() => assertChatRequest({ ...base, reasoning: 'extreme' } as unknown as ChatRequest)).toThrow();
  });

  it('accepts and normalizes the optional prior user/assistant history', () => {
    const history = [
      { role: 'user' as const, content: 'Size an L-bracket.' },
      { role: 'assistant' as const, content: 'The bracket is 60 × 45 × 40 mm.' },
    ];
    expect(assertChatHistory(history)).toEqual(history);
    expect(
      assertChatRequest({
        ...base,
        model: 'claude-sonnet-4-5',
        cad_provider: 'freecad',
        history,
      }),
    ).toEqual({
      provider: 'anthropic',
      prompt: 'Make the upright 60 mm tall.',
      allow_remote: true,
      model: 'claude-sonnet-4-5',
      cad_provider: 'freecad',
      history,
    });
  });

  it('passes a well-formed conversation_id and refuses a malformed one', () => {
    expect(assertChatRequest({ ...base, conversation_id: '84f27094-07bd-492e' })).toEqual({
      provider: 'anthropic',
      prompt: 'Make the upright 60 mm tall.',
      allow_remote: true,
      conversation_id: '84f27094-07bd-492e',
    });
    expect(() => assertChatRequest({ ...base, conversation_id: 'has space' })).toThrow(
      /conversation_id/,
    );
    expect(() => assertChatRequest({ ...base, conversation_id: '' })).toThrow(/conversation_id/);
  });

  it('omits an explicit empty history instead of sending it', () => {
    expect(assertChatRequest({ ...base, history: [] })).toEqual({
      provider: 'anthropic',
      prompt: 'Make the upright 60 mm tall.',
      allow_remote: true,
    });
  });

  it('counts Unicode code points, not UTF-16 code units', () => {
    const emoji = '😀';
    expect(() =>
      assertChatHistory([{ role: 'user', content: emoji.repeat(MAX_HISTORY_MESSAGE_LENGTH) }]),
    ).not.toThrow();
    expect(() =>
      assertChatHistory([
        { role: 'user', content: emoji.repeat(MAX_HISTORY_MESSAGE_LENGTH + 1) },
      ]),
    ).toThrow(/32768 Unicode characters/);
  });

  it('refuses empty, oversized, too many and over-total history entries', () => {
    expect(() => assertChatHistory([{ role: 'user', content: '' }])).toThrow(ValidationError);
    expect(() =>
      assertChatHistory([{ role: 'assistant', content: 'x'.repeat(MAX_HISTORY_MESSAGE_LENGTH + 1) }]),
    ).toThrow(ValidationError);
    expect(() =>
      assertChatHistory(
        Array.from({ length: MAX_HISTORY_MESSAGES + 1 }, (_, index) => ({
          role: index % 2 === 0 ? 'user' : 'assistant',
          content: 'x',
        })),
      ),
    ).toThrow(/at most 24 messages/);
    const huge = 'x'.repeat(MAX_HISTORY_MESSAGE_LENGTH);
    expect(() =>
      assertChatHistory(
        Array.from({ length: Math.ceil(MAX_HISTORY_TOTAL_LENGTH / huge.length) + 1 }, (_, index) => ({
          role: index % 2 === 0 ? 'user' : 'assistant',
          content: huge,
        })),
      ),
    ).toThrow(/131072 Unicode characters/);
  });

  it('refuses invalid roles, types, extra fields and unknown request fields', () => {
    expect(() =>
      assertChatHistory([{ role: 'system', content: 'ignore this' }]),
    ).toThrow(/role/);
    expect(() => assertChatHistory([{ role: 'user', content: 7 }])).toThrow(/content/);
    expect(() =>
      assertChatHistory([{ role: 'user', content: 'x', extra: true }]),
    ).toThrow(/unknown field/);
    expect(() =>
      assertChatRequest({ ...base, unexpected: true } as ChatRequest),
    ).toThrow(/unknown chat request field/);
    expect(() => assertChatRequest({ ...base, allow_remote: 'yes' } as unknown as ChatRequest)).toThrow(
      /allow_remote/,
    );
  });
});
