/**
 * The 2D drawing request: one `GET /design/{id}/drawing` for all four views,
 * cached per design for the session. A retry clears only that design's entry.
 * The hook never mounts a WebGL canvas; the route returns polylines only.
 */

import { useCallback, useEffect, useState } from 'react';

import { getDrawing } from '../../api/design';
import { formatApiError } from '../../api/errors';
import type { DrawingResponse } from '../../api/types';
import { DRAWING_VIEWS } from '../../lib/ids';

export interface DrawingQueryState {
  data: DrawingResponse | null;
  loading: boolean;
  error: string | null;
  reload(): void;
}

interface DrawingState {
  designId: string | null;
  data: DrawingResponse | null;
  loading: boolean;
  error: string | null;
}

const drawingCache = new Map<string, DrawingResponse>();

/** Test and session hygiene: drop every cached drawing. */
export function clearDrawingCache(): void {
  drawingCache.clear();
}

export function useDrawing(designId: string | null): DrawingQueryState {
  const [nonce, setNonce] = useState(0);
  const [state, setState] = useState<DrawingState>({
    designId: null,
    data: null,
    loading: false,
    error: null,
  });

  useEffect(() => {
    if (!designId) {
      setState({ designId: null, data: null, loading: false, error: null });
      return;
    }
    const cached = drawingCache.get(designId);
    if (cached) {
      setState({ designId, data: cached, loading: false, error: null });
      return;
    }
    const controller = new AbortController();
    setState({ designId, data: null, loading: true, error: null });
    void getDrawing(designId, DRAWING_VIEWS, controller.signal)
      .then((data) => {
        if (controller.signal.aborted) return;
        drawingCache.set(designId, data);
        setState({ designId, data, loading: false, error: null });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        setState({
          designId,
          data: null,
          loading: false,
          error: formatApiError(error),
        });
      });
    return () => controller.abort();
  }, [designId, nonce]);

  const reload = useCallback(() => {
    if (designId) drawingCache.delete(designId);
    setNonce((value) => value + 1);
  }, [designId]);

  const current = state.designId === designId;
  return {
    data: current ? state.data : null,
    loading: current ? state.loading : Boolean(designId),
    error: current ? state.error : null,
    reload,
  };
}
