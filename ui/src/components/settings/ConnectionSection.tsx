import type { Connection } from '../../api/connection';
import type { HealthResponse } from '../../api/types';
import { Button } from '../shared/Button';
import {
  FactList,
  MISSING,
  SettingsGroup,
  SettingsSectionShell,
} from './settings-ui';
import type { Fact } from './settings-ui';

export interface ConnectionSectionProps {
  health: HealthResponse | null;
  connection: Connection | null;
  bridgeAvailable: boolean;
  onReconnect(): void;
  onDisconnect(): void;
  onRunSetup(): void;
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
  const facts: Fact[] = [
    {
      label: 'Status',
      value: health ? (health.status === 'ok' ? 'Healthy' : health.status) : connection ? 'No health response' : 'Unreachable',
    },
    { label: 'Origin', value: connection?.baseUrl ?? MISSING, title: connection?.baseUrl },
    { label: 'Mode', value: bridgeAvailable ? 'Desktop app' : 'Browser', mono: false },
    { label: 'Backend version', value: health?.version ?? MISSING },
    { label: 'Health', value: health?.status ?? MISSING },
    {
      label: 'STEP export',
      value: health ? (health.step_available ? 'available' : 'unavailable') : MISSING,
      mono: false,
    },
    {
      label: 'Geometry worker',
      value: worker
        ? `${worker.state} · version ${worker.version ?? MISSING} · designs ${
            worker.design_available ? 'available' : 'unavailable'
          }`
        : MISSING,
    },
    { label: 'Token', value: 'In memory only (not displayed)', mono: false },
    {
      label: 'Token source',
      value: bridgeAvailable
        ? 'Desktop bridge'
        : connection
          ? 'Entered in this window'
          : MISSING,
      mono: false,
    },
  ];

  return (
    <SettingsSectionShell
      title="Connection"
      description="The backend runs on this machine and accepts only loopback origins. The bearer token is held in this window's memory and is never displayed."
    >
      <SettingsGroup title="Backend">
        <FactList facts={facts} ariaLabel="Backend connection facts" />
      </SettingsGroup>

      <SettingsGroup title="Session">
        <div className="settings-actions">
          <Button variant="primary" onClick={onReconnect}>
            Reconnect
          </Button>
          <Button disabled={connection === null} onClick={onDisconnect}>
            Disconnect
          </Button>
          <Button variant="ghost" onClick={onRunSetup}>
            Run setup again
          </Button>
        </div>
        <p className="settings-section__hint">
          Reconnect asks the desktop bridge for a fresh connection, or reuses this window&apos;s
          token in browser mode. If the backend restarted, its old token is refused and you are asked
          for the new one.
        </p>
        <p className="settings-section__hint">
          Disconnect clears the token from memory and returns to the setup card. It does not stop the
          backend process, and it does not delete designs, artifacts or the journal.
        </p>
      </SettingsGroup>

      <SettingsGroup title="What to expect">
        <ul className="settings-bullets">
          <li>
            The token changes on every backend launch unless the backend was started with{' '}
            <code>KALA_STUDIO_TOKEN</code>.
          </li>
          <li>The backend refuses cross-origin pages by design.</li>
          <li>
            A different data directory after a restart means earlier designs and journal events are
            not available; they are not shown as if they loaded.
          </li>
        </ul>
      </SettingsGroup>
    </SettingsSectionShell>
  );
}
