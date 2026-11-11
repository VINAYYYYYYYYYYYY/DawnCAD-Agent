import { beforeEach, expect, it } from 'vitest';

import { makeDesign } from '../components/result/result-fixtures';
import { buildConversationHistory, designDigest } from './chatTurns';
import type { ChatMessage } from './conversations';
import { useDesigns } from './designs';

function message(overrides: Partial<ChatMessage>): ChatMessage {
  return {
    id: 'm',
    role: 'user',
    text: '',
    createdAt: '2026-11-11T10:00:00.000Z',
    provider: null,
    model: null,
    usage: null,
    designId: null,
    elapsedMs: null,
    cancelled: false,
    ...overrides,
  };
}

beforeEach(() => useDesigns.getState().clear());

it('summarises a built design in one line with its measured facts', () => {
  const design = makeDesign({ label: 'Housing', material: 'aluminium' });
  const digest = designDigest(design);
  expect(digest).toMatch(/^\[Built design "Housing" \(design_id [0-9a-f]{12}\): /);
  expect(digest).toContain(design.verified ? 'verified' : 'not verified');
  expect(digest).toContain('material aluminium');
  expect(digest.length).toBeLessThanOrEqual(600);
});

it('carries the digest of a built design in the history of a later turn', () => {
  const design = makeDesign({ label: 'Housing' });
  useDesigns.getState().put(design);
  const history = buildConversationHistory([
    message({ id: 'u1', role: 'user', text: 'a housing 80 x 60 x 40 mm' }),
    message({ id: 'a1', role: 'assistant', text: 'Built the housing.', designId: design.design_id, replyToMessageId: 'u1' }),
  ]);
  expect(history).toHaveLength(2);
  expect(history[1]?.content).toContain('Built the housing.');
  expect(history[1]?.content).toContain('[Built design "Housing"');
});
