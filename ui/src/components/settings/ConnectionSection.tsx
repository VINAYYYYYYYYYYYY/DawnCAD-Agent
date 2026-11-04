import type { Connection } from '../../api/connection';
import type { HealthResponse } from '../../api/types';
import { Badge } from '../shared/Badge';
import { Button } from '../shared/Button';
import { CopyButton } from '../shared/CopyButton';
import { FactList, MISSING, SettingsGroup, SettingsSectionShell } from './settings-ui';
import type { Fact } from './settings-ui';

export interface ConnectionSectionProps {
  health: HealthResponse | null;
  connection: Connection | null;
  bridgeAvailable: boolean;
  onReconnect(): void;
  onDisconnect(): void;
  onRunSetup(): void;
}

function connectionState(health: HealthResponse | null, connection: Connection | null): string {
  if (health?.status === 'ok') return 'Connected';
  return connection ? 'Not responding' : 'Unreachable';
}

export function ConnectionSection({
  health,
  connection,
  bridgeAvailable,
  onReconnect,
  onDisconnect,
  onRunSetup,
}: ConnectionSectionProps) {
  const worker = health?.geometry_worker;
  const connected = health?.status === 'ok';
  const facts: Fact[] = [
    { label: 'Backend version', value: health?.version ?? MISSING },
    { label: 'Mode', value: bridgeAvailable ? 'Desktop app' : 'Browser', mono: false },
    {
      label: 'Geometry engine',
      value: worker ? `${worker.state} · ${worker.version ?? MISSING}` : MISSING,
    },
    {
      label: 'STEP export',
      value: health ? (health.step_available ? 'Available' : 'Unavailable') : MISSING,
      mono: false,
    },
    { label: 'Session token', value: 'In memory only (not displayed)', mono: false },
  ];

  return (
    <SettingsSectionShell
      title="Connection"
      description="The local service on this machine that runs chats and CAD builds."
    >
      <div className="settings-connection-card">
        <div className="settings-static-row">
          <strong>Local backend</strong>
          <Badge tone={connected ? 'success' : 'warning'}>{connectionState(health, connection)}</Badge>
        </div>
        {connection ? (
          <div className="settings-connection-address">
            <code>{connection.baseUrl}</code>
            <CopyButton value={connection.baseUrl} label="server address" />
          </div>
        ) : (
          <p className="settings-section__hint">
            Reconnect to resume your work. Your conversations are kept on this device.
          </p>
        )}
        <div className="settings-actions">
          <Button variant="primary" onClick={onReconnect}>
            Reconnect
          </Button>
          <Button disabled={connection === null} onClick={onDisconnect}>
            Disconnect
          </Button>
        </div>
      </div>

      <details className="settings-disclosure">
        <summary>Connection details</summary>
        <FactList ariaLabel="Backend connection facts" facts={facts} />
        <p className="settings-section__hint">
          Disconnecting clears this session’s connection. It does not stop the backend or remove
          designs and files.
        </p>
      </details>

      <SettingsGroup title="Setup">
        <div className="settings-static-row">
          <p className="settings-section__hint">Choose your AI provider and CAD tool again.</p>
          <Button variant="ghost" onClick={onRunSetup}>
            Run setup again
          </Button>
        </div>
      </SettingsGroup>
    </SettingsSectionShell>
  );
}
