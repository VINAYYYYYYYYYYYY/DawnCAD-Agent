import { Copy } from 'lucide-react';

import { copyText } from '../../lib/clipboard';
import { toastError, toastSuccess } from './Toast';
import { Button } from './Button';
import type { ButtonSize, ButtonVariant } from './Button';

export interface CopyButtonProps {
  value: string;
  /** The name of the thing being copied, used in the toast. */
  label: string;
  toastMessage?: string;
  variant?: ButtonVariant;
  size?: ButtonSize;
  disabled?: boolean;
}

/** Copies a reported value and confirms it with a toast. */
export function CopyButton({
  value,
  label,
  toastMessage,
  variant = 'ghost',
  size = 'sm',
  disabled = false,
}: CopyButtonProps) {
  return (
    <Button
      variant={variant}
      size={size}
      disabled={disabled}
      leadingIcon={<Copy size={14} strokeWidth={1.5} aria-hidden="true" />}
      onClick={() => {
        void copyText(value)
          .then(() => toastSuccess(toastMessage ?? `Copied ${label}`))
          .catch((error: unknown) => {
            toastError(
              `Copy failed: ${error instanceof Error ? error.message : String(error)}`,
            );
          });
      }}
    >
      Copy
    </Button>
  );
}
