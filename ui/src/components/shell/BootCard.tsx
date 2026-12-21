import { useState } from 'react';

import type { BootPhase } from '../../state/session';
import { Button } from '../shared/Button';
import { Input } from '../shared/Input';
import { SunMark } from '../shared/BrandMarks';

export interface BootCardProps {
  phase: BootPhase;
  error: string | null;
  authLost: boolean;
  baseUrl: string | null;
  bridgeAvailable: boolean;
  /** Returns true when the health route answered. */
  onConnect(baseUrl: string, token: string): Promise<boolean>;
  onRetry(): void;
  onOpenSetup(): void;
  appVersion: string;
}

const DEFAULT_BASE_URL = 'http://127.0.0.1:8765';

/** The boot card: connecting, slow, error and the browser token path. */
export function BootCard({
  phase,
  error,
  authLost,
  baseUrl,
  bridgeAvailable,
  onConnect,
  onRetry,
  onOpenSetup,
  appVersion,
}: BootCardProps) {
  const [showSetup, setShowSetup] = useState(false);
  const [url, setUrl] = useState(baseUrl ?? DEFAULT_BASE_URL);
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  if (phase === 'ready') return null;

  const connect = async (): Promise<void> => {
    setBusy(true);
    setFormError(null);
    const entered = token;
    setToken('');
    try {
      const connected = await onConnect(url.trim(), entered);
      if (!connected) setFormError('The backend did not answer the health route.');
    } catch (submitError) {
      setFormError(submitError instanceof Error ? submitError.message : String(submitError));
    } finally {
      setBusy(false);
    }
  };

  const form = (
    <div className="stack">
      {baseUrl === null ? (
        <Input
          label="Backend origin"
          value={url}
          onChange={(event) => setUrl(event.target.value)}
          mono
          spellCheck={false}
        />
      ) : null}
      <Input
        label="Session token"
        type="password"
        value={token}
        onChange={(event) => setToken(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && token.length > 0 && !busy) void connect();
        }}
        hint="Held in this window only. Never stored, logged or put in a URL."
        autoComplete="off"
        spellCheck={false}
        autoFocus
      />
      {formError ? <div className="boot-card__error" role="alert">
          {formError}
        </div> : null}
      <div className="boot-card__actions">
        <Button
          variant="primary"
          loading={busy}
          disabled={token.trim().length === 0}
          onClick={() => void connect()}
        >
          Connect
        </Button>
      </div>
    </div>
  );

  return (
    <div className="boot-screen">
      <div className="boot-card" role="status" aria-live="polite">
        <div className="boot-card__brand">
          <SunMark size={56} animation={phase === 'error' ? 'set' : 'cycle'} />
          <div>
            <div className="boot-card__title">
              {import.meta.env.VITE_APP_CHANNEL === 'dev' ? 'Dawn CAD (dev)' : 'Dawn CAD'}
            </div>
            <div className="boot-card__status">
              {phase === 'error'
                ? 'The local backend did not answer.'
                : phase === 'slow'
                  ? 'Still connecting…'
                  : phase === 'needs-token'
                    ? authLost
                      ? 'The backend restarted and this session’s token is no longer valid.'
                      : 'Paste the session token to connect.'
                    : 'Connecting to the local backend…'}
            </div>
          </div>
        </div>

        {phase === 'starting' || phase === 'connecting' || phase === 'slow' ? (
          <div className="indeterminate-bar" aria-hidden="true" />
        ) : null}

        {phase === 'slow' ? (
          <div className="boot-card__status">
            The backend may still be starting. This does not block the window.
          </div>
        ) : null}

        {error ? <div className="boot-card__error" role="alert">
            {error}
          </div> : null}

        {phase === 'needs-token' || (phase === 'error' && showSetup) ? form : null}

        {phase === 'error' ? (
          <div className="boot-card__actions">
            <Button variant="secondary" onClick={onRetry}>
              Retry
            </Button>
            <Button
              variant="primary"
              onClick={() => {
                setShowSetup(true);
                onOpenSetup();
              }}
            >
              Open setup
            </Button>
          </div>
        ) : null}

        {phase === 'needs-token' && bridgeAvailable ? (
          <div className="boot-card__actions">
            <Button variant="secondary" onClick={onRetry}>
              Retry the desktop bridge
            </Button>
          </div>
        ) : null}

        {phase === 'needs-token' && baseUrl === null && !showSetup ? (
          <button type="button" className="boot-card__facts" onClick={() => setShowSetup(true)}>
            Open setup to enter a different backend origin
          </button>
        ) : null}

        <div className="boot-card__facts">
          <span>App version {appVersion}</span>
          <span>Loopback only · no telemetry</span>
        </div>
      </div>
    </div>
  );
}
