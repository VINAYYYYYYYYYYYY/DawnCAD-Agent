/**
 * The section request: `GET /design/{id}/section?plane=…&offset=…`, cached
 * per (design, plane, offset). A null offset omits the parameter, which asks
 * the backend for its own mid-plane (ADR-0009); the response's `offset_mm` is
 * the resolved value, never a number guessed by this client.
 */

import { useCallback, useEffect, useState } from 'react';

import { getSection } from '../../api/design';
import { formatApiError } from '../../api/errors';
import type { SectionResponse } from '../../api/types';
import type { SectionPlane } from '../../lib/ids';

export interface SectionQueryState {
  data: SectionResponse | null;
  loading: boolean;
  error: string | null;
  reload(): void;
}

interface SectionState {
  requestKey: string | null;
  data: SectionResponse | null;
  loading: boolean;
  error: string | null;
}

const sectionCache = new Map<string, SectionResponse>();

function requestKey(designId: string, plane: SectionPlane, offset: number | null): string {
  return `${designId}:${plane}:${offset === null ? 'mid' : offset}`;
}

/** Test and session hygiene: drop every cached section. */
export function clearSectionCache(): void {
  sectionCache.clear();
}

export function useSection(
  designId: string | null,
  plane: SectionPlane,
  offset: number | null,
  enabled = true,
): SectionQueryState {
  const [nonce, setNonce] = useState(0);
  const [state, setState] = useState<SectionState>({
    requestKey: null,
    data: null,
    loading: false,
    error: null,
  });

  const validOffset = offset === null || Number.isFinite(offset);
  const key = enabled && designId && validOffset ? requestKey(designId, plane, offset) : null;

  useEffect(() => {
    if (!designId || !key) {
      setState({ requestKey: null, data: null, loading: false, error: null });
      return;
    }
    const cached = sectionCache.get(key);
    if (cached) {
      setState({ requestKey: key, data: cached, loading: false, error: null });
      return;
    }
    const controller = new AbortController();
    setState({ requestKey: key, data: null, loading: true, error: null });
    void getSection(designId, plane, offset ?? undefined, controller.signal)
      .then((data) => {
        if (controller.signal.aborted) return;
        sectionCache.set(key, data);
        setState({ requestKey: key, data, loading: false, error: null });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setState({
          requestKey: key,
          data: null,
          loading: false,
          error: formatApiError(error),
        });
      });
    return () => controller.abort();
  }, [designId, plane, offset, key, nonce]);

  const reload = useCallback(() => {
    if (key) sectionCache.delete(key);
    setNonce((value) => value + 1);
  }, [key]);

  const current = state.requestKey === key;
  return {
    data: current ? state.data : null,
    loading: current ? state.loading : Boolean(key),
    error: current ? state.error : null,
    reload,
  };
}
