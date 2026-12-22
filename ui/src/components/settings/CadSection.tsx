import { RefreshCw } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';

import type { CadProviderRecord, IntegrationRecord } from '../../api/types';
import { formatTimestamp } from '../../lib/format';
import { usePreferences } from '../../state/preferences';
import type { FreecadAfterBuild } from '../../state/preferences';
import { Select } from '../shared/Select';
import { useRouting } from '../../state/routing';
import { Badge } from '../shared/Badge';
import { Button } from '../shared/Button';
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

/** One short line under a build target: its version, or what it is for. */
function cadTargetMeta(provider: CadProviderRecord | null | undefined): string {
  if (!provider) return 'Chat without generating geometry.';
  if (provider.version) return `Version ${provider.version}`;
  return provider.available ? 'Ready to build designs' : 'Not available on this device';
}

/** Keep the backend's reason, but replace internal ADR jargon with plain wording. */
function cadReasonText(reason: string): string {
  if (/ADR-0008/i.test(reason)) {
    if (/this host is linux/i.test(reason)) return 'Requires Windows.';
    return reason.replace(/\s*;?\s*\bADR-0008\b[^.;]*/gi, '').trim() || 'Not available on this device.';
  }
  return reason;
}

const PROVIDER_ORDER = ['opencascade', 'freecad'] as const;

function providerRank(id: string): number {
  const index = PROVIDER_ORDER.indexOf(id as (typeof PROVIDER_ORDER)[number]);
  return index === -1 ? PROVIDER_ORDER.length : index;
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
  const afterBuild = usePreferences((state) => state.freecadAfterBuild);
  const setAfterBuild = usePreferences((state) => state.setFreecadAfterBuild);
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
  const orderedProviders = [...cadProviders].sort(
    (left, right) => providerRank(left.id) - providerRank(right.id),
  );
  const targets = [
    ...orderedProviders.map((provider) => ({
      id: provider.id,
      name: provider.name,
      available: provider.available,
      provider,
    })),
    { id: '', name: 'No CAD tool (chat only)', available: true, provider: null },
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
      description="Choose the tool that builds and measures your parts."
    >
      <SettingsGroup
        title="Build engine"
        description="Applies to your next design request."
        actions={
          <div className="settings-probe">
            <Button
              size="sm"
              variant="secondary"
              leadingIcon={<RefreshCw size={14} strokeWidth={1.5} />}
              loading={cadLoading}
              onClick={onReprobeCad}
            >
              Refresh
            </Button>
            {probeTime ? (
              <span className="settings-probe__time">
                Updated {formatTimestamp(probeTime)}
              </span>
            ) : null}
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
          <p className="settings-section__hint" role="status">
            No CAD provider answered. Chat still works; builds do not.
          </p>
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
                  </span>
                  <span className="settings-cad-target__meta">
                    {cadTargetMeta(provider)}
                  </span>
                  {provider && !provider.available && provider.reason ? (
                    <span className="settings-cad-target__reason">
                      {cadReasonText(provider.reason)}
                    </span>
                  ) : null}
                </span>
              </button>
            );
          })}
        </div>
      </SettingsGroup>

      <SettingsGroup title="FreeCAD">
        <Select
          label="After a FreeCAD build"
          ariaLabel="After a FreeCAD build"
          value={afterBuild}
          onValueChange={(value) => setAfterBuild(value as FreecadAfterBuild)}
          placeholder="Files only"
          options={[
            { value: 'files', label: 'Files only' },
            { value: 'open', label: 'Open in FreeCAD' },
            { value: 'live', label: 'Build live in FreeCAD' },
          ]}
        />
      </SettingsGroup>

      {integrations.length > 0 ? (
        <details className="settings-disclosure">
          <summary>Export destinations</summary>
          <div className="settings-table-scroll">
            <table
              className="data-table settings-destinations"
              aria-label="Export destinations"
            >
              <thead>
                <tr>
                  <th scope="col">Destination</th>
                  <th scope="col">Formats</th>
                </tr>
              </thead>
              <tbody>
                {integrations.map((integration) => (
                  <tr key={integration.id}>
                    <td>{integration.name}</td>
                    <td>
                      {integration.capabilities.length > 0
                        ? integration.capabilities
                            .map((capability) => capability.toUpperCase())
                            .join(' · ')
                        : MISSING}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      ) : null}
    </SettingsSectionShell>
  );
}
