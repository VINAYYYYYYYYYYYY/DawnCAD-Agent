import * as TabsPrimitive from '@radix-ui/react-tabs';
import { Box, Compass, FileX2, X } from 'lucide-react';
import { lazy, useCallback, useEffect, useMemo, useState } from 'react';

import { getDesign } from '../../api/design';
import type { DesignResult, JournalEvent, SectionResponse } from '../../api/types';
import type { ArtifactKind, ExportFormat, SectionPlane } from '../../lib/ids';
import { shortId } from '../../lib/ids';
import { useDesigns } from '../../state/designs';
import { useJournal } from '../../state/journal';
import { useSelection } from '../../state/selection';
import { Badge } from '../shared/Badge';
import { Button } from '../shared/Button';
import { EmptyState } from '../shared/EmptyState';
import { IconButton } from '../shared/IconButton';
import { LazyBoundary } from '../shared/LazyBoundary';
import { ModelTree } from './ModelTree';
import { AnalysisTab } from './AnalysisTab';
import { DataTab } from './DataTab';
import { DesignSwitcher } from './DesignSwitcher';
import { FilesTab } from './FilesTab';
import { RevisionsTab } from './RevisionsTab';
import { SectionView } from './SectionView';
import {
  buildDesignSwitcherEntries,
  buildRevisionEntries,
  collectJournalFacts,
} from './result-model';
import '../../styles/result.css';

/**
 * The 3D viewer and HLR sheet both carry substantial viewer code (Three.js for
 * the former, the hidden-line renderer for the latter). Keep them out of the
 * panel shell and load each only when its tab is selected.
 */
const View3D = lazy(async () => {
  const module = await import('./View3D');
  return { default: module.View3D };
});

const Drawing2D = lazy(async () => {
  const module = await import('./Drawing2D');
  return { default: module.Drawing2D };
});

export type ResultTab = 'model' | '3d' | '2d' | 'section' | 'data' | 'analysis' | 'files' | 'revisions';

export interface ResultPanelProps {
  design: DesignResult | null;
  /** The client-side lineage of the open conversation, oldest first. */
  designIds: readonly string[];
  activeDesignId: string | null;
  onSelectDesign(designId: string): void;
  tab: ResultTab;
  onTabChange(tab: ResultTab): void;
  onClose(): void;
  onExport(format: ExportFormat): void;
  onDownloadArtifact(kind: ArtifactKind): void;
  onRevise(designId: string, part?: string): void;
  /** Set when the panel was opened for a design the session no longer holds. */
  missingDesignId: string | null;
  stepAvailable: boolean;
}

export interface ResultWorkspaceProps extends ResultPanelProps {
  /** Optional explicit directory; the design store is the default. */
  workspaceId?: string | null | undefined;
  designs?: Readonly<Record<string, DesignResult>> | undefined;
  /** Optional explicit journal page; the shared journal store is the default. */
  journalEvents?: readonly JournalEvent[] | undefined;
  onOpenPlayground?: (() => void) | undefined;
  downloadingArtifact?: ArtifactKind | null | undefined;
  artifactError?: string | null | undefined;
  /** Set e.g. when the local provider cannot revise; disables Revise this. */
  reviseDisabledReason?: string | null | undefined;
}

const TABS: readonly { value: ResultTab; label: string }[] = [
  { value: 'model', label: 'Model' },
  { value: '3d', label: '3D' },
  { value: '2d', label: '2D' },
  { value: 'section', label: 'Section' },
  { value: 'data', label: 'Data' },
  { value: 'analysis', label: 'Analysis' },
  { value: 'files', label: 'Files' },
  { value: 'revisions', label: 'Revisions' },
];

/**
 * Standby viewport: a quiet drafting surface with an honest telemetry strip.
 * No mesh, no invented counts — every readout is an em dash until a design
 * actually exists.
 */
