import type { CadProviderRecord, HealthResponse, ProviderRecord } from '../../api/types';
import type { Connection } from '../../api/connection';
import { copyText } from '../../lib/clipboard';
import { providerReadiness } from '../../lib/providerReadiness';
import { Badge } from '../shared/Badge';
import { Button } from '../shared/Button';
import { CopyButton } from '../shared/CopyButton';
import { toastError, toastSuccess } from '../shared/Toast';
import {
  FactList,
  MISSING,
  SettingsGroup,
  SettingsSectionShell,
} from './settings-ui';
import type { Fact } from './settings-ui';

export interface AboutSectionProps {
  appVersion: string;
  health: HealthResponse | null;
  providers: readonly ProviderRecord[];
  cadProviders: readonly CadProviderRecord[];
  /** Optional local backend details absorbed from the old Connection tab. */
  connection?: Connection | null | undefined;
  bridgeAvailable?: boolean | undefined;
  onReconnect?: (() => void) | undefined;
  onDisconnect?: (() => void) | undefined;
  onRunSetup?: (() => void) | undefined;
  /** Optional: the shell's build date. The build does not report one today. */
  buildDate?: string | null | undefined;
  /** Optional: the last error code, never its message or secret payload. */
  lastErrorCode?: string | null | undefined;
}

interface Notice {
  name: string;
  licence: string;
}

/**
 * The runtime dependencies that ship in the built window, with the licence
 * each package declares in its own metadata. Build-only tooling is not
 * presented as a bundled runtime dependency.
 */
const NOTICES: readonly Notice[] = [
  { name: 'Inter', licence: 'SIL Open Font License 1.1' },
  { name: 'IBM Plex Mono', licence: 'SIL Open Font License 1.1' },
  { name: 'Lucide', licence: 'ISC' },
  { name: 'React', licence: 'MIT' },
  { name: 'React DOM', licence: 'MIT' },
  { name: 'Radix UI primitives', licence: 'MIT' },
  { name: 'TanStack Query', licence: 'MIT' },
  { name: 'Zustand', licence: 'MIT' },
  { name: 'Three.js', licence: 'MIT' },
  { name: 'Electron', licence: 'MIT' },
  { name: 'Open CASCADE Technology (OCCT 7.9.3)', licence: 'LGPL-2.1-only WITH OCCT-exception-1.0' },
  { name: 'FreeCAD adapter integration (optional host FreeCAD)', licence: 'LGPL-2.0-or-later' },
  { name: 'Chromium / FFmpeg (via Electron)', licence: 'BSD-3-Clause / LGPL-2.1-or-later' },
  { name: 'SQLite (via rusqlite)', licence: 'Public Domain / MIT' },
];

function providerStatus(provider: ProviderRecord): string {
  return providerReadiness(provider).label;
}

const noop = (): void => undefined;

