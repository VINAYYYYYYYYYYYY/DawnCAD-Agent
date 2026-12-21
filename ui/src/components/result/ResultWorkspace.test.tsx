import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { DesignResult } from '../../api/types';
import {
  DESIGN_ID,
  DESIGN_ID_TWO,
  makeDesign,
  makeDrawing,
  makeEvent,
  makeSection,
} from './result-fixtures';
import * as designApi from '../../api/design';
import { ResultWorkspace } from './ResultWorkspace';
import type { ResultTab } from './ResultWorkspace';
import { clearDrawingCache } from './useDrawing';
import { clearSectionCache } from './useSection';

const api = vi.hoisted(() => ({ getDrawing: vi.fn(), getSection: vi.fn() }));
const scene = vi.hoisted(() => ({ createViewerScene: vi.fn() }));

vi.mock('../../api/design', () => ({
  freecadGuiAvailable: vi.fn().mockResolvedValue(false),
  openInFreecad: vi.fn(),
  getDrawing: api.getDrawing,
  getSection: api.getSection,
  getDesign: vi.fn(() => new Promise(() => undefined)),
}));
vi.mock('../../viewer/scene', () => ({ createViewerScene: scene.createViewerScene }));

function fakeViewer() {
  return {
    render: vi.fn(),
    fit: vi.fn(),
    resetView: vi.fn(),
    setStandardView: vi.fn(),
    orbitBy: vi.fn(),
    zoomBy: vi.fn(),
    setRenderMode: vi.fn(),
    setGrid: vi.fn(),
    setAxes: vi.fn(),
    setEdges: vi.fn(),
    setSection: vi.fn(),
    setMeasurePoints: vi.fn(),
    pick: vi.fn(),
    project: vi.fn(() => null),
    dispose: vi.fn(),
  };
}

interface HarnessProps {
  initialTab?: ResultTab;
  design?: DesignResult | null;
  designIds?: readonly string[];
  activeDesignId?: string | null;
  missingDesignId?: string | null;
  onSelectDesign?: (designId: string) => void;
  onExport?: (format: 'step' | 'stl') => void;
  onDownloadArtifact?: (kind: 'script' | 'step' | 'fcstd' | 'stl') => void;
  onRevise?: (designId: string) => void;
  onClose?: () => void;
  onOpenPlayground?: () => void;
  designs?: Readonly<Record<string, DesignResult>>;
  journalEvents?: readonly import('../../api/types').JournalEvent[];
}

function Harness({
  initialTab = '3d',
  design = makeDesign({ design_id: DESIGN_ID_TWO, label: 'L-bracket 04' }),
  designIds = [DESIGN_ID, DESIGN_ID_TWO],
  activeDesignId = DESIGN_ID_TWO,
  missingDesignId = null,
  onSelectDesign = () => undefined,
  onExport = () => undefined,
  onDownloadArtifact = () => undefined,
  onRevise = () => undefined,
  onClose = () => undefined,
  onOpenPlayground,
  designs = {
    [DESIGN_ID]: makeDesign(),
    [DESIGN_ID_TWO]: makeDesign({ design_id: DESIGN_ID_TWO, label: 'L-bracket 04' }),
  },
  journalEvents = [
    makeEvent(1, 'design.intent', DESIGN_ID, { label: 'L-bracket 03' }),
    makeEvent(2, 'design.checked', DESIGN_ID, { verified: true }),
    makeEvent(3, 'chat.turn', DESIGN_ID, { provider: 'anthropic', model: 'sonnet' }),
    makeEvent(4, 'chat.turn', DESIGN_ID_TWO, {
      provider: 'anthropic',
      model: 'sonnet',
      base_design_id: DESIGN_ID,
    }),
    makeEvent(5, 'artifact.stored', DESIGN_ID_TWO, {
      kind: 'step',
      sha256: 'e'.repeat(64),
      size_bytes: 14_820,
    }),
  ],
}: HarnessProps) {
  const [tab, setTab] = useState<ResultTab>(initialTab);
  return (
    <ResultWorkspace
      design={design}
      designIds={designIds}
      activeDesignId={activeDesignId}
      onSelectDesign={onSelectDesign}
      tab={tab}
      onTabChange={setTab}
      onClose={onClose}
      onExport={onExport}
      onDownloadArtifact={onDownloadArtifact}
      onRevise={onRevise}
      missingDesignId={missingDesignId}
      stepAvailable
      designs={designs}
      journalEvents={journalEvents}
      onOpenPlayground={onOpenPlayground}
    />
  );
}

beforeEach(() => {
  clearDrawingCache();
  clearSectionCache();
  api.getDrawing.mockReset();
  api.getSection.mockReset();
  scene.createViewerScene.mockReset();
  scene.createViewerScene.mockImplementation(() => fakeViewer());
});

