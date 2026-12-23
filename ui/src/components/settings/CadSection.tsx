import { RefreshCw } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';

import type { AnalysisSolverRecord } from '../../api/analysis';
import type { CadProviderRecord, IntegrationRecord } from '../../api/types';
import { formatTimestamp } from '../../lib/format';
import { usePreferences } from '../../state/preferences';
import type { FreecadAfterBuild } from '../../state/preferences';
import { Select } from '../shared/Select';
import { Toggle } from '../shared/Toggle';
import { useRouting } from '../../state/routing';
import { Badge } from '../shared/Badge';
import { Button } from '../shared/Button';
import {
  ChoiceGroup,
  MISSING,
  SettingsGroup,
  SettingsNotice,
  SettingsSectionShell,
} from './settings-ui';

const ANALYSIS_MATERIAL_OPTIONS = [
  { value: '6061-T6', label: '6061-T6 Aluminium' },
  { value: '7075-T6', label: '7075-T6 Aluminium' },
  { value: '4140', label: '4140 Alloy Steel' },
  { value: '1018', label: '1018 Mild Steel' },
  { value: '304', label: '304 Stainless Steel' },
  { value: '316L', label: '316L Stainless Steel' },
  { value: 'Ti-6Al-4V', label: 'Ti-6Al-4V Titanium' },
  { value: 'PLA', label: 'PLA (3D Print)' },
  { value: 'PETG', label: 'PETG (3D Print)' },
  { value: 'PA12', label: 'PA12 Nylon (SLS)' },
  { value: 'POM', label: 'POM / Delrin' },
];

const SAFETY_FACTOR_OPTIONS = [
  { value: '1.5', label: '1.5×' },
  { value: '2.0', label: '2.0×' },
  { value: '2.5', label: '2.5×' },
  { value: '3.0', label: '3.0×' },
] as const;

function formatSolverVersion(version: string): string {
  return version.replace(/\bThis is Version\s+/gi, 'v').trim();
}

function formatCapabilityLabel(capability: string): string {
  return capability.replace(/_/g, ' ');
}

function integrationCategoryLabel(category: string): string {
  return category === 'analysis' ? 'CAE / FEA' : 'CAD';
}

export interface CadSectionProps {
  cadProviders: readonly CadProviderRecord[];
  cadLoading: boolean;
  cadError: string | null;
  onReprobeCad(): void;
  analysisSolvers?: readonly AnalysisSolverRecord[] | undefined;
  analysisLoading?: boolean | undefined;
  analysisError?: string | null | undefined;
  onReprobeAnalysis?: (() => void) | undefined;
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
  analysisSolvers = [],
  analysisLoading = false,
  analysisError = null,
  onReprobeAnalysis,
  integrations,
  cadProviderId,
  onCadProviderChange,
  cadProbedAt,
}: CadSectionProps) {
  const afterBuild = usePreferences((state) => state.freecadAfterBuild);
  const setAfterBuild = usePreferences((state) => state.setFreecadAfterBuild);
  const defaultMaterial = usePreferences((state) => state.defaultAnalysisMaterial);
  const setDefaultMaterial = usePreferences((state) => state.setDefaultAnalysisMaterial);
  const defaultSafetyFactor = usePreferences((state) => state.defaultSafetyFactor);
  const setDefaultSafetyFactor = usePreferences((state) => state.setDefaultSafetyFactor);
  const analysisAutoFeedback = usePreferences((state) => state.analysisAutoFeedback);
  const setAnalysisAutoFeedback = usePreferences((state) => state.setAnalysisAutoFeedback);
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
      title="CAD & Analysis"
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

      <SettingsGroup
        title="Analysis & closed-loop FEA"
        description="Local structural solvers and defaults for design-analysis iterations."
        actions={
          onReprobeAnalysis ? (
            <Button
              size="sm"
              variant="secondary"
              leadingIcon={<RefreshCw size={14} strokeWidth={1.5} />}
              loading={analysisLoading}
              onClick={onReprobeAnalysis}
            >
              Check solvers
            </Button>
          ) : undefined
        }
      >
        {analysisError ? (
          <SettingsNotice tone="warning" role="alert">
            <span>{analysisError}</span>
          </SettingsNotice>
        ) : null}

        {analysisSolvers.length > 0 ? (
          <div className="settings-solvers" aria-label="Local FEA solvers">
            {analysisSolvers.map((solver) => (
              <div
                key={solver.id}
                className="settings-solver-row"
                data-available={solver.available ? 'true' : 'false'}
              >
                <div className="settings-solver-row__main">
                  <div className="settings-solver-row__head">
                    <span className="settings-solver-row__name">{solver.name}</span>
                    {solver.version ? (
                      <span className="settings-solver-row__version mono-small">
                        {formatSolverVersion(solver.version)}
                      </span>
                    ) : null}
                  </div>
                  <div className="settings-solver-row__meta">
                    {solver.available
                      ? solver.capabilities.length > 0
                        ? solver.capabilities.map(formatCapabilityLabel).join(' · ')
                        : 'Ready for local structural solves'
                      : (solver.reason ?? 'Install CalculiX (ccx) and Gmsh to enable local FEA.')}
                  </div>
                </div>
                <Badge tone={solver.available ? 'success' : 'neutral'}>
                  {solver.available ? 'Ready' : 'Unavailable'}
                </Badge>
              </div>
            ))}
          </div>
        ) : analysisLoading ? (
          <p className="settings-section__hint" role="status">
            Probing local FEA solvers…
          </p>
        ) : null}

        <Select
          label="Default FEA material"
          ariaLabel="Default FEA material"
          value={defaultMaterial}
          onValueChange={setDefaultMaterial}
          placeholder="6061-T6 Aluminium"
          options={ANALYSIS_MATERIAL_OPTIONS}
        />

        <ChoiceGroup
          label="Target safety factor"
          value={
            SAFETY_FACTOR_OPTIONS.some((opt) => Number(opt.value) === defaultSafetyFactor)
              ? defaultSafetyFactor.toFixed(1)
              : '2.0'
          }
          onChange={(value) => setDefaultSafetyFactor(Number(value))}
          options={[...SAFETY_FACTOR_OPTIONS]}
        />

        <Toggle
          label="Closed-loop chat feedback"
          description="Attach completed FEA stress, displacement, and safety factor results to chat revisions."
          checked={analysisAutoFeedback}
          onCheckedChange={setAnalysisAutoFeedback}
        />
      </SettingsGroup>

      {integrations.length > 0 ? (
        <SettingsGroup
          title="Export destinations"
          description="CAD and CAE software connectors supported for STEP and STL hand-off."
        >
          <div className="settings-table-scroll">
            <table
              className="data-table settings-destinations"
              aria-label="Export destinations"
            >
              <thead>
                <tr>
                  <th scope="col">Destination</th>
                  <th scope="col">Type</th>
                  <th scope="col">Formats</th>
                </tr>
              </thead>
              <tbody>
                {integrations.map((integration) => (
                  <tr key={integration.id}>
                    <td title={integration.notes}>{integration.name}</td>
                    <td>
                      <Badge tone={integration.category === 'analysis' ? 'info' : 'neutral'}>
                        {integrationCategoryLabel(integration.category)}
                      </Badge>
                    </td>
                    <td className="mono-small">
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
        </SettingsGroup>
      ) : null}
    </SettingsSectionShell>
  );
}
