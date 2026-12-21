import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { AssemblyBom, WorkspaceSnapshot } from '../../api/workspace';
import { useSelection } from '../../state/selection';
import { useWorkspaces } from '../../state/workspaces';
import { BomPanel } from './BomPanel';

const api = vi.hoisted(() => ({
  addWorkspaceMate: vi.fn(),
  freezeWorkspacePart: vi.fn(),
  removeWorkspaceMate: vi.fn(),
  setWorkspacePartMaterial: vi.fn(),
  unfreezeWorkspacePart: vi.fn(),
}));

vi.mock('../../api/workspace', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/workspace')>();
  return { ...actual, ...api };
});

const DESIGN_ID = 'a'.repeat(64);

function baseBom(overrides: Partial<AssemblyBom> = {}): AssemblyBom {
  return {
    parts: [
      {
        name: 'base',
        material: '6061-T6',
        status: 'frozen',
        design_id: DESIGN_ID,
        volume_mm3: 37_000,
        mass_g: 100,
        interfaces: [
          { id: 'center_axis', name: 'Center axis', kind: 'axis', origin_mm: [0, 0, 0] },
          { id: 'top_face', name: 'Top face', kind: 'plane', origin_mm: [0, 0, 10] },
        ],
      },
      {
        name: 'shaft',
        material: '4140',
        status: 'review',
        design_id: DESIGN_ID,
        volume_mm3: 5_400,
        mass_g: 42.3,
        interfaces: [
          { id: 'center_axis', name: 'Center axis', kind: 'axis', origin_mm: [0, 0, 10] },
          { id: 'bottom_face', name: 'Bottom face', kind: 'plane', origin_mm: [0, 0, 10] },
        ],
      },
    ],
    mates: [
      {
        id: 'm1',
        kind: 'coaxial',
        part_a: 'base',
        datum_a: 'center_axis',
        part_b: 'shaft',
        datum_b: 'center_axis',
        offset_mm: 0,
        status: 'resolved',
        detail: 'Axes parallel and aligned.',
      },
    ],
    ...overrides,
  };
}

function makeSnapshot(overrides: Partial<WorkspaceSnapshot> = {}): WorkspaceSnapshot {
  return {
    id: 'ws1',
    revision: 1,
    units: 'mm',
    model: { design_id: DESIGN_ID, features: [] },
    proposal: null,
    can_undo: false,
    can_redo: false,
    bom: baseBom(),
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  for (const fn of Object.values(api)) fn.mockReset();
  useWorkspaces.setState({ byId: {} });
  useSelection.getState().select(null);
});