describe('the result workspace', () => {
  it('renders the six tabs, the design switcher and the close button', () => {
    render(<Harness />);
    for (const name of ['3D', '2D', 'Section', 'Data', 'Files', 'Revisions']) {
      expect(screen.getByRole('tab', { name })).toBeInTheDocument();
    }
    expect(screen.getByRole('button', { name: /Design switcher: L-bracket 04/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Close result panel' })).toBeInTheDocument();
    expect(screen.getAllByText('Verified').length).toBeGreaterThan(0);
  });

  it('lists designs newest first and selects one', async () => {
    const onSelectDesign = vi.fn();
    render(<Harness onSelectDesign={onSelectDesign} />);
    await userEvent.click(screen.getByRole('button', { name: /Design switcher: L-bracket 04/ }));
    const items = screen.getAllByRole('menuitem');
    expect(items).toHaveLength(2);
    expect(within(items[0]!).getByText('L-bracket 04')).toBeInTheDocument();
    expect(within(items[1]!).getByText('L-bracket 03')).toBeInTheDocument();
    await userEvent.click(items[1]!);
    expect(onSelectDesign).toHaveBeenCalledWith(DESIGN_ID);
  });

  it('shows the honest empty state and disables the tabs before a design exists', () => {
    const onOpenPlayground = vi.fn();
    render(
      <Harness
        design={null}
        designIds={[]}
        activeDesignId={null}
        designs={{}}
        journalEvents={[]}
        onOpenPlayground={onOpenPlayground}
      />,
    );
    expect(screen.getByText('No design in this conversation')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: '3D' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Open playground' })).toBeInTheDocument();
  });

  it('shows the missing-design state when the backend cannot reload it, never a fake model', async () => {
    vi.mocked(designApi.getDesign).mockRejectedValueOnce(new Error('404 design_not_found'));
    render(
      <Harness
        design={null}
        designIds={[DESIGN_ID]}
        activeDesignId={DESIGN_ID}
        missingDesignId={DESIGN_ID}
        designs={{}}
        journalEvents={[]}
      />,
    );
    expect(await screen.findByText('Design not available in this session')).toBeInTheDocument();
    expect(screen.getByText(/could not be loaded from the backend \(404 design_not_found\)/)).toBeInTheDocument();
  });

  it('mounts the 3D viewer on the 3D tab', async () => {
    render(<Harness initialTab="3d" />);
    await waitFor(() => expect(scene.createViewerScene).toHaveBeenCalledTimes(1));
    expect(screen.getByRole('img', { name: /OpenCascade import/ })).toBeInTheDocument();
  });

  it('fetches and draws the 2D views with no WebGL canvas mounted', async () => {
    api.getDrawing.mockResolvedValue(makeDrawing());
    const { container } = render(<Harness initialTab="2d" />);
    expect(await screen.findByRole('img', { name: /2D drawing/ })).toBeInTheDocument();
    expect(container.querySelector('canvas')).toBeNull();
    expect(container.querySelector('.hlr-visible')).not.toBeNull();
    expect(scene.createViewerScene).not.toHaveBeenCalled();
  });

  it('shares the resolved section plane with the 3D tab', async () => {
    api.getSection.mockResolvedValue({ ...makeSection(), design_id: DESIGN_ID_TWO });
    render(<Harness initialTab="section" />);
    expect(await screen.findByRole('img', { name: /Section XZ/ })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('tab', { name: '3D' }));
    await waitFor(() =>
      expect(screen.getByText(/Section XZ · 22\.50 mm/)).toBeInTheDocument(),
    );
  });

  it('lets the Files tab trigger the native download and export callbacks', async () => {
    const onDownload = vi.fn();
    const onExport = vi.fn();
    render(<Harness initialTab="files" onDownloadArtifact={onDownload} onExport={onExport} />);
    const stepRow = screen.getByText('STEP', { selector: '.result-files__name' }).closest('li');
    if (!stepRow) throw new Error('no STEP row');
    await userEvent.click(within(stepRow).getByRole('button', { name: 'Download' }));
    expect(onDownload).toHaveBeenCalledWith('step');
    expect(screen.getByText('14,820 bytes')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Export design' }));
    expect(onExport).toHaveBeenCalledWith('step');
  });

  it('derives the Revisions tab from the client list and the journal parent', () => {
    render(<Harness initialTab="revisions" />);
    expect(screen.getAllByText('Base').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Current').length).toBeGreaterThan(0);
    expect(screen.getByText(/Revisions in this conversation/)).toBeInTheDocument();
  });

  it('closes the panel through the native callback', async () => {
    const onClose = vi.fn();
    render(<Harness onClose={onClose} />);
    await userEvent.click(screen.getByRole('button', { name: 'Close result panel' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
