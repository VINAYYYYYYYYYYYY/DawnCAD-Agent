import { BUDGETS, apiRequest } from './client';
import { assertJournalAfter, assertJournalLimit, parseJournalPage, parseJournalVerify } from './validators';
import type { JournalPage, JournalVerify } from './types';

/** `GET /journal?after=&limit=`. `limit` is bounded to 1–500. */
export async function getJournalPage(
  after: number,
  limit: number,
  signal?: AbortSignal | undefined,
): Promise<JournalPage> {
  const afterChecked = assertJournalAfter(after);
  const limitChecked = assertJournalLimit(limit);
  return apiRequest(
    `/api/studio/journal?after=${encodeURIComponent(String(afterChecked))}&limit=${encodeURIComponent(String(limitChecked))}`,
    {
      timeoutMs: BUDGETS.journal,
      parse: parseJournalPage,
      signal,
    },
  );
}

/** `GET /journal/verify`: the only source of the Chain OK badge. */
export async function verifyJournal(
  signal?: AbortSignal | undefined,
): Promise<JournalVerify> {
  return apiRequest('/api/studio/journal/verify', {
    timeoutMs: BUDGETS.journal,
    parse: parseJournalVerify,
    signal,
  });
}
