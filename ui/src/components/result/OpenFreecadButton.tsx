import { useEffect, useId, useState } from 'react';

import { freecadGuiAvailable, openInFreecad } from '../../api/design';
import type { DesignResult } from '../../api/types';
import { Button } from '../shared/Button';
import { pushToast, toastSuccess } from '../shared/Toast';

/** Open an editable copy of the stored FreeCAD document. */
export function OpenFreecadButton({ design }: { design: DesignResult }) {
  const hasDocument = design.artifacts.native_kind?.toLowerCase() === 'fcstd' && Boolean(design.artifacts.native_sha256);
  const hasScript = Boolean(design.artifacts.script_sha256);
  const [available, setAvailable] = useState<boolean | null>(null);
  const [opening, setOpening] = useState(false);
  const reasonId = useId();
  useEffect(() => {
    let active = true;
    setAvailable(null);
    if (hasDocument || hasScript) {
      void freecadGuiAvailable(design.design_id).then(
        (value) => { if (active) setAvailable(value); },
        () => { if (active) setAvailable(false); },
      );
    }
    return () => { active = false; };
  }, [design.design_id, hasDocument, hasScript]);
  const reason = !hasDocument ? 'This design has no FCStd artifact.' : available === null
    ? 'Checking FreeCAD GUI availability.' : !available ? 'FreeCAD GUI is unavailable on the backend.' : undefined;
  const open = async (mode: 'open' | 'live') => {
    setOpening(true);
    try {
      await openInFreecad(design.design_id, mode);
      toastSuccess('FreeCAD launched');
    } catch (error) {
      pushToast({ title: 'Could not open FreeCAD', detail: error instanceof Error ? error.message : String(error), tone: 'error', action: { label: 'Retry', onClick: () => void open(mode) } });
    } finally { setOpening(false); }
  };
  return <span title={reason}><Button size="sm" disabled={Boolean(reason)} loading={opening} onClick={() => void open('open')} aria-describedby={reason ? reasonId : undefined}>{opening ? 'Opening in FreeCAD…' : 'Open in FreeCAD'}</Button><Button size="sm" disabled={!hasScript || available !== true} loading={opening} onClick={() => void open('live')} title={!hasScript ? "This design has no stored script." : available !== true ? "FreeCAD GUI is unavailable or being checked." : undefined}>Build live in FreeCAD</Button>{reason ? <span id={reasonId} className="result-files__note">{reason}</span> : null}</span>;
}
