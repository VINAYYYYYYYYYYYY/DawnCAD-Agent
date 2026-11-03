/** Clipboard feedback for the copy actions in the conversation view. */

import { useCallback, useEffect, useRef, useState } from 'react';

import { copyText } from '../../lib/clipboard';
import { toastError, toastSuccess } from '../shared/Toast';

export interface CopyFeedback {
  copied: boolean;
  copy(value: string, label: string): void;
}

/** Copy one reported value and keep a short local confirmation on the button. */
export function useCopyFeedback(resetMs = 1_600): CopyFeedback {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  const copy = useCallback(
    (value: string, label: string): void => {
      void copyText(value)
        .then(() => {
          setCopied(true);
          toastSuccess(`Copied ${label}`);
          if (timer.current) clearTimeout(timer.current);
          timer.current = setTimeout(() => setCopied(false), resetMs);
        })
        .catch((error: unknown) => {
          toastError(`Copy failed: ${error instanceof Error ? error.message : String(error)}`);
        });
    },
    [resetMs],
  );

  return { copied, copy };
}
