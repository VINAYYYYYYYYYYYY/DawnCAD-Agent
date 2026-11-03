import { BadgeCheck, CircleHelp, History } from 'lucide-react';

import {
  formatMeasuredBy,
  formatProviderModel,
  formatTimestamp,
} from '../../lib/format';
import { shortId } from '../../lib/ids';
import { Badge } from '../shared/Badge';
import { Button } from '../shared/Button';
import { EmptyState } from '../shared/EmptyState';
import type { RevisionEntry } from './result-model';
import { entryName } from './result-model';

export interface RevisionsTabProps {
  entries: readonly RevisionEntry[];
  activeDesignId: string | null;
  onSelectDesign(designId: string): void;
  onRevise(designId: string): void;
  reviseDisabledReason?: string | null | undefined;
}

/** The client/journal revision list; no parent is ever invented (SPEC §5.5.6). */
export function RevisionsTab({
  entries,
  activeDesignId,
  onSelectDesign,
  onRevise,
  reviseDisabledReason = null,
}: RevisionsTabProps) {
  return (
    <div className="result-scroll result-revisions">
      <p className="result-revisions__intro">
        Revisions in this conversation. A <strong>Base</strong> badge appears only when the
        journal&apos;s <span className="mono">chat.turn</span> event names that design as the parent;
        the design payload itself carries no parent id.
      </p>

      {entries.length === 0 ? (
        <EmptyState
          icon={History}
          title="No revisions yet"
          description="Use Revise on a design to create one."
        />
      ) : (
        <ul className="result-revisions__list" aria-label="Revisions in this conversation">
          {entries.map((entry) => {
            const name = entryName(entry);
            const turnText = entry.turn
              ? `journal event #${entry.turn.sequence} · ${formatProviderModel(entry.turn.provider, entry.turn.model)}`
              : entry.lastSequence !== null
                ? `journal event #${entry.lastSequence}`
                : 'No journal event for this design in the loaded page';
            return (
              <li
                key={entry.designId}
                className="result-revisions__row"
                data-missing={entry.missing ? 'true' : 'false'}
                aria-current={entry.current ? 'true' : undefined}
              >
                <div className="result-revisions__head">
                  <span className="result-revisions__id mono" title={entry.designId}>
                    {shortId(entry.designId)}
                  </span>
                  <span className="result-revisions__name">{name}</span>
                  {entry.current ? <Badge tone="info">Current</Badge> : null}
                  {entry.base ? <Badge tone="neutral">Base</Badge> : null}
                  {entry.verified === true ? (
                    <Badge tone="success" icon={BadgeCheck}>
                      Verified
                    </Badge>
                  ) : entry.verified === false ? (
                    <Badge tone="neutral" icon={CircleHelp}>
                      Not verified
                    </Badge>
                  ) : null}
                </div>

                <div className="result-revisions__meta mono-small">
                  <span>{formatTimestamp(entry.timeIso)}</span>
                  <span aria-hidden="true">·</span>
                  <span>{entry.provider ? formatProviderModel(entry.provider, entry.providerVersion) : '—'}</span>
                  <span aria-hidden="true">·</span>
                  <span>{formatMeasuredBy(entry.measuredBy, entry.providerVersion)}</span>
                </div>

                {entry.missing ? (
                  <p className="result-revisions__missing">
                    Not held in this session. This journal metadata is shown; the backend has no
                    route that reloads a design by id.
                  </p>
                ) : null}

                <div className="result-revisions__actions">
                  <span className="result-revisions__turn mono-small">{turnText}</span>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={entry.current}
                    title={entry.current ? 'This revision is already open' : undefined}
                    onClick={() => onSelectDesign(entry.designId)}
                  >
                    Open
                  </Button>
                  <Button
                    size="sm"
                    disabled={reviseDisabledReason !== null}
                    title={reviseDisabledReason ?? undefined}
                    onClick={() => onRevise(entry.designId)}
                  >
                    Revise this
                  </Button>
                </div>
              </li>
            );
          })}
        </ul>
      )}

      {activeDesignId ? (
        <p className="result-revisions__note mono-small" title={activeDesignId}>
          Current design · {shortId(activeDesignId)}
        </p>
      ) : null}
    </div>
  );
}
