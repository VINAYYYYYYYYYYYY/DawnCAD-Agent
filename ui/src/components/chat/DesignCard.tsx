import { Collapsible } from '@base-ui/react/collapsible';
import { Separator } from '@base-ui/react/separator';
import {
  Check,
  ChevronDown,
  Copy,
  Download,
  ExternalLink,
  Pencil,
  ScanLine,
} from 'lucide-react';
import { useEffect, useState } from 'react';

import type { DesignResult, MissingPart } from '../../api/types';
import {
  EM_DASH,
  formatCheckStatus,
  formatCheckValue,
  formatCount,
  formatDimensions,
  formatMeasuredBy,
  formatNumber,
  groupDigits,
} from '../../lib/format';
import { boundsSize } from '../../lib/format';
import { shortId } from '../../lib/ids';
import { useChatTurns } from '../../state/chatTurns';
import { baseState, prepareBase, STALE_DESIGN_DETAIL } from '../../state/reviseBase';
import { useWorkspaces } from '../../state/workspaces';
import { toastError, toastWarning } from '../shared/Toast';
import { Badge } from '../shared/Badge';
import { Button } from '../shared/Button';
import { OpenFreecadButton } from '../result/OpenFreecadButton';
import { useCopyFeedback } from './clipboard';
import {
  designCardMark,
  designHasFailedChecks,
  formatDesignChecksSummary,
} from './conversationSupport';

export interface DesignCardProps {
  design: DesignResult;
  missingParts?: MissingPart[] | undefined;
  conversationId?: string | null | undefined;
  onOpen(designId: string): void;
  onExport(designId: string): void;
  onRevise?: ((designId: string) => void) | undefined;
  onOpenSection?: ((designId: string) => void) | undefined;
}

function measuredNumber(value: number): string {
  const [whole, fraction] = formatNumber(value).split('.');
  const grouped = groupDigits(Number(whole));
  return fraction ? `${grouped}.${fraction}` : grouped;
}

function CopyArtifactButton({
  value,
  label,
}: {
  value: string;
  label: string;
}) {
  const { copied, copy } = useCopyFeedback();
  return (
    <button
      type="button"
      className="chat-artifact__copy"
      aria-label={`Copy ${label} digest`}
      title={value}
      onClick={() => copy(value, `${label} digest`)}
    >
      {copied ? (
        <Check size={12} strokeWidth={1.5} aria-hidden="true" />
      ) : (
        <Copy size={12} strokeWidth={1.5} aria-hidden="true" />
      )}
    </button>
  );
}

/**
 * The Stitch "Verified spec" card with only real fields (SPEC §5.3, CV-15–20).
 * There is no assembly or FEA section: the backend does not report one.
 */
