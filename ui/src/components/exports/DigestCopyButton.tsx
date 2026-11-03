import { Copy } from 'lucide-react';

import { copyText } from '../../lib/clipboard';
import { toastError, toastSuccess } from '../shared/Toast';

export interface DigestCopyButtonProps {
  value: string;
  /** The artifact or field name, used in the accessible label and toast. */
  label: string;
}

/**
 * A digest copy button whose accessible name is unique in a list.
 *
 * It deliberately has no tooltip: the export dialog can focus the first copy
 * button when it opens, and a tooltip on focus would cover the header.
 */
export function DigestCopyButton({ value, label }: DigestCopyButtonProps) {
  return (
    <button
      type="button"
      className="icon-btn icon-btn--sm"
      aria-label={`Copy ${label}`}
      onClick={() => {
        void (async () => {
          try {
            await copyText(value);
            toastSuccess(`Copied ${label}`);
          } catch (error) {
            toastError(
              `Copy failed: ${error instanceof Error ? error.message : String(error)}`,
            );
          }
        })();
      }}
    >
      <Copy size={16} strokeWidth={1.5} aria-hidden="true" />
    </button>
  );
}
