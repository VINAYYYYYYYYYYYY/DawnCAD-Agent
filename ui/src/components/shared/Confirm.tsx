import type { ReactNode } from 'react';

import { Button } from './Button';
import { Dialog } from './Dialog';

export interface ConfirmProps {
  open: boolean;
  onOpenChange(open: boolean): void;
  title: string;
  paragraph: ReactNode;
  /** What is not deleted, in `--text-xs`. */
  consequence?: string;
  confirmLabel: string;
  onConfirm(): void;
  tone?: 'danger' | 'primary';
  cancelLabel?: string;
  busy?: boolean;
}

/**
 * A destructive-action guard (SPEC §5.13): 420 px, Cancel focused and first
 * in tab order, the destructive action second.
 */
export function Confirm({
  open,
  onOpenChange,
  title,
  paragraph,
  consequence,
  confirmLabel,
  onConfirm,
  tone = 'danger',
  cancelLabel = 'Cancel',
  busy = false,
}: ConfirmProps) {
  const description = typeof paragraph === 'string' ? { description: paragraph } : {};
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      {...description}
      role="alertdialog"
      className="confirm"
      footer={
        <>
          <Button autoFocus variant="secondary" onClick={() => onOpenChange(false)}>
            {cancelLabel}
          </Button>
          <Button
            variant={tone === 'danger' ? 'danger' : 'primary'}
            onClick={onConfirm}
            loading={busy}
          >
            {confirmLabel}
          </Button>
        </>
      }
    >
      {typeof paragraph === 'string' ? (
        consequence ? (
          <p className="confirm__consequence">{consequence}</p>
        ) : null
      ) : (
        <>
          <div>{paragraph}</div>
          {consequence ? <p className="confirm__consequence">{consequence}</p> : null}
        </>
      )}
    </Dialog>
  );
}
