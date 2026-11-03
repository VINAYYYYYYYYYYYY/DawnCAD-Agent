import * as TabsPrimitive from '@radix-ui/react-tabs';
import { Box, FileX2, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';

import type { DesignResult, JournalEvent, SectionResponse } from '../../api/types';
import type { ArtifactKind, SectionPlane } from '../../lib/ids';
import { shortId } from '../../lib/ids';
import { useDesigns } from '../../state/designs';
import { useJournal } from '../../state/journal';
import { Badge } from '../shared/Badge';
import { Button } from '../shared/Button';
import { EmptyState } from '../shared/EmptyState';
import { IconButton } from '../shared/IconButton';
import type { ResultPanelProps, ResultTab } from './ResultPanel';
import { DataTab } from './DataTab';
import { DesignSwitcher } from './DesignSwitcher';
import { Drawing2D } from './Drawing2D';
import { FilesTab } from './FilesTab';
import { RevisionsTab } from './RevisionsTab';
import { SectionView } from './SectionView';
import { View3D } from './View3D';
import {
  buildDesignSwitcherEntries,
  buildRevisionEntries,
  collectJournalFacts,
} from './result-model';
import '../../styles/result.css';

export interface ResultWorkspaceProps extends ResultPanelProps {
  /** Optional explicit directory; the design store is the default. */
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
  { value: '3d', label: '3D' },
  { value: '2d', label: '2D' },
  { value: 'section', label: 'Section' },
  { value: 'data', label: 'Data' },
  { value: 'files', label: 'Files' },
  { value: 'revisions', label: 'Revisions' },
];

/**
 * The real right result panel. The integration entrypoint (`ResultPanel`)
 * keeps its frozen props; this component consumes the same props plus optional
 * directory/journal overrides for tests.
 */
export function ResultWorkspace({
  design,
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

  const [plane, setPlane] = useState<SectionPlane>('XZ');
  const [midplane, setMidplane] = useState(true);
  const [offsetMm, setOffsetMm] = useState(0);
  const [resolved, setResolved] = useState<SectionResponse | null>(null);

  const designId = design?.design_id ?? null;

  useEffect(() => {
    setResolved(null);
  }, [designId]);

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
      design && !midplane
        ? { plane, offsetMm, midplane: false }
        : design && midplane && resolved && resolved.design_id === design.design_id && resolved.plane === plane
          ? { plane, offsetMm: resolved.offset_mm, midplane: true }
          : null,
    [design, midplane, plane, offsetMm, resolved],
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
        onValueChange={(next) => onTabChange(next as ResultTab)}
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
              <EmptyState
                icon={FileX2}
                title="Design not available in this session"
                description={`${shortId(missingDesignId)} is not held in this session. The backend has no route that reloads a design by id; its journal events remain.`}
              />
            ) : (
              <EmptyState
                icon={Box}
                title="No design in this conversation"
                description="Ask for a part; when a build succeeds, its measured design opens here."
                action={
                  onOpenPlayground ? (
                    <Button size="sm" onClick={onOpenPlayground}>
                      Open playground
                    </Button>
                  ) : undefined
                }
              />
            )
          ) : (
            <>
              <TabsPrimitive.Content value="3d" className="result-panel__tab">
                <View3D
                  design={design}
                  section={sharedSection}
                  onOpenExport={() => onExport('step')}
                />
              </TabsPrimitive.Content>
              <TabsPrimitive.Content value="2d" className="result-panel__tab">
                <Drawing2D
                  design={design}
                  section={
                    sharedSection
                      ? { plane: sharedSection.plane, offsetMm: sharedSection.offsetMm }
                      : null
                  }
                  onOpenExport={() => onExport('step')}
                />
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
                />
              </TabsPrimitive.Content>
              <TabsPrimitive.Content value="data" className="result-panel__tab">
                <DataTab design={design} />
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