function ResultStandby({ onOpenPlayground }: { onOpenPlayground?: (() => void) | undefined }) {
  return (
    <div className="result-standby">
      <div className="result-standby__grid" aria-hidden="true" />
      <div className="result-standby__gizmo" aria-hidden="true">
        <svg viewBox="0 0 40 40" fill="none" role="presentation">
          <path d="M20 20L34 12" stroke="var(--danger)" strokeLinecap="round" strokeWidth="1.75" />
          <text x="35" y="11" fill="var(--danger)" fontSize="8" fontWeight="600">X</text>
          <path d="M20 20L20 5" stroke="var(--success)" strokeLinecap="round" strokeWidth="1.75" />
          <text x="18" y="4" fill="var(--success)" fontSize="8" fontWeight="600">Z</text>
          <path d="M20 20L8 27" stroke="var(--info)" strokeLinecap="round" strokeWidth="1.75" />
          <text x="3" y="32" fill="var(--info)" fontSize="8" fontWeight="600">Y</text>
          <circle cx="20" cy="20" r="2.5" fill="var(--accent)" />
        </svg>
        <span className="result-standby__gizmo-label">ISO · TOP</span>
      </div>
      <div className="result-standby__hero">
        <div className="result-standby__compass">
          <Compass size={20} strokeWidth={1.5} aria-hidden="true" />
        </div>
        <div className="result-standby__title">Awaiting CAD Instruction</div>
        <p className="result-standby__subtext">Prompt the studio to build or inspect geometry.</p>
        <p className="result-standby__note">No design in this conversation</p>
        {onOpenPlayground ? (
          <Button size="sm" onClick={onOpenPlayground}>
            Open playground
          </Button>
        ) : null}
      </div>
      <div className="result-standby__telemetry" role="status" aria-label="Viewport telemetry">
        <span className="result-standby__telemetry-left">
          <span className="result-standby__dot" aria-hidden="true" />
          Mesh: —
        </span>
        <span className="result-standby__telemetry-right">
          Faces: — <span aria-hidden="true">·</span> Edges: —
        </span>
      </div>
    </div>
  );
}

/**
 * The real right result panel. It consumes the frozen props plus optional
 * directory/journal overrides for tests.
 */