describe('BomPanel', () => {
  it('renders nothing without a snapshot, BOM or parts', () => {
    const { rerender, container } = render(<BomPanel />);
    expect(container).toBeEmptyDOMElement();
    rerender(<BomPanel snapshot={makeSnapshot({ bom: null })} />);
    expect(container).toBeEmptyDOMElement();
    rerender(<BomPanel snapshot={makeSnapshot({ bom: baseBom({ parts: [] }) })} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('renders parts, frozen count, honest total mass, stale warnings and selection', () => {
    const snapshot = makeSnapshot({
      bom: baseBom({
        parts: [
          ...baseBom().parts,
          {
            name: 'spacer',
            status: 'stale',
            stale_reason: "Mated part 'base' was unfrozen for revision",
            interfaces: [],
          },
        ],
      }),
    });
    render(
      <BomPanel snapshot={snapshot} designId={DESIGN_ID} components={['base', 'shaft', 'spacer']} />,
    );

    expect(screen.getByRole('heading', { name: 'Bill of Materials' })).toBeInTheDocument();
    expect(screen.getByText('1 / 3 frozen')).toBeInTheDocument();
    expect(document.querySelector('.bom-panel__mass')?.textContent).toBe('—');
    expect(screen.getByText('Frozen')).toBeInTheDocument();
    expect(screen.getByText('Review')).toBeInTheDocument();
    expect(screen.getByText('Stale')).toBeInTheDocument();
    expect(
      screen.getByText("Mated part 'base' was unfrozen for revision"),
    ).toBeInTheDocument();
    expect(screen.getByText('base.center_axis ⇄ shaft.center_axis')).toBeInTheDocument();
    expect(screen.getByText('resolved')).toBeInTheDocument();
    expect(screen.getByText('Axes parallel and aligned.')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'base' }));
    expect(useSelection.getState().selection).toEqual({
      designId: DESIGN_ID,
      id: 'component-0',
      kind: 'component',
    });
    fireEvent.click(screen.getByRole('radio', { name: 'Assembly' }));
    expect(useSelection.getState().selection).toBeNull();
    fireEvent.click(screen.getByRole('radio', { name: 'Isolate Part' }));
    expect(useSelection.getState().selection).toEqual({
      designId: DESIGN_ID,
      id: 'component-0',
      kind: 'component',
    });
  });

  it('reports total mass only when every part reports mass_g', () => {
    render(<BomPanel snapshot={makeSnapshot()} />);
    expect(document.querySelector('.bom-panel__mass')?.textContent).toBe('142.3 g');
    expect(screen.getByText('1 / 2 frozen')).toBeInTheDocument();
  });

  it('changes a part material through the workspace action and stores the next snapshot', async () => {
    const snapshot = makeSnapshot();
    const next = makeSnapshot({
      revision: 2,
      bom: baseBom({
        parts: baseBom().parts.map((part) =>
          part.name === 'base' ? { ...part, material: '7075-T6', mass_g: 120 } : part,
        ),
      }),
    });
    api.setWorkspacePartMaterial.mockResolvedValue(next);
    render(<BomPanel snapshot={snapshot} designId={DESIGN_ID} />);

    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Material for base' }), '7075-T6');
    await waitFor(() =>
      expect(api.setWorkspacePartMaterial).toHaveBeenCalledWith(snapshot, 'base', '7075-T6'),
    );
    await waitFor(() => expect(useWorkspaces.getState().byId.ws1).toEqual(next));
    expect(screen.getByRole('combobox', { name: 'Material for base' })).toHaveValue('7075-T6');
  });

  it('freezes and unfreezes parts and offers the revise shortcut', async () => {
    const snapshot = makeSnapshot();
    const frozen = makeSnapshot({
      revision: 2,
      bom: baseBom({
        parts: baseBom().parts.map((part) => ({ ...part, status: 'frozen' })),
      }),
    });
    const unfrozen = makeSnapshot({
      revision: 3,
      bom: baseBom({
        parts: baseBom().parts.map((part) =>
          part.name === 'base'
            ? { ...part, status: 'review' }
            : { ...part, status: 'stale', stale_reason: "Mated part 'base' was unfrozen for revision" },
        ),
      }),
    });
    api.freezeWorkspacePart.mockResolvedValue(frozen);
    api.unfreezeWorkspacePart.mockResolvedValue(unfrozen);
    const onRevisePart = vi.fn();
    render(<BomPanel snapshot={snapshot} designId={DESIGN_ID} onRevisePart={onRevisePart} />);

    const baseRow = () => screen.getByRole('button', { name: 'base' }).closest('li')!;
    fireEvent.click(within(baseRow()).getByRole('button', { name: 'Revise' }));
    expect(onRevisePart).toHaveBeenCalledWith('base');

    const initialSnapshot = snapshot;
    const shaftRow = screen.getByRole('button', { name: 'shaft' }).closest('li')!;
    fireEvent.click(within(shaftRow).getByRole('button', { name: 'Freeze' }));
    await waitFor(() =>
      expect(api.freezeWorkspacePart).toHaveBeenCalledWith(initialSnapshot, 'shaft'),
    );
    await waitFor(() => expect(useWorkspaces.getState().byId.ws1).toEqual(frozen));

    const frozenSnapshot = frozen;
    fireEvent.click(within(baseRow()).getByRole('button', { name: 'Unfreeze' }));
    await waitFor(() =>
      expect(api.unfreezeWorkspacePart).toHaveBeenCalledWith(frozenSnapshot, 'base'),
    );
    await waitFor(() => expect(useWorkspaces.getState().byId.ws1).toEqual(unfrozen));
    const shaftRowAfter = screen.getByRole('button', { name: 'shaft' }).closest('li')!;
    expect(
      within(shaftRowAfter).getByText("Mated part 'base' was unfrozen for revision"),
    ).toBeInTheDocument();
  });

  it('adds a semantic mate and removes it through the workspace actions', async () => {
    const snapshot = makeSnapshot({ bom: baseBom({ mates: [] }) });
    const mate = {
      id: 'm2',
      kind: 'coincident' as const,
      part_a: 'base',
      datum_a: 'top_face',
      part_b: 'shaft',
      datum_b: 'bottom_face',
      offset_mm: 2.5,
      status: 'resolved' as const,
      detail: 'Face planes coincident within 0.01 mm.',
    };
    const added = makeSnapshot({ revision: 2, bom: baseBom({ mates: [mate] }) });
    const removed = makeSnapshot({ revision: 3, bom: baseBom({ mates: [] }) });
    api.addWorkspaceMate.mockResolvedValue(added);
    api.removeWorkspaceMate.mockResolvedValue(removed);
    render(<BomPanel snapshot={snapshot} designId={DESIGN_ID} />);

    fireEvent.click(screen.getByRole('button', { name: '+ Add mate' }));
    expect(screen.getByRole('form', { name: 'Add mate' })).toBeInTheDocument();
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Mate kind' }), 'coincident');
    expect((screen.getByRole('combobox', { name: 'Datum A' }) as HTMLSelectElement).value).toBe(
      'top_face',
    );
    expect((screen.getByRole('combobox', { name: 'Datum B' }) as HTMLSelectElement).value).toBe(
      'bottom_face',
    );
    fireEvent.change(screen.getByLabelText('Offset (mm)'), { target: { value: '2.5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Submit' }));

    await waitFor(() =>
      expect(api.addWorkspaceMate).toHaveBeenCalledWith(snapshot, {
        kind: 'coincident',
        part_a: 'base',
        datum_a: 'top_face',
        part_b: 'shaft',
        datum_b: 'bottom_face',
        offset_mm: 2.5,
      }),
    );
    await waitFor(() => expect(useWorkspaces.getState().byId.ws1).toEqual(added));
    expect(screen.getByText('base.top_face ⇄ shaft.bottom_face')).toBeInTheDocument();
    expect(screen.getByText('2.5 mm')).toBeInTheDocument();
    expect(screen.getByText('Face planes coincident within 0.01 mm.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '+ Add mate' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Remove mate m2' }));
    await waitFor(() =>
      expect(api.removeWorkspaceMate).toHaveBeenCalledWith(added, 'm2'),
    );
    await waitFor(() => expect(useWorkspaces.getState().byId.ws1).toEqual(removed));
    expect(screen.queryByText('base.top_face ⇄ shaft.bottom_face')).toBeNull();
  });

  it('respects a user-selected datum on a coincident mate', async () => {
    const snapshot = makeSnapshot({ bom: baseBom({ mates: [] }) });
    const added = makeSnapshot({
      revision: 2,
      bom: baseBom({
        mates: [
          {
            id: 'm3',
            kind: 'coincident',
            part_a: 'base',
            datum_a: 'center_axis',
            part_b: 'shaft',
            datum_b: 'bottom_face',
            offset_mm: 0,
            status: 'unresolved',
          },
        ],
      }),
    });
    api.addWorkspaceMate.mockResolvedValue(added);
    render(<BomPanel snapshot={snapshot} designId={DESIGN_ID} />);

    fireEvent.click(screen.getByRole('button', { name: '+ Add mate' }));
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Mate kind' }), 'coincident');
    expect((screen.getByRole('combobox', { name: 'Datum A' }) as HTMLSelectElement).value).toBe(
      'top_face',
    );
    expect((screen.getByRole('combobox', { name: 'Datum B' }) as HTMLSelectElement).value).toBe(
      'bottom_face',
    );
    await userEvent.selectOptions(
      screen.getByRole('combobox', { name: 'Datum A' }),
      'center_axis',
    );
    expect((screen.getByRole('combobox', { name: 'Datum A' }) as HTMLSelectElement).value).toBe(
      'center_axis',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Submit' }));

    await waitFor(() =>
      expect(api.addWorkspaceMate).toHaveBeenCalledWith(snapshot, {
        kind: 'coincident',
        part_a: 'base',
        datum_a: 'center_axis',
        part_b: 'shaft',
        datum_b: 'bottom_face',
        offset_mm: 0,
      }),
    );
  });

  it('never leaks a previous workspace BOM after switching workspaceId', async () => {
    const ws1 = makeSnapshot({ id: 'ws1' });
    const next = makeSnapshot({
      id: 'ws1',
      revision: 2,
      bom: baseBom({
        parts: baseBom().parts.map((part) =>
          part.name === 'base' ? { ...part, material: '7075-T6', mass_g: 120 } : part,
        ),
      }),
    });
    api.setWorkspacePartMaterial.mockResolvedValue(next);
    useWorkspaces.getState().put(ws1);
    const { rerender, container } = render(<BomPanel workspaceId="ws1" designId={DESIGN_ID} />);

    await userEvent.selectOptions(
      screen.getByRole('combobox', { name: 'Material for base' }),
      '7075-T6',
    );
    await waitFor(() => expect(useWorkspaces.getState().byId.ws1).toEqual(next));

    rerender(<BomPanel workspaceId="ws2" designId={DESIGN_ID} />);
    expect(container).toBeEmptyDOMElement();

    const ws2 = makeSnapshot({
      id: 'ws2',
      bom: baseBom({
        parts: [
          {
            name: 'housing',
            material: 'ABS',
            status: 'review',
            design_id: DESIGN_ID,
            volume_mm3: 1000,
            mass_g: 10,
            interfaces: [],
          },
        ],
        mates: [],
      }),
    });
    useWorkspaces.getState().put(ws2);
    rerender(<BomPanel workspaceId="ws2" designId={DESIGN_ID} />);
    expect(screen.getByRole('button', { name: 'housing' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'base' })).toBeNull();
  });
});
