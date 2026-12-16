import { ChevronDown, RefreshCw } from 'lucide-react';
import { useId } from 'react';

import type { CadProviderRecord } from '../../api/types';
import { usePreferences } from '../../state/preferences';
import { PickerPopover } from './PickerPopover';

const NO_CAD = '__none__';

export interface CadPickerProps {
  cadProviders: readonly CadProviderRecord[];
  cadProviderId: string | null;
  onCadProviderChange(cadProviderId: string | null): void;
  loading: boolean;
  error: string | null;
  onReprobe?: (() => void) | undefined;
  disabled?: boolean;
  openToken?: number | undefined;
}

function chipText(provider: CadProviderRecord | null, cadProviderId: string | null): string {
  if (provider) return `CAD: ${provider.name}${provider.version ? ` ${provider.version}` : ''}`;
  if (cadProviderId !== null) return `CAD: ${cadProviderId}`;
  return 'CAD: none';
}

/**
 * The CAD target starts unset in every session (SPEC §1 rule 7). This picker
 * never preselects an available tool and never invents a version.
 */
export function CadPicker({
  cadProviders,
  cadProviderId,
  onCadProviderChange,
  loading,
  error,
  onReprobe,
  disabled = false,
  openToken,
}: CadPickerProps) {
  const groupName = useId();
  const afterBuild = usePreferences((state) => state.freecadAfterBuild);
  const setAfterBuild = usePreferences((state) => state.setFreecadAfterBuild);
  const selected = cadProviders.find((provider) => provider.id === cadProviderId) ?? null;
  const label = chipText(selected, cadProviderId);
  const stale = error !== null && cadProviders.length > 0;

  return (
    <PickerPopover
      buttonLabel={`CAD tool: ${label.replace(/^CAD: /, '')}`}
      buttonClassName={
        cadProviderId === null
          ? 'chat-chip--attention'
          : 'chat-chip--cad-ready'
      }
      buttonContent={
        <>
          {cadProviderId === null ? (
            <span className="chat-cad-dot chat-cad-dot--none" aria-hidden="true">
              <span className="chat-cad-dot__halo" />
            </span>
          ) : (
            <span className="chat-cad-dot chat-cad-dot--ready" aria-hidden="true" />
          )}
          <span className="chat-chip__label">{label}</span>
          <ChevronDown size={12} strokeWidth={1.5} aria-hidden="true" />
        </>
      }
      panelLabel="CAD tool"
      align="start"
      disabled={disabled}
      openToken={openToken}
    >
      {(close) => (
        <div className="chat-cad-panel">
          <div className="chat-popover__heading">
            <span className="chat-popover__title">CAD tool</span>
            {onReprobe ? (
              <button
                type="button"
                className="chat-model__reload"
                aria-label="Re-probe CAD tools"
                disabled={disabled || loading}
                onClick={onReprobe}
              >
                <RefreshCw
                  size={14}
                  strokeWidth={1.5}
                  aria-hidden="true"
                  data-spinning={loading ? 'true' : 'false'}
                />
                Re-probe
              </button>
            ) : null}
          </div>
          {stale ? (
            <p className="chat-popover__note">
              Stale list · {error} The last successful probe stays visible.
            </p>
          ) : null}
          {error && cadProviders.length === 0 ? (
            <p className="chat-model__error" role="alert">
              {error}
            </p>
          ) : null}
          <div className="chat-option-list" role="radiogroup" aria-label="CAD tool">
            <label className="chat-option">
              <input
                className="visually-hidden"
                type="radio"
                name={groupName}
                value={NO_CAD}
                checked={cadProviderId === null}
                disabled={disabled}
                onChange={() => {
                  onCadProviderChange(null);
                  close();
                }}
              />
              <span className="chat-option__dot" data-status="none" aria-hidden="true" />
              <span className="chat-option__body">
                <span className="chat-option__name">No CAD tool (chat only)</span>
                <span className="chat-option__meta">Design requests will ask you to choose one.</span>
              </span>
            </label>
            {cadProviders.map((provider) => (
              <label
                key={provider.id}
                className="chat-option"
                data-unavailable={provider.available ? 'false' : 'true'}
                title={provider.id}
              >
                <input
                  className="visually-hidden"
                  type="radio"
                  name={groupName}
                  value={provider.id}
                  checked={cadProviderId === provider.id}
                  disabled={disabled || !provider.available}
                  onChange={() => {
                    onCadProviderChange(provider.id);
                    close();
                  }}
                />
                <span
                  className="chat-option__dot"
                  data-status={provider.available ? 'configured' : 'unavailable'}
                  aria-hidden="true"
                />
                <span className="chat-option__body">
                  <span className="chat-option__name">{provider.name}</span>
                  <span className="chat-option__meta">
                    <span className="chat-option__status">
                      {provider.available ? 'available' : 'unavailable'}
                    </span>
                    {provider.version ? ` · ${provider.version}` : ''}
                  </span>
                  {/* An unavailable tool says why, quietly: it is not an error. */}
                  {!provider.available && provider.reason ? (
                    <span className="chat-option__guidance" title={provider.reason}>
                      {provider.reason}
                    </span>
                  ) : null}
                </span>
              </label>
            ))}
          </div>
          {cadProviderId?.toLowerCase() === 'freecad' ? (
            <fieldset className="chat-cad-after-build"><legend>After a build</legend>
              {([['files', 'Files only'], ['open', 'Open in FreeCAD'], ['live', 'Build live in FreeCAD']] as const).map(([value, label]) => (
                <label key={value}><input type="radio" name={`${groupName}-after`} checked={afterBuild === value} onChange={() => setAfterBuild(value)} /> {label}</label>
              ))}
            </fieldset>
          ) : null}
          {loading ? <p className="chat-popover__note">Probing CAD tools…</p> : null}
          {!loading && cadProviders.length === 0 && !error ? (
            <p className="chat-popover__note">No CAD provider was reported by the backend.</p>
          ) : null}
        </div>
      )}
    </PickerPopover>
  );
}
