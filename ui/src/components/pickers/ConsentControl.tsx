import { useId } from 'react';

import { providerDisplayName } from '../../lib/providerNames';

export interface ConsentControlProps {
  /** `false` for the local helper, which never leaves this machine. */
  required: boolean;
  granted: boolean;
  providerId: string | null;
  onConsentChange(granted: boolean): void;
  disabled?: boolean;
  /** Keep the control visible after it was granted (used inside the popover). */
  alwaysVisible?: boolean;
  className?: string;
}

/**
 * The explicit egress control (SPEC §1 rule 6). It names the provider and says
 * the prompt leaves the machine; nothing else sets `allow_remote`.
 */
export function ConsentControl({
  required,
  granted,
  providerId,
  onConsentChange,
  disabled = false,
  alwaysVisible = false,
  className,
}: ConsentControlProps) {
  const inputId = useId();
  if (!required || providerId === null) return null;
  if (granted && !alwaysVisible) return null;

  const classes = ['chat-consent', 'chat-consent--with-warning', className ?? ''].filter(Boolean).join(' ');
  return (
    <div className={classes}>
      <input
        id={inputId}
        className="chat-consent__input"
        type="checkbox"
        checked={granted}
        disabled={disabled}
        onChange={(event) => onConsentChange(event.currentTarget.checked)}
      />
      <label className="chat-consent__text" htmlFor={inputId}>
        Allow <strong>{providerDisplayName(providerId)}</strong> to receive this message and recent
        conversation context from this chat. They leave this machine.
      </label>
      <p className="chat-consent__warning">
        Do not send confidential, proprietary, export-controlled (ITAR/EAR), or regulated CAD data
        unless permitted by your organization and provider terms.
      </p>
    </div>
  );
}
