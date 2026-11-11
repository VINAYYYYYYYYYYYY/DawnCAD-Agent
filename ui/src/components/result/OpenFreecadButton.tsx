import { useEffect, useId, useState } from 'react';

import { freecadGuiAvailable, openInFreecad } from '../../api/design';
import type { DesignResult } from '../../api/types';
import { Button } from '../shared/Button';
import { toastError, toastSuccess } from '../shared/Toast';

/** Open an editable copy of the stored FreeCAD document. */
export function OpenFreecadButton({ design }: { design: DesignResult }) {
  const hasDocument = design.artifacts.native_kind?.toLowerCase() === 'fcstd' && Boolean(design.artifacts.native_sha256);
  const [available, setAvailable] = useState<boolean | null>(null);
  const [opening, setOpening] = useState(false);
  const reasonId = useId();
  useEffect(() => {
    let active = true;
    setAvailable(null);
    if (hasDocument) {
      void freecadGuiAvailable(design.design_id).then(
        (value) => { if (active) setAvailable(value); },
        () => { if (active) setAvailable(false); },
      );
    }
    return () => { active = false; };
  }, [design.design_id, hasDocument]);
  const reason = !hasDocument ? 'This design has no FCStd artifact.' : available === null
    ? 'Checking FreeCAD GUI availability.' : !available ? 'FreeCAD GUI is unavailable on the backend.' : undefined;
  const open = async () => {
    setOpening(true);
    try {
      await openInFreecad(design.design_id);
      toastSuccess('FreeCAD launched');
    } catch (error) {
      toastError(`Could not open FreeCAD: ${error instanceof Error ? error.message : String(error)}`);
    } finally { setOpening(false); }
  };
  return <span title={reason}><Button size="sm" disabled={Boolean(reason)} loading={opening} onClick={() => void open()} aria-describedby={reason ? reasonId : undefined}>Open in FreeCAD</Button>{reason ? <span id={reasonId} className="result-files__note">{reason}</span> : null}</span>;
}