export function AboutSection({
  appVersion,
  health,
  providers,
  cadProviders,
  connection = null,
  bridgeAvailable = false,
  onReconnect = noop,
  onDisconnect = noop,
  onRunSetup = noop,
  buildDate,
  lastErrorCode,
}: AboutSectionProps) {
  const worker = health?.geometry_worker;
  const connected = health?.status === 'ok';
  const cadEngine = worker
    ? worker.version
      ? `OpenCascade ${worker.version}${
          worker.state && worker.state !== 'ready' ? ` · ${worker.state}` : ''
        }`
      : `Geometry worker ${worker.state}`
    : MISSING;
  const facts: Fact[] = [
    { label: 'Version', value: appVersion },
    { label: 'CAD engine', value: cadEngine },
    ...(buildDate ? [{ label: 'Build date', value: buildDate }] : []),
    { label: 'Licence', value: 'MIT OR Apache-2.0', mono: false },
    { label: 'Copyright', value: 'Copyright (c) 2026 Dawn CAD Contributors', mono: false },
  ];

  const diagnostics = [
    `Dawn CAD diagnostics`,
    `app_version=${appVersion}`,
    `backend_version=${health?.version ?? MISSING}`,
    `health=${health?.status ?? MISSING}`,
    `worker_state=${worker?.state ?? MISSING}`,
    `worker_version=${worker?.version ?? MISSING}`,
    `design_available=${health?.design_available === undefined ? MISSING : String(health.design_available)}`,
    `step_available=${health?.step_available === undefined ? MISSING : String(health.step_available)}`,
    ...providers.map((provider) => `provider.${provider.id}=${providerStatus(provider)}`),
    ...cadProviders.map(
      (provider) =>
        `cad.${provider.id}=${provider.available ? 'available' : 'unavailable'}${
          provider.version ? `,${provider.version}` : ''
        }`,
    ),
    `last_error=${lastErrorCode ?? MISSING}`,
  ].join('\n');

  const copyDiagnostics = (): void => {
    void copyText(diagnostics)
      .then(() => toastSuccess('Copied diagnostics'))
      .catch((error: unknown) => {
        toastError(
          `Copy failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      });
  };

  return (
    <SettingsSectionShell
      title="About"
      description="Local-first mechanical design with the AI and CAD tools you choose."
    >
      <SettingsGroup title="App & Engine">
        <FactList facts={facts} ariaLabel="Version facts" />
      </SettingsGroup>

      <div className="settings-connection-card">
        <div className="settings-connection-card__head">
          <div className="settings-connection-card__title">
            <strong>Local backend</strong>
            <Badge tone={connected ? 'success' : 'warning'}>
              {connected ? 'Connected' : 'Unreachable'}
            </Badge>
          </div>
          {connected && connection ? (
            <div className="settings-connection-address">
              <code>{connection.baseUrl}</code>
              <CopyButton value={connection.baseUrl} label="server address" />
            </div>
          ) : (
            <p className="settings-section__hint">Reconnect to resume your work.</p>
          )}
        </div>
        <div className="settings-actions">
          <Button variant="primary" onClick={onReconnect}>
            Reconnect
          </Button>
          {!bridgeAvailable ? (
            <Button disabled={connection === null} onClick={onDisconnect}>
              Disconnect
            </Button>
          ) : null}
          <Button variant="ghost" onClick={onRunSetup}>
            Run setup
          </Button>
        </div>
      </div>

      <SettingsGroup
        title="Diagnostics"
        actions={
          <Button size="sm" variant="ghost" onClick={copyDiagnostics}>
            Copy diagnostics
          </Button>
        }
      >
        <details className="settings-disclosure">
          <summary>View details</summary>
          <pre className="settings-diagnostics" aria-label="Diagnostics block">
            {diagnostics}
          </pre>
        </details>
      </SettingsGroup>

      <details className="settings-disclosure">
        <summary>Open-source notices</summary>
        <div className="settings-notices">
          <ul className="settings-notices__list">
            {NOTICES.map((notice) => (
              <li key={notice.name}>
                <span>{notice.name}</span>
                <span className="settings-notices__licence">{notice.licence}</span>
              </li>
            ))}
          </ul>
        </div>
        <p className="settings-section__hint">
          Licence names come from each package&apos;s own metadata. No external links are opened
          from this window.
        </p>
      </details>

      <details className="settings-disclosure">
        <summary>
          <span role="heading" aria-level={3}>
            Engineering safety &amp; trademarks
          </span>
        </summary>
        <div className="settings-disclosure__body">
          <p className="settings-section__hint">
            Dawn CAD is provided “AS IS”, without warranty of any kind. AI-generated mechanical
            designs and build outputs are not certified for safety-critical, load-bearing structural,
            medical, aerospace, automotive, pressurized, or regulatory-compliance applications. You
            must independently verify dimensions, tolerances, fits, materials, manufacturability, and
            structural integrity before fabrication or use.
          </p>
          <p className="settings-section__hint">
            FreeCAD, Open CASCADE Technology (OCCT), Solid Edge, and all third-party AI providers and
            products named in this application are trademarks or registered trademarks of their
            respective owners. Dawn CAD is not affiliated with, sponsored by, or endorsed by any of
            them, and no affiliation or endorsement is implied.
          </p>
        </div>
      </details>
    </SettingsSectionShell>
  );
}
