import { RefreshCw } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';

import type { CadProviderRecord, IntegrationRecord } from '../../api/types';
import { formatTimestamp } from '../../lib/format';
import { useRouting } from '../../state/routing';
import { Badge } from '../shared/Badge';
import type { BadgeTone } from '../shared/Badge';
import { Button } from '../shared/Button';
import { EmptyState } from '../shared/EmptyState';
import {
  MISSING,
  SettingsGroup,
  SettingsNotice,
  SettingsSectionShell,
} from './settings-ui';

export interface CadSectionProps {
  cadProviders: readonly CadProviderRecord[];
  cadLoading: boolean;
  cadError: string | null;
  onReprobeCad(): void;
  integrations: readonly IntegrationRecord[];
  /** Optional: the session's current CAD target, shared with the composer. */
  cadProviderId?: string | null | undefined;
  onCadProviderChange?: ((providerId: string | null) => void) | undefined;
  /** Optional: ISO time the app shell recorded for the last successful probe. */
  cadProbedAt?: string | null | undefined;
}

function integrationTone(status: string): BadgeTone {
  if (status === 'available_via_neutral_file') return 'success';
  if (status === 'native_api_unavailable') return 'warning';
  return 'neutral';
}

function integrationLabel(status: string): string {
  if (status === 'available_via_neutral_file') return 'Neutral file';
  if (status === 'native_api_unavailable') return 'No native API';
  if (status === 'not_configured') return 'Not configured';
  return status;
}