export function ResultWorkspace({
  design,
  workspaceId,
  designIds,
  activeDesignId,
  onSelectDesign,
  tab,
  onTabChange,
  onClose,
  onExport,
  onDownloadArtifact,
  onRevise,
  missingDesignId,
  stepAvailable,
  designs: designsOverride,
  journalEvents: journalOverride,
  onOpenPlayground,
  downloadingArtifact = null,
  artifactError = null,
  reviseDisabledReason = null,
}: ResultWorkspaceProps) {
  const storeDesigns = useDesigns((state) => state.byId);
  const storeEvents = useJournal((state) => state.events);
  const designs = designsOverride ?? storeDesigns;
  const events = journalOverride ?? storeEvents;

  const facts = useMemo(() => collectJournalFacts(events), [events]);
  const switcherEntries = useMemo(
    () => buildDesignSwitcherEntries(designIds, designs, facts, design),
    [designIds, designs, facts, design],
  );
  const revisions = useMemo(
    () => buildRevisionEntries(designIds, activeDesignId, designs, facts, design),
    [designIds, activeDesignId, designs, facts, design],
  );

  const [sectionEnabled, setSectionEnabled] = useState(true);
  // A design from the journal (a build in another session or the Builds
  // screen) is fetched by id, so opening it shows the model, not a dead end.
  const [reload, setReload] = useState<{ id: string | null; state: 'idle' | 'loading' | 'failed'; error: string | null }>({ id: null, state: 'idle', error: null });
  useEffect(() => {
    if (!missingDesignId) return;
    let cancelled = false;
    setReload({ id: missingDesignId, state: 'loading', error: null });
    getDesign(missingDesignId)
      .then((loaded) => {
        if (!cancelled) useDesigns.getState().put(loaded);
      })
      .catch((error: unknown) => {
        if (!cancelled) setReload({ id: missingDesignId, state: 'failed', error: error instanceof Error ? error.message : null });
      });
    return () => {
      cancelled = true;
    };
  }, [missingDesignId]);
  const [plane, setPlane] = useState<SectionPlane>('XZ');
  const [midplane, setMidplane] = useState(true);
  const [offsetMm, setOffsetMm] = useState(0);
  const [resolved, setResolved] = useState<SectionResponse | null>(null);

  const designId = design?.design_id ?? null;

  useEffect(() => {
    setResolved(null);
    useSelection.getState().select(null);
  }, [designId]);

  useEffect(() => {
    const clear = (event: KeyboardEvent) => { if (event.key === 'Escape') useSelection.getState().select(null); };
    window.addEventListener('keydown', clear);
    return () => window.removeEventListener('keydown', clear);
  }, []);

  const changePlane = useCallback((next: SectionPlane) => {
    setPlane(next);
    setResolved(null);
  }, []);

  const changeMidplane = useCallback((next: boolean) => {
    setMidplane(next);
    setResolved(null);
  }, []);

  const changeOffset = useCallback((next: number) => {
    setOffsetMm(next);
    setResolved(null);
  }, []);

  const reportSection = useCallback(
    (response: SectionResponse) => {
      if (response.design_id !== designId) return;
      const responsePlane =
        typeof response.plane === 'string' ? response.plane.toUpperCase() : '';
      if (responsePlane !== plane) return;
      setResolved({ ...response, plane });
    },
    [designId, plane],
  );

  const sharedSection = useMemo(
    () =>
      sectionEnabled && design && !midplane
        ? { plane, offsetMm, midplane: false }
        : sectionEnabled && design && midplane && resolved && resolved.design_id === design.design_id && resolved.plane === plane
          ? { plane, offsetMm: resolved.offset_mm, midplane: true }
          : null,
    [sectionEnabled, design, midplane, plane, offsetMm, resolved],
  );

  return (
    <aside className="panel-frame result-panel" aria-label="Result panel">
      <div className="result-panel__header">
        <DesignSwitcher
          entries={switcherEntries}
          activeDesignId={designId ?? activeDesignId}
          onSelectDesign={onSelectDesign}
        />
        {design?.verified === true ? (
          <Badge tone="success" title="Every reported check passed">
            Verified
          </Badge>
        ) : null}
        <IconButton
          label="Close result panel"
          icon={X}
          size="sm"
          className="result-panel__close"
          onClick={onClose}
        />
      </div>

      <TabsPrimitive.Root
        value={tab}
        onValueChange={(next) => { if (next === 'section') setSectionEnabled(true); onTabChange(next as ResultTab); }}
        className="result-panel__tabs-root"
      >
        <TabsPrimitive.List className="result-panel__tabs" aria-label="Result panel">
          {TABS.map((entry) => (
            <TabsPrimitive.Trigger
              key={entry.value}
              value={entry.value}
              className="result-panel__tab-trigger"
              disabled={!design}
            >
              {entry.label}
            </TabsPrimitive.Trigger>
          ))}
        </TabsPrimitive.List>

        <div className="result-panel__body">
          {!design ? (
            missingDesignId ? (
              reload.id === missingDesignId && reload.state === 'loading' ? (
                <EmptyState icon={Box} title="Loading the design" description={`Fetching ${shortId(missingDesignId)} from the backend.`} />
              ) : (
                <EmptyState
                  icon={FileX2}
                  title="Design not available in this session"
                  description={`${shortId(missingDesignId)} could not be loaded from the backend${reload.error ? ` (${reload.error})` : ''}; its journal events remain.`}
                />
              )
            ) : (
              <ResultStandby onOpenPlayground={onOpenPlayground} />
            )
          ) : (
            <>
              <TabsPrimitive.Content value="model" className="result-panel__tab">
                <ModelTree key={design.design_id} design={design} workspaceId={workspaceId ?? null} onRevisePart={(part) => onRevise(design.design_id, part)} />
              </TabsPrimitive.Content>
              <TabsPrimitive.Content value="3d" className="result-panel__tab">
                <LazyBoundary label="3D viewer">
                  <View3D
                    design={design}
                    section={sharedSection}
                    onOpenExport={() => onExport('step')}
                  />
                </LazyBoundary>
              </TabsPrimitive.Content>
              <TabsPrimitive.Content value="2d" className="result-panel__tab">
                <LazyBoundary label="2D drawing">
                  <Drawing2D
                    design={design}
                    section={
                      sharedSection
                        ? { plane: sharedSection.plane, offsetMm: sharedSection.offsetMm }
                        : null
                    }
                    onOpenExport={() => onExport('step')}
                  />
                </LazyBoundary>
              </TabsPrimitive.Content>
              <TabsPrimitive.Content value="section" className="result-panel__tab">
                <SectionView
                  design={design}
                  plane={plane}
                  onPlaneChange={changePlane}
                  midplane={midplane}
                  onMidplaneChange={changeMidplane}
                  offsetMm={offsetMm}
                  onOffsetChange={changeOffset}
                  onResolved={reportSection}
                  onClose={() => { setSectionEnabled(false); setResolved(null); onTabChange('3d'); }}
                />
              </TabsPrimitive.Content>
              <TabsPrimitive.Content value="data" className="result-panel__tab">
                <DataTab design={design} />
              </TabsPrimitive.Content>
              <TabsPrimitive.Content value="analysis" className="result-panel__tab">
                <AnalysisTab
                  design={design}
                  onInspect3DHeatmap={() => onTabChange('3d')}
                  onSelectDesign={onSelectDesign}
                  onSendRevisionPrompt={() => {
                    document.querySelector<HTMLElement>('[data-composer-input]')?.focus();
                  }}
                />
              </TabsPrimitive.Content>
              <TabsPrimitive.Content value="files" className="result-panel__tab">
                <FilesTab
                  design={design}
                  artifactFacts={facts.artifacts[design.design_id] ?? {}}
                  onDownloadArtifact={onDownloadArtifact}
                  onExport={onExport}
                  stepAvailable={stepAvailable}
                  downloadingArtifact={downloadingArtifact}
                  artifactError={artifactError}
                />
              </TabsPrimitive.Content>
              <TabsPrimitive.Content value="revisions" className="result-panel__tab">
                <RevisionsTab
                  entries={revisions}
                  activeDesignId={activeDesignId}
                  onSelectDesign={onSelectDesign}
                  onRevise={onRevise}
                  reviseDisabledReason={reviseDisabledReason}
                />
              </TabsPrimitive.Content>
            </>
          )}
        </div>
      </TabsPrimitive.Root>
    </aside>
  );
}
