import type { CadProviderRecord, HealthResponse, ProviderRecord } from '../../api/types';
import { RECENT_CONTEXT_SUMMARY } from '../../lib/conversationCopy';
import { providerReadiness } from '../../lib/providerReadiness';
import { CopyButton } from '../shared/CopyButton';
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
];

function providerStatus(provider: ProviderRecord): string {
  return providerReadiness(provider).label;
}

export function AboutSection({
  appVersion,
  health,
  providers,
  cadProviders,
  buildDate,
  lastErrorCode,
}: AboutSectionProps) {
  const worker = health?.geometry_worker;
  const facts: Fact[] = [
    { label: 'App version', value: appVersion },
    { label: 'Backend version', value: health?.version ?? MISSING },
    {
      label: 'Geometry worker',
      value: worker
        ? `${worker.state} · version ${worker.version ?? MISSING}`
        : MISSING,
    },
    {
      label: 'Build date',
      value: buildDate ?? MISSING,
      title: buildDate ? undefined : 'This build does not report a build date.',
    },
    { label: 'Licence', value: 'MIT OR Apache-2.0', mono: false },
  ];

  const diagnostics = [
    `Kala Studio diagnostics`,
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

  return (
    <SettingsSectionShell
      title="About"
      description="Versions and provenance. Diagnostics here never include the bearer token, API keys, prompts or message text."
    >
      <SettingsGroup title="Versions">
        <FactList facts={facts} ariaLabel="Version facts" />
        <p className="settings-section__hint">
          {RECENT_CONTEXT_SUMMARY} The backend keeps no durable conversation memory of its own.
        </p>
      </SettingsGroup>

      <SettingsGroup title="Open-source notices">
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
      </SettingsGroup>

      <SettingsGroup
        title="Diagnostics"
        actions={<CopyButton value={diagnostics} label="diagnostics" toastMessage="Copied diagnostics" />}
      >
        <pre className="settings-diagnostics" aria-label="Diagnostics block">
          {diagnostics}
        </pre>
        <p className="settings-section__hint">
          The block lists versions, provider ids and statuses, CAD ids and statuses, and the last
          error code only. It contains no secret, prompt or message text.
        </p>
      </SettingsGroup>

      <p className="settings-about__footnote">Kala runs locally. It does not phone home.</p>
    </SettingsSectionShell>
  );
}
