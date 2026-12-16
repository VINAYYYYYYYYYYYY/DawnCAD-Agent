import { useEffect, useId, useState } from 'react';

import { Button } from './Button';
import { Dialog } from './Dialog';
import '../../styles/settings.css';

export interface SafetyDisclaimerDialogProps {
  open: boolean;
  /** Called only after the acknowledgement checkbox is ticked and confirmed. */
  onAccept?: (() => void) | undefined;
  /** Alias for `onAccept` for callers that name the primary action confirm. */
  onConfirm?: (() => void) | undefined;
  onCancel?: (() => void) | undefined;
  onOpenChange?: ((open: boolean) => void) | undefined;
}

const CHECKBOX_LABEL =
  'I understand that Dawn CAD outputs require independent engineering verification before fabrication or use.';

/**
 * One-time engineering safety gate before the first CAD build or export.
 * The acknowledgement is never pre-checked; only an explicit tick enables
 * “Continue to build”.
 */
export function SafetyDisclaimerDialog({
  open,
  onAccept,
  onConfirm,
  onCancel,
  onOpenChange,
}: SafetyDisclaimerDialogProps) {
  const [checked, setChecked] = useState(false);
  const checkboxId = useId();

  useEffect(() => {
    if (open) setChecked(false);
  }, [open]);

  const cancel = (): void => {
    if (onCancel) onCancel();
    else onOpenChange?.(false);
  };

  const accept = (): void => {
    if (!checked) return;
    const action = onAccept ?? onConfirm;
    if (action) action();
    else onOpenChange?.(false);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) cancel();
        else onOpenChange?.(true);
      }}
      title="Engineering safety notice"
      description="Read and acknowledge this notice before building or exporting CAD parts."
      className="safety-disclaimer"
      footer={
        <>
          <Button variant="secondary" onClick={cancel}>
            Cancel
          </Button>
          <Button variant="primary" onClick={accept} disabled={!checked}>
            Continue to build
          </Button>
        </>
      }
    >
      <div className="safety-disclaimer__body">
        <p className="safety-disclaimer__text">
          Dawn CAD is an AI-assisted mechanical design aid provided <strong>“AS IS”</strong>,
          without warranty of any kind (MIT OR Apache-2.0).
        </p>
        <p className="safety-disclaimer__text">
          Outputs are <strong>not</strong> certified for safety-critical, load-bearing structural,
          medical, aerospace, automotive, pressurized, or regulatory-compliance applications.
        </p>
        <p className="safety-disclaimer__text">
          You must independently verify all dimensions, tolerances, fits, materials,
          manufacturability, and structural integrity before machining, 3D printing, or putting
          any part into service.
        </p>
        <label className="safety-disclaimer__check" htmlFor={checkboxId}>
          <input
            id={checkboxId}
            type="checkbox"
            checked={checked}
            onChange={(event) => setChecked(event.currentTarget.checked)}
          />
          <span>{CHECKBOX_LABEL}</span>
        </label>
      </div>
    </Dialog>
  );
}
