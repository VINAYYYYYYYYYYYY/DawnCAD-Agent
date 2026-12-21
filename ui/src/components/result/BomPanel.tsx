import { Lock, Trash2, Unlock } from 'lucide-react';
import type { FormEvent } from 'react';
import { useEffect, useMemo, useState } from 'react';

import type {
  BomPart,
  MateKind,
  PartStatus,
  WorkspaceSnapshot,
} from '../../api/workspace';
import {
  addWorkspaceMate,
  freezeWorkspacePart,
  removeWorkspaceMate,
  setWorkspacePartMaterial,
  unfreezeWorkspacePart,
} from '../../api/workspace';
import type { MateInput } from '../../api/workspace';
import { EM_DASH } from '../../lib/format';
import { useSelection } from '../../state/selection';
import { useWorkspaces } from '../../state/workspaces';
import { Button } from '../shared/Button';

const MATERIALS: readonly string[] = [
  '6061-T6',
  '7075-T6',
  '4140',
  '1018',
  '304',
  '316L',
  'C93200',
  'Ti-6Al-4V',
  'PLA',
  'PETG',
  'ABS',
  'PA12',
  'POM',
];

const MATE_KINDS: readonly { value: MateKind; label: string }[] = [
  { value: 'coaxial', label: 'Coaxial' },
  { value: 'coincident', label: 'Coincident' },
  { value: 'bolt_align', label: 'Bolt align' },
  { value: 'clearance', label: 'Clearance' },
];

const STATUS_LABELS: Record<PartStatus, string> = {
  planned: 'Planned',
  drafting: 'Drafting',
  review: 'Review',
  frozen: 'Frozen',
  stale: 'Stale',
};

export interface BomPanelProps {
  snapshot?: WorkspaceSnapshot | null | undefined;
  /** Subscribe to this workspace in the store when no snapshot is supplied. */
  workspaceId?: string | null | undefined;
  designId?: string | undefined;
  /** Component names in script order; maps a BOM part to its tree component. */
  components?: readonly string[] | undefined;
  onRevisePart?: ((part: string) => void) | undefined;
}

interface DatumOption {
  id: string;
  label: string;
}

function datumOptions(part: BomPart | undefined): DatumOption[] {
  const interfaces = part?.interfaces ?? [];
  if (interfaces.length === 0) return [{ id: 'center_axis', label: 'center_axis' }];
  return interfaces.map((datum) => ({
    id: datum.id,
    label: datum.name || datum.id,
  }));
}

function defaultDatum(part: BomPart | undefined, kind: MateKind, role: 'a' | 'b'): string {
  const interfaces = part?.interfaces ?? [];
  if (interfaces.length === 0) return 'center_axis';
  if (kind === 'coaxial') {
    return (
      interfaces.find((datum) => datum.id === 'center_axis')?.id ??
      interfaces.find((datum) => datum.kind === 'axis')?.id ??
      interfaces.find((datum) => /axis/i.test(datum.name))?.id ??
      'center_axis'
    );
  }
  if (kind === 'bolt_align') {
    return (
      interfaces.find((datum) => datum.kind === 'bolt_pattern')?.id ??
      interfaces.find((datum) => /bolt/i.test(datum.name))?.id ??
      'center_axis'
    );
  }
  const preferredId = role === 'a' ? 'top_face' : 'bottom_face';
  return (
    interfaces.find((datum) => datum.id === preferredId)?.id ??
    interfaces.find((datum) => datum.kind === 'plane')?.id ??
    interfaces.find((datum) => /face|plane/i.test(datum.name))?.id ??
    'center_axis'
  );
}

function totalMassLabel(parts: readonly BomPart[]): string {
  if (parts.length === 0 || !parts.every((part) => typeof part.mass_g === 'number' && Number.isFinite(part.mass_g))) {
    return EM_DASH;
  }
  const grams = parts.reduce((sum, part) => sum + (part.mass_g ?? 0), 0);
  return `${grams.toFixed(1)} g`;
}

/**
 * Live BOM, material and semantic mate controls for the Model inspector.
 * Every mutation goes through the workspace BOM actions and updates the
 * shared workspace snapshot store so the rest of the studio stays in sync.
 */
