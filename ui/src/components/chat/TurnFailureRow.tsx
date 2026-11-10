import type { ReactNode } from 'react';

import { EM_DASH } from '../../lib/format';
import { providerFailureGuidance } from '../../lib/providerReadiness';

export interface TurnFailure {
  id: string;
  code: string;
  message: string;
  details?: readonly string[];
  retryable?: boolean;
  /** The local assistant message this failure belongs to, when known. */
  messageId?: string | null;
}

export interface TurnFailureRowProps {
  failure: TurnFailure;
  onRetryFailure?: ((failureId: string) => void) | undefined;
  onGrantConsent?: (() => void) | undefined;
  onOpenApiKeys?: (() => void) | undefined;
  onReconnect?: (() => void) | undefined;
  onCheckBuilds?: (() => void) | undefined;
}

function actionForFailure(failure: TurnFailure, props: TurnFailureRowProps): ReactNode {
  const actions: ReactNode[] = [];
  const code = failure.code.toLowerCase();
  const message = failure.message.toLowerCase();
  const consentFailure = code.includes('consent') || message.includes('consent');
  const workerTimeout = code.includes('geometry_worker_timeout') || message.includes('120 s limit');
  if (failure.retryable && props.onRetryFailure && !workerTimeout) {
    actions.push(
      <button
        key="retry"
        type="button"
        className="btn btn--secondary btn--sm"
        onClick={() => props.onRetryFailure?.(failure.id)}
      >
        Retry
      </button>,
    );
  }
  if (consentFailure && props.onGrantConsent) {
    actions.push(
      <button key="consent" type="button" className="btn btn--secondary btn--sm" onClick={props.onGrantConsent}>
        Grant consent
      </button>,
    );
  }
  if (
    !consentFailure &&
    (code === 'missing_api_key' ||
      code === 'provider_not_configured' ||
      code === 'provider_unavailable' ||
      code === 'provider_timeout' ||
      code === 'provider_subprocess_error') &&
    props.onOpenApiKeys
  ) {
    actions.push(
      <button key="keys" type="button" className="btn btn--secondary btn--sm" onClick={props.onOpenApiKeys}>
        Open provider settings
      </button>,
    );
  }
  if (code.includes('reach') || code.includes('network') || message.includes('reach the backend')) {
    if (props.onReconnect) {
      actions.push(
        <button key="reconnect" type="button" className="btn btn--secondary btn--sm" onClick={props.onReconnect}>
          Reconnect
        </button>,
      );
    }
  }
  if (workerTimeout && props.onCheckBuilds) {
    actions.push(
      <button key="builds" type="button" className="btn btn--secondary btn--sm" onClick={props.onCheckBuilds}>
        Check builds
      </button>,
    );
  }
  return actions.length > 0 ? <div className="chat-error__actions">{actions}</div> : null;
}

/** The error envelope verbatim, never styled as a normal reply (CV-22). */
export function TurnFailureRow(props: TurnFailureRowProps) {
  const { failure } = props;
  const details = failure.details?.filter((detail) => detail.trim().length > 0) ?? [];
  const guidance = providerFailureGuidance(failure.code, [failure.message, ...details].join(' '));
  return (
    <div className="chat-error" role="alert">
      <div className="chat-error__head">
        <span className="chat-error__code">{failure.code || 'error'}</span>
        <span className="chat-error__separator" aria-hidden="true">
          :
        </span>
        <span className="chat-error__message">{failure.message || EM_DASH}</span>
      </div>
      {details.length > 0 ? <p className="chat-error__details">{details.join(' · ')}</p> : null}
      {guidance ? <p className="chat-error__guidance">{guidance}</p> : null}
      {actionForFailure(failure, props)}
    </div>
  );
}
