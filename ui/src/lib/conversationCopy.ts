/**
 * One place for the shared-context copy. The product no longer claims that
 * every turn is independent: a remote turn receives the current message plus
 * a bounded suffix of completed exchanges from this same conversation.
 */

export const RECENT_CONTEXT_SUMMARY =
  'When a remote provider is selected, recent completed turns in this chat are shared with it alongside the current message; other conversations are not included.';

export const CONSENT_CONTEXT_SENTENCE =
  'The selected provider receives this message and recent conversation context from this chat; both leave this machine.';

export const LOCAL_HELPER_LIMIT =
  'The local helper is template-only and uses the current message only; no prompt leaves this machine.';