export function BomPanel({
  snapshot,
  workspaceId = null,
  designId,
  components,
  onRevisePart,
}: BomPanelProps) {
  const stored = useWorkspaces((state) =>
    workspaceId ? state.byId[workspaceId] : snapshot?.id ? state.byId[snapshot.id] : undefined,
  );
  const [latest, setLatest] = useState<WorkspaceSnapshot | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [addingMate, setAddingMate] = useState(false);
  const [mateKind, setMateKind] = useState<MateKind>('coaxial');
  const [matePartA, setMatePartA] = useState('');
  const [matePartB, setMatePartB] = useState('');
  const [mateDatumA, setMateDatumA] = useState('');
  const [mateDatumB, setMateDatumB] = useState('');
  const [mateOffset, setMateOffset] = useState('0');

  const workspaceKey = snapshot?.id ?? workspaceId ?? null;
  const base = snapshot !== undefined ? snapshot : stored;
  const active =
    base !== null && base !== undefined
      ? latest && latest.id === base.id && latest.revision > base.revision
        ? latest
        : base
      : workspaceKey !== null && latest && latest.id === workspaceKey
        ? latest
        : null;

  const selection = useSelection((state) => state.selection);
  const select = useSelection((state) => state.select);
  const bom = active?.bom ?? null;
  const parts = bom?.parts ?? [];
  const mates = bom?.mates ?? [];

  const resolvedDesignId = designId ?? active?.model.design_id ?? parts.find((part) => part.design_id)?.design_id ?? '';
  const partNames = useMemo(() => {
    if (components && components.length > 0) return components.slice();
    return parts.map((part) => part.name);
  }, [components, parts]);

  const selectedPartName = useMemo(() => {
    if (!selection || selection.kind !== 'component') return null;
    if (resolvedDesignId && selection.designId !== resolvedDesignId) return null;
    const match = /^component-(\d+)/.exec(selection.id);
    if (!match) return null;
    const index = Number(match[1]);
    const name = partNames[index] ?? parts[index]?.name;
    return name && parts.some((part) => part.name === name) ? name : null;
  }, [selection, resolvedDesignId, partNames, parts]);

  const effectivePartA =
    (matePartA && parts.some((part) => part.name === matePartA) ? matePartA : '') ||
    parts[0]?.name ||
    '';
  const effectivePartB =
    (matePartB && parts.some((part) => part.name === matePartB) ? matePartB : '') ||
    parts.find((part) => part.name !== effectivePartA)?.name ||
    parts[0]?.name ||
    '';
  const partA = parts.find((part) => part.name === effectivePartA);
  const partB = parts.find((part) => part.name === effectivePartB);
  const datumOptionsA = datumOptions(partA);
  const datumOptionsB = datumOptions(partB);
  const defaultDatumA = defaultDatum(partA, mateKind, 'a');
  const defaultDatumB = defaultDatum(partB, mateKind, 'b');
  const effectiveDatumA = datumOptionsA.some((option) => option.id === mateDatumA)
    ? mateDatumA
    : defaultDatumA;
  const effectiveDatumB = datumOptionsB.some((option) => option.id === mateDatumB)
    ? mateDatumB
    : defaultDatumB;

  const activeWorkspaceId = active?.id ?? null;
  useEffect(() => {
    setMatePartA('');
    setMatePartB('');
    setMateDatumA('');
    setMateDatumB('');
    setAddingMate(false);
    setError(null);
  }, [activeWorkspaceId]);

  const interfacesKeyA = (partA?.interfaces ?? [])
    .map((datum) => `${datum.id}:${datum.kind}:${datum.name}`)
    .join('|');
  const interfacesKeyB = (partB?.interfaces ?? [])
    .map((datum) => `${datum.id}:${datum.kind}:${datum.name}`)
    .join('|');
  useEffect(() => {
    if (parts.length < 2) return;
    setMateDatumA(defaultDatum(partA, mateKind, 'a'));
    setMateDatumB(defaultDatum(partB, mateKind, 'b'));
  }, [mateKind, effectivePartA, effectivePartB, interfacesKeyA, interfacesKeyB]);

  if (!bom || parts.length === 0) return null;

  const frozenCount = parts.filter((part) => part.status === 'frozen').length;
  const massLabel = totalMassLabel(parts);

  function componentIndex(name: string): number {
    if (components && components.length > 0) {
      const index = components.indexOf(name);
      if (index >= 0) return index;
    }
    return parts.findIndex((part) => part.name === name);
  }

  function selectPart(name: string): void {
    const index = componentIndex(name);
    if (index < 0) return;
    select({ designId: resolvedDesignId, id: `component-${index}`, kind: 'component' });
  }

  async function commit(request: (current: WorkspaceSnapshot) => Promise<WorkspaceSnapshot>): Promise<boolean> {
    if (!active || busy) return false;
    setBusy(true);
    setError(null);
    try {
      const next = await request(active);
      setLatest(next);
      useWorkspaces.getState().put(next);
      return true;
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'The workspace update could not be saved.');
      return false;
    } finally {
      setBusy(false);
    }
  }

  function changeMaterial(part: BomPart, value: string): void {
    void commit((current) => setWorkspacePartMaterial(current, part.name, value === '' ? null : value));
  }

  function toggleFreeze(part: BomPart): void {
    void commit((current) =>
      part.status === 'frozen'
        ? unfreezeWorkspacePart(current, part.name)
        : freezeWorkspacePart(current, part.name),
    );
  }

  function removeMate(mateId: string): void {
    void commit((current) => removeWorkspaceMate(current, mateId));
  }

  async function submitMate(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (!active) return;
    if (!effectivePartA || !effectivePartB) {
      setError('Choose two parts for the mate.');
      return;
    }
    const offset = Number(mateOffset);
    if (!Number.isFinite(offset)) {
      setError('Enter a finite mate offset in millimetres.');
      return;
    }
    const mate: MateInput = {
      kind: mateKind,
      part_a: effectivePartA,
      datum_a: effectiveDatumA,
      part_b: effectivePartB,
      datum_b: effectiveDatumB,
      offset_mm: offset,
    };
    const saved = await commit((current) => addWorkspaceMate(current, mate));
    if (saved) {
      setAddingMate(false);
      setMateOffset('0');
      setMateDatumA('');
      setMateDatumB('');
    }
  }

  function isolatePart(): void {
    const target =
      selectedPartName ??
      (bom?.active_part && parts.some((part) => part.name === bom.active_part) ? bom.active_part : parts[0]?.name);
    if (target) selectPart(target);
  }

  return (
    <section className="bom-panel" aria-label="Bill of Materials">
      <header className="bom-panel__header">
        <div className="bom-panel__heading">
          <h3 className="bom-panel__title">Bill of Materials</h3>
          <span className="bom-panel__count" title={`${frozenCount} of ${parts.length} parts frozen`}>
            {frozenCount} / {parts.length} frozen
          </span>
        </div>
        <div className="bom-panel__summary">
          <span className="bom-panel__mass" title="Total mass from reported part masses">
            {massLabel}
          </span>
          <div className="bom-panel__modes" role="radiogroup" aria-label="Highlight mode">
            <button
              type="button"
              role="radio"
              aria-checked={selectedPartName === null}
              className="bom-panel__mode"
              data-active={selectedPartName === null ? 'true' : 'false'}
              onClick={() => select(null)}
            >
              Assembly
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={selectedPartName !== null}
              className="bom-panel__mode"
              data-active={selectedPartName !== null ? 'true' : 'false'}
              onClick={isolatePart}
            >
              Isolate Part
            </button>
          </div>
        </div>
      </header>

      <ul className="bom-panel__parts" aria-label="BOM parts">
        {parts.map((part) => {
          const frozen = part.status === 'frozen';
          const materialOptions = part.material && !MATERIALS.includes(part.material)
            ? [part.material, ...MATERIALS]
            : MATERIALS;
          const selected = selectedPartName === part.name;
          return (
            <li
              key={part.name}
              className="bom-part"
              data-status={part.status}
              data-selected={selected ? 'true' : 'false'}
            >
              <div className="bom-part__head">
                <button
                  type="button"
                  className="bom-part__name"
                  onClick={() => selectPart(part.name)}
                  title={`Select ${part.name} in the 3D view`}
                >
                  {part.name}
                </button>
                <span className={`bom-part__status bom-part__status--${part.status}`}>
                  {STATUS_LABELS[part.status]}
                </span>
              </div>
              {part.spec_summary ? <p className="bom-part__summary">{part.spec_summary}</p> : null}
              {part.status === 'stale' && part.stale_reason ? (
                <p className="bom-part__stale" role="note">
                  {part.stale_reason}
                </p>
              ) : null}
              <div className="bom-part__controls">
                <label className="bom-panel__field">
                  <span className="bom-panel__field-label">Material</span>
                  <select
                    className="bom-part__material"
                    aria-label={`Material for ${part.name}`}
                    value={part.material ?? ''}
                    disabled={busy}
                    onChange={(event) => changeMaterial(part, event.target.value)}
                  >
                    <option value="">{EM_DASH}</option>
                    {materialOptions.map((material) => (
                      <option key={material} value={material}>
                        {material}
                      </option>
                    ))}
                  </select>
                </label>
                <Button
                  size="sm"
                  variant="ghost"
                  className="bom-panel__action"
                  disabled={busy}
                  leadingIcon={
                    frozen ? (
                      <Unlock size={12} strokeWidth={1.5} aria-hidden="true" />
                    ) : (
                      <Lock size={12} strokeWidth={1.5} aria-hidden="true" />
                    )
                  }
                  onClick={() => toggleFreeze(part)}
                >
                  {frozen ? 'Unfreeze' : 'Freeze'}
                </Button>
                {onRevisePart ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="bom-panel__action"
                    disabled={busy}
                    onClick={() => onRevisePart(part.name)}
                  >
                    Revise
                  </Button>
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>

      <section className="bom-mates" aria-label="Semantic mates">
        <div className="bom-mates__head">
          <h4 className="bom-mates__title">Mates</h4>
          <span className="bom-mates__count">{mates.length}</span>
        </div>
        {mates.length === 0 ? (
          <p className="bom-mates__empty">No semantic mates yet.</p>
        ) : (
          <ul className="bom-mates__list" aria-label="Mate constraints">
            {mates.map((mate) => (
              <li key={mate.id} className="bom-mate" data-status={mate.status}>
                <span className="bom-mate__pair">
                  {mate.part_a}.{mate.datum_a} ⇄ {mate.part_b}.{mate.datum_b}
                </span>
                <span className="bom-mate__kind">{mate.kind}</span>
                <span className="bom-mate__offset">{mate.offset_mm} mm</span>
                <span className={`bom-mate__status bom-mate__status--${mate.status}`}>{mate.status}</span>
                {mate.detail ? <span className="bom-mate__detail">{mate.detail}</span> : null}
                <button
                  type="button"
                  className="bom-mate__remove"
                  aria-label={`Remove mate ${mate.id}`}
                  title="Remove mate"
                  disabled={busy}
                  onClick={() => removeMate(mate.id)}
                >
                  <Trash2 size={13} strokeWidth={1.5} aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        )}

        {parts.length >= 2 ? (
          <div className="bom-mates__add">
            {!addingMate ? (
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => setAddingMate(true)}>
                + Add mate
              </Button>
            ) : (
              <form className="bom-mates__form" aria-label="Add mate" onSubmit={(event) => void submitMate(event)}>
                <label className="bom-mates__field">
                  <span>Kind</span>
                  <select
                    aria-label="Mate kind"
                    value={mateKind}
                    disabled={busy}
                    onChange={(event) => setMateKind(event.target.value as MateKind)}
                  >
                    {MATE_KINDS.map((kind) => (
                      <option key={kind.value} value={kind.value}>
                        {kind.label}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="bom-mates__field">
                  <span>Part A</span>
                  <select
                    aria-label="Part A"
                    value={effectivePartA}
                    disabled={busy}
                    onChange={(event) => setMatePartA(event.target.value)}
                  >
                    {parts.map((part) => (
                      <option key={part.name} value={part.name}>
                        {part.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="bom-mates__field">
                  <span>Datum A</span>
                  <select
                    aria-label="Datum A"
                    value={effectiveDatumA}
                    disabled={busy}
                    onChange={(event) => setMateDatumA(event.target.value)}
                  >
                    {datumOptionsA.map((datum) => (
                      <option key={datum.id} value={datum.id}>
                        {datum.label}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="bom-mates__field">
                  <span>Part B</span>
                  <select
                    aria-label="Part B"
                    value={effectivePartB}
                    disabled={busy}
                    onChange={(event) => setMatePartB(event.target.value)}
                  >
                    {parts.map((part) => (
                      <option key={part.name} value={part.name}>
                        {part.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="bom-mates__field">
                  <span>Datum B</span>
                  <select
                    aria-label="Datum B"
                    value={effectiveDatumB}
                    disabled={busy}
                    onChange={(event) => setMateDatumB(event.target.value)}
                  >
                    {datumOptionsB.map((datum) => (
                      <option key={datum.id} value={datum.id}>
                        {datum.label}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="bom-mates__field">
                  <span>Offset (mm)</span>
                  <input
                    className="input bom-mates__offset"
                    type="number"
                    step="any"
                    aria-label="Offset (mm)"
                    value={mateOffset}
                    disabled={busy}
                    onChange={(event) => setMateOffset(event.target.value)}
                  />
                </label>
                <div className="bom-mates__actions">
                  <Button type="submit" size="sm" variant="primary" disabled={busy} loading={busy}>
                    Submit
                  </Button>
                  <Button size="sm" variant="ghost" disabled={busy} onClick={() => setAddingMate(false)}>
                    Cancel
                  </Button>
                </div>
              </form>
            )}
          </div>
        ) : null}
      </section>

      {error ? (
        <p className="bom-panel__error" role="alert">
          {error}
        </p>
      ) : null}
    </section>
  );
}