export function CadSection({
  cadProviders,
  cadLoading,
  cadError,
  onReprobeCad,
  integrations,
  cadProviderId,
  onCadProviderChange,
  cadProbedAt,
}: CadSectionProps) {
  const [probedAt, setProbedAt] = useState<string | null>(null);
  const [localCadId, setLocalCadId] = useState<string | null>(null);
  const previousLoading = useRef(cadLoading);
  const targetRefs = useRef(new Map<string, HTMLButtonElement>());
  const routingCadProviderId = useRouting((state) => state.cadProviderId);
  const setRoutingCadProvider = useRouting((state) => state.setCadProvider);

  useEffect(() => {
    if (previousLoading.current && !cadLoading) {
      setProbedAt(new Date().toISOString());
    }
    previousLoading.current = cadLoading;
  }, [cadLoading]);

  const currentCadId =
    cadProviderId !== undefined
      ? cadProviderId
      : onCadProviderChange !== undefined
        ? localCadId
        : routingCadProviderId;
  const changeCad = (providerId: string | null): void => {
    if (cadProviderId === undefined && onCadProviderChange !== undefined) {
      setLocalCadId(providerId);
    }
    (onCadProviderChange ?? setRoutingCadProvider)(providerId);
  };
  const targets = [
    { id: '', name: 'No CAD tool (chat only)', available: true, provider: null },
    ...cadProviders.map((provider) => ({
      id: provider.id,
      name: provider.name,
      available: provider.available,
      provider,
    })),
  ];
  const enabledTargets = targets.filter((target) => target.available);
  const currentTarget = targets.find((target) => target.id === (currentCadId ?? ''));
  const checkedId = currentTarget?.available
    ? currentTarget.id
    : (enabledTargets[0]?.id ?? '');

  const choose = (id: string): void => {
    changeCad(id.length === 0 ? null : id);
  };

  const onTargetKeyDown = (
    event: ReactKeyboardEvent<HTMLButtonElement>,
    id: string,
  ): void => {
    if (enabledTargets.length === 0) return;
    const index = enabledTargets.findIndex((target) => target.id === id);
    let nextIndex: number | null = null;
    if (event.key === 'ArrowDown' || event.key === 'ArrowRight') {
      nextIndex = (index + 1) % enabledTargets.length;
    } else if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') {
      nextIndex = (index - 1 + enabledTargets.length) % enabledTargets.length;
    } else if (event.key === 'Home') {
      nextIndex = 0;
    } else if (event.key === 'End') {
      nextIndex = enabledTargets.length - 1;
    }
    if (nextIndex === null) return;
    event.preventDefault();
    const next = enabledTargets[nextIndex];
    if (!next) return;
    choose(next.id);
    targetRefs.current.get(next.id)?.focus();
  };

  const probeTime = cadProbedAt ?? probedAt;

  return (
    <SettingsSectionShell
      title="CAD tools"
      description="Build targets come from the live backend probe. Integrations receive neutral files; neither is a claim that a CAD application is connected."
    >
      <SettingsGroup
        title="Build targets"
        description="The live probe is the authority. No target is selected by default."
        actions={
          <div className="settings-probe">
            <Button
              size="sm"
              leadingIcon={<RefreshCw size={14} strokeWidth={1.5} />}
              loading={cadLoading}
              onClick={onReprobeCad}
            >
              Re-probe
            </Button>
            <span className="settings-probe__time">
              {probeTime ? `Probed ${formatTimestamp(probeTime)}` : 'Probe time not reported'}
            </span>
          </div>
        }
      >
        {cadError ? (
          <SettingsNotice tone={cadProviders.length > 0 ? 'warning' : 'error'} role="alert">
            <div className="settings-inline-error">
              <span>{cadError}</span>
              {cadProviders.length > 0 ? <Badge tone="warning">Stale</Badge> : null}
            </div>
          </SettingsNotice>
        ) : null}

        {cadLoading && cadProviders.length === 0 ? (
          <p className="settings-section__hint" role="status">
            Probing CAD providers…
          </p>
        ) : null}

        {!cadLoading && cadProviders.length === 0 && !cadError ? (
          <EmptyState
            title="No CAD provider answered"
            description="The live probe is the authority. Chat still works; builds do not."
          />
        ) : null}

        <div
          className="settings-cad-targets"
          role="radiogroup"
          aria-label="CAD build target"
        >
            {targets.map((target) => {
              const provider = target.provider;
              const checked = (currentCadId ?? '') === target.id;
              const disabled = !target.available;
              return (
                <button
                  key={target.id || 'none'}
                  ref={(node) => {
                    if (node) targetRefs.current.set(target.id, node);
                    else targetRefs.current.delete(target.id);
                  }}
                  type="button"
                  role="radio"
                  aria-checked={checked}
                  className="settings-cad-target"
                  data-checked={checked ? 'true' : 'false'}
                  disabled={disabled}
                  tabIndex={checkedId === target.id ? 0 : -1}
                  onClick={() => choose(target.id)}
                  onKeyDown={(event) => onTargetKeyDown(event, target.id)}
                >
                  <span className="settings-cad-target__mark" aria-hidden="true">
                    {checked ? '●' : '○'}
                  </span>
                  <span className="settings-cad-target__body">
                    <span className="settings-cad-target__title">
                      <span>{target.name}</span>
                      {provider ? (
                        <Badge tone={provider.available ? 'success' : 'warning'}>
                          {provider.available ? 'Available' : 'Unavailable'}
                        </Badge>
                      ) : null}
                    </span>
                    {provider ? (
                      <span className="settings-cad-target__meta">
                        {provider.id} · mode {provider.mode} · version{' '}
                        {provider.version ?? MISSING} · measured by {provider.measured_by}
                      </span>
                    ) : (
                      <span className="settings-cad-target__meta">
                        Clears the target for the next turn; it does not rebuild existing designs.
                      </span>
                    )}
                    {provider?.reason ? (
                      <span className="settings-cad-target__reason">{provider.reason}</span>
                    ) : null}
                  </span>
                </button>
              );
            })}
        </div>

      </SettingsGroup>

      <SettingsGroup
        title="Integrations"
        description="Neutral-file destinations. A hand-off writes a file and records the integration; it never launches the tool."
      >
        {integrations.length === 0 ? (
          <p className="settings-section__hint">The backend reported no integrations.</p>
        ) : (
          <div className="settings-table-scroll">
            <table className="data-table settings-integrations" aria-label="Integrations">
              <colgroup>
                <col className="settings-integrations__col-name" />
                <col className="settings-integrations__col-category" />
                <col className="settings-integrations__col-status" />
                <col className="settings-integrations__col-notes" />
              </colgroup>
              <thead>
                <tr>
                  <th scope="col">Name</th>
                  <th scope="col">Category / platforms</th>
                  <th scope="col">Status / capabilities</th>
                  <th scope="col">Notes</th>
                </tr>
              </thead>
              <tbody>
                {integrations.map((integration) => (
                  <tr key={integration.id}>
                    <td>
                      <div className="settings-integration__name">{integration.name}</div>
                      <div className="settings-integration__id">{integration.id}</div>
                    </td>
                    <td>
                      <div>{integration.category}</div>
                      <div className="settings-integration__meta">
                        {integration.platforms.join(', ') || MISSING}
                      </div>
                    </td>
                    <td>
                      <Badge tone={integrationTone(integration.status)}>
                        {integrationLabel(integration.status)}
                      </Badge>
                      <div
                        className="settings-integration__meta"
                        title={integration.status}
                      >
                        {integration.status.replaceAll('_', ' ')}
                      </div>
                      <div className="settings-integration__meta">
                        {integration.capabilities.join(', ') || MISSING}
                      </div>
                    </td>
                    <td className="settings-integration__notes">{integration.notes || MISSING}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="settings-section__hint">
          CAD targets build; integrations receive neutral files. A hand-off never launches the tool.
        </p>
      </SettingsGroup>
    </SettingsSectionShell>
  );
}