export function DesignCard({ design, missingParts, conversationId, onOpen, onExport, onRevise, onOpenSection }: DesignCardProps) {
  const [retrying, setRetrying] = useState(false);
  const snapshot = useWorkspaces((state) => conversationId ? state.byId[conversationId] : undefined);
  const base = baseState(snapshot, design.design_id);
  const active = useChatTurns((state) => state.activeConversationId !== null);
  async function retryMissing() {
    if (!conversationId || !missingParts) return;
    setRetrying(true);
    try {
      if (await prepareBase(conversationId, design.design_id) === 'stale') {
        toastWarning('This design is no longer the current model', STALE_DESIGN_DETAIL);
        return;
      }
      if (!await useChatTurns.getState().retryParts(conversationId, design.design_id, missingParts.map((part) => part.name))) {
        toastError('Could not start retry', 'Check the selected provider and CAD tool.');
      }
    } catch (error) { toastError('Could not retry missing parts', error instanceof Error ? error.message : undefined); }
    finally { setRetrying(false); }
  }
  const failed = designHasFailedChecks(design);
  const [expanded, setExpanded] = useState(failed);

  useEffect(() => {
    if (designHasFailedChecks(design)) setExpanded(true);
  }, [design]);

  const envelope = design.measured.size_mm ?? boundsSize(design.measured.bounds);
  const checks = design.checks;
  const summary = formatDesignChecksSummary(checks);
  const mark = designCardMark(design);

  // Collapsed strip: a compact one-line readout built only from real measured
  // values. Null fields are omitted; an entirely empty measurement says "—".
  const measuredParts: string[] = [];
  if (design.measured.volume_mm3 !== null) {
    measuredParts.push(`Volume ${measuredNumber(design.measured.volume_mm3)} mm³`);
  }
  if (design.measured.surface_area_mm2 !== null) {
    measuredParts.push(`Surface area ${measuredNumber(design.measured.surface_area_mm2)} mm²`);
  }
  if (envelope) {
    measuredParts.push(
      `Envelope ${envelope.map((value) => formatNumber(value, 0)).join(' × ')} mm`,
    );
  }
  if (design.measured.mass_g !== null) {
    measuredParts.push(`Mass ${measuredNumber(design.measured.mass_g)} g`);
  }
  const measuredSummary = measuredParts.length > 0 ? measuredParts.join(' · ') : EM_DASH;

  return (
    <Collapsible.Root
      open={expanded}
      onOpenChange={setExpanded}
      render={
        <section
          className="chat-design"
          data-open={expanded ? 'true' : 'false'}
          aria-label={`Design ${design.label}`}
        />
      }
    >
      <div className="chat-design__head">
        <Collapsible.Trigger
          type="button"
          className="chat-design__toggle"
        >
          <span className="chat-design__mark" data-state={failed ? 'failed' : design.verified ? 'verified' : 'unverified'} aria-hidden="true">
            {mark}
          </span>
          <span className="chat-design__label">
            Design <strong>{design.label}</strong>
          </span>
          <span className="mono chat-design__id" title={design.design_id}>
            {shortId(design.design_id)}
          </span>
          <Badge tone={design.verified ? 'success' : 'neutral'}>
            {design.verified ? 'Verified' : 'Unverified'}
          </Badge>
          <span className="chat-design__summary" title="Derived from design.checks[].status">
            {summary}
          </span>
          <span className="chat-design__measured">
            {formatMeasuredBy(design.measured_by, design.provider_version)}
          </span>
          <ChevronDown
            className="chat-design__chevron"
            size={15}
            strokeWidth={1.6}
            aria-hidden="true"
          />
        </Collapsible.Trigger>
        <div className="chat-design__actions">
          <Button
            size="sm"
            variant="ghost"
            leadingIcon={<ExternalLink size={13} strokeWidth={1.6} />}
            onClick={() => onOpen(design.design_id)}
          >
            Open panel
          </Button>
          {onRevise ? (
            <Button
              size="sm"
              variant="ghost"
              leadingIcon={<Pencil size={13} strokeWidth={1.6} />}
              onClick={() => onRevise(design.design_id)}
            >
              Revise
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="ghost"
            leadingIcon={<Download size={13} strokeWidth={1.6} />}
            onClick={() => onExport(design.design_id)}
          >
            Export
          </Button>
        </div>
      </div>

      {!expanded ? (
        <div className="chat-design__summary-bar" title="Measured values reported by the backend">
          {measuredSummary}
        </div>
      ) : null}

      {missingParts && missingParts.length > 0 ? (
        <section className="chat-missing-parts" aria-label="Missing parts">
          <p>{`Built ${design.component_count} of ${design.component_count + missingParts.length} parts. `}Missing: {missingParts.map((part) => part.name).join(', ')}.</p>
          <ul>{missingParts.map((part, index) => <li key={`${part.name}-${index}`}><strong>{part.name}</strong>: {part.reason}</li>)}</ul>
          {base === 'stale' ? <p>{STALE_DESIGN_DETAIL}</p> : null}
          <Button size="sm" disabled={!conversationId || retrying || active || base === 'stale'} onClick={() => void retryMissing()}>{base === 'pending' ? 'Approve & retry missing parts' : 'Retry missing parts'}</Button>
        </section>
      ) : null}
      <Collapsible.Panel className="chat-design__panel">
        <div className="chat-design__body">
          <table className="chat-design__table">
            <caption className="visually-hidden">Measured values reported for {design.label}</caption>
            <thead>
              <tr>
                <th scope="col">Measured</th>
                <th scope="col">Value</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <th scope="row">Envelope (X × Y × Z)</th>
                <td>{formatDimensions(envelope)}</td>
              </tr>
              <tr>
                <th scope="row">Volume</th>
                <td>
                  {design.measured.volume_mm3 === null
                    ? EM_DASH
                    : `${measuredNumber(design.measured.volume_mm3)} mm³`}
                </td>
              </tr>
              <tr>
                <th scope="row">Surface area</th>
                <td>
                  {design.measured.surface_area_mm2 === null
                    ? EM_DASH
                    : `${measuredNumber(design.measured.surface_area_mm2)} mm²`}
                </td>
              </tr>
              <tr>
                <th scope="row">Solids</th>
                <td>{formatCount(design.measured.solid_count)}</td>
              </tr>
              {design.measured.mass_g !== null ? (
                <tr>
                  <th scope="row">Mass</th>
                  <td>{`${measuredNumber(design.measured.mass_g)} g`}</td>
                </tr>
              ) : null}
            </tbody>
          </table>

          {checks.length > 0 ? (
            <table className="chat-design__table">
              <caption className="visually-hidden">Checks reported for {design.label}</caption>
              <thead>
                <tr>
                  <th scope="col">Check</th>
                  <th scope="col">Expected</th>
                  <th scope="col">Measured</th>
                  <th scope="col">Tolerance</th>
                  <th scope="col">Status</th>
                </tr>
              </thead>
              <tbody>
                {checks.map((check) => (
                  <tr key={check.id}>
                    <th scope="row">{check.label}</th>
                    <td>{formatCheckValue(check.expected, check.unit)}</td>
                    <td>{formatCheckValue(check.measured, check.unit)}</td>
                    <td>
                      {`${formatNumber(check.tolerance, 2)}${check.unit ? ` ${check.unit}` : ''}`}
                    </td>
                    <td>
                      <Badge
                        tone={
                          check.status === 'passed'
                            ? 'success'
                            : check.status === 'failed'
                              ? 'danger'
                              : 'neutral'
                        }
                      >
                        {formatCheckStatus(check.status)}
                      </Badge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="chat-design__empty">No checks were reported for this design.</p>
          )}

          {design.warnings.length > 0 ? (
            <div className="chat-design__warnings">
              <div className="chat-design__section-title">Warnings</div>
              <ul>
                {design.warnings.map((warning, index) => (
                  <li key={`${warning}-${index}`}>{warning}</li>
                ))}
              </ul>
            </div>
          ) : null}

          <Separator className="chat-design__separator" />

          <div className="chat-design__artifacts">
            <div className="chat-design__section-title">Artifact digests</div>
            <div className="chat-design__artifact-row">
              <span className="chat-artifact">
                <span className="chat-artifact__label">script</span>
                <code>{shortId(design.artifacts.script_sha256)}</code>
                <CopyArtifactButton value={design.artifacts.script_sha256} label="script" />
              </span>
              {design.artifacts.step_sha256 ? (
                <span className="chat-artifact">
                  <span className="chat-artifact__label">step</span>
                  <code>{shortId(design.artifacts.step_sha256)}</code>
                  <CopyArtifactButton value={design.artifacts.step_sha256} label="step" />
                </span>
              ) : null}
              {design.artifacts.native_sha256 ? (
                <span className="chat-artifact">
                  <span className="chat-artifact__label">
                    {design.artifacts.native_kind ?? 'native'}
                  </span>
                  <code>{shortId(design.artifacts.native_sha256)}</code>
                  <CopyArtifactButton value={design.artifacts.native_sha256} label="native" />
                </span>
              ) : null}
            </div>
          </div>

          <div className="chat-design__footer">
            <div className="chat-design__freecad">
              <OpenFreecadButton design={design} />
            </div>
            {onOpenSection ? (
              <Button
                size="sm"
                variant="ghost"
                leadingIcon={<ScanLine size={14} strokeWidth={1.5} />}
                onClick={() => onOpenSection(design.design_id)}
              >
                Section A–A
              </Button>
            ) : null}
          </div>
        </div>
      </Collapsible.Panel>
    </Collapsible.Root>
  );
}
