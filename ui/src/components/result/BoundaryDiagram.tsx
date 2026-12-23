/**
 * Interactive isometric bounding-box boundary-condition schematic.
 *
 * Gives engineers instant visual intuition for which face is fixed / held at
 * ambient temperature, which face carries the load / heat flux, and which
 * direction the vector acts — updating live as inputs change.
 */

import type { AnalysisType, BoundaryFace } from '../../api/analysis';
import { EM_DASH } from '../../lib/format';

export interface BoundaryDiagramProps {
  analysisType: AnalysisType;
  fixedFace: BoundaryFace;
  loadFace: BoundaryFace;
  loadDirection: [number, number, number];
  sizeMm?: [number, number, number] | null | undefined;
  fixedLabel?: string | undefined;
  loadLabel?: string | undefined;
}

type Pt = readonly [number, number];

// Isometric projection of a centered unit box [-1,1]^3 into a 240x132 viewBox
function iso(x: number, y: number, z: number): Pt {
  const sx = 120 + (x - y) * 34;
  const sy = 68 + (x + y) * 18 - z * 30;
  return [sx, sy];
}

function poly(points: readonly Pt[]): string {
  return points.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
}

const FACE_QUADS: Record<BoundaryFace, readonly [number, number, number][]> = {
  min_z: [[-1, -1, -1], [1, -1, -1], [1, 1, -1], [-1, 1, -1]],
  max_z: [[-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1]],
  min_x: [[-1, -1, -1], [-1, 1, -1], [-1, 1, 1], [-1, -1, 1]],
  max_x: [[1, -1, -1], [1, 1, -1], [1, 1, 1], [1, -1, 1]],
  min_y: [[-1, -1, -1], [1, -1, -1], [1, -1, 1], [-1, -1, 1]],
  max_y: [[-1, 1, -1], [1, 1, -1], [1, 1, 1], [-1, 1, 1]],
};

const FACE_CENTERS: Record<BoundaryFace, readonly [number, number, number]> = {
  min_z: [0, 0, -1],
  max_z: [0, 0, 1],
  min_x: [-1, 0, 0],
  max_x: [1, 0, 0],
  min_y: [0, -1, 0],
  max_y: [0, 1, 0],
};

// Painter's order: back faces first, front faces on top
const DRAW_ORDER: readonly BoundaryFace[] = [
  'min_z',
  'min_x',
  'min_y',
  'max_x',
  'max_y',
  'max_z',
];

const FACE_SHORT_LABEL: Record<BoundaryFace, string> = {
  min_z: 'Bottom (-Z)',
  max_z: 'Top (+Z)',
  min_x: 'Left (-X)',
  max_x: 'Right (+X)',
  min_y: 'Front (-Y)',
  max_y: 'Back (+Y)',
};

function formatSize(sizeMm: [number, number, number] | null | undefined): string {
  if (!sizeMm) return EM_DASH;
  return `${sizeMm[0].toFixed(0)} × ${sizeMm[1].toFixed(0)} × ${sizeMm[2].toFixed(0)} mm`;
}

export function BoundaryDiagram({
  analysisType,
  fixedFace,
  loadFace,
  loadDirection,
  sizeMm,
  fixedLabel,
  loadLabel,
}: BoundaryDiagramProps) {
  const showLoad = analysisType !== 'modal';
  const [cx, cy, cz] = FACE_CENTERS[loadFace];
  const [dx, dy, dz] = loadDirection;
  const start = iso(cx - dx * 0.65, cy - dy * 0.65, cz - dz * 0.65);
  const end = iso(cx + dx * 0.25, cy + dy * 0.25, cz + dz * 0.25);

  const fixedCaption =
    fixedLabel ??
    `${analysisType === 'thermal' ? 'Heat sink' : 'Fixed'}: ${FACE_SHORT_LABEL[fixedFace]}`;
  const loadCaption =
    loadLabel ??
    (analysisType === 'thermal'
      ? `Heat in: ${FACE_SHORT_LABEL[loadFace]}`
      : analysisType === 'modal'
        ? 'Free vibration modes'
        : `Load: ${FACE_SHORT_LABEL[loadFace]}`);

  return (
    <div className="analysis-schematic" aria-label="Boundary condition preview">
      <svg viewBox="0 0 240 132" className="analysis-schematic__svg" role="img" aria-hidden="true">
        <defs>
          <marker
            id="dawn-force-arrow"
            viewBox="0 0 10 10"
            refX="7"
            refY="5"
            markerWidth="6"
            markerHeight="6"
            orient="auto-start-reverse"
          >
            <path d="M 1 1 L 9 5 L 1 9 z" className="analysis-schematic__arrowhead" />
          </marker>
        </defs>

        {/* Subtle isometric grid axes */}
        <g className="analysis-schematic__axes">
          <line x1={iso(-1.35, -1, -1)[0]} y1={iso(-1.35, -1, -1)[1]} x2={iso(1.35, -1, -1)[0]} y2={iso(1.35, -1, -1)[1]} />
          <line x1={iso(-1, -1.35, -1)[0]} y1={iso(-1, -1.35, -1)[1]} x2={iso(-1, 1.35, -1)[0]} y2={iso(-1, 1.35, -1)[1]} />
          <text x={iso(1.5, -1, -1)[0]} y={iso(1.5, -1, -1)[1] + 3}>+X</text>
          <text x={iso(-1, 1.5, -1)[0]} y={iso(-1, 1.5, -1)[1] + 3}>+Y</text>
          <text x={iso(-1, -1, 1.45)[0]} y={iso(-1, -1, 1.45)[1]}>+Z</text>
        </g>

        {/* Box faces in painter's order */}
        {DRAW_ORDER.map((face) => {
          const pts = FACE_QUADS[face].map(([x, y, z]) => iso(x, y, z));
          const isFixed = face === fixedFace;
          const isLoad = showLoad && face === loadFace;
          const role = isFixed ? 'fixed' : isLoad ? 'load' : 'neutral';
          return (
            <polygon
              key={face}
              points={poly(pts)}
              className={`analysis-schematic__face analysis-schematic__face--${role}`}
            />
          );
        })}

        {/* Force / heat flux vector */}
        {showLoad ? (
          analysisType === 'thermal' ? (
            <g className="analysis-schematic__heat">
              {([-10, 0, 10] as const).map((offset) => {
                const [px, py] = iso(cx, cy, cz);
                return (
                  <path
                    key={offset}
                    d={`M ${(px + offset).toFixed(1)} ${(py - 22).toFixed(1)} q 3 5 0 10 q -3 5 0 10`}
                    markerEnd="url(#dawn-force-arrow)"
                  />
                );
              })}
            </g>
          ) : (
            <line
              x1={start[0]}
              y1={start[1]}
              x2={end[0]}
              y2={end[1]}
              className="analysis-schematic__vector"
              markerEnd="url(#dawn-force-arrow)"
            />
          )
        ) : (
          <path
            d="M 164 46 q 8 -10 16 0 t 16 0"
            className="analysis-schematic__wave"
          />
        )}
      </svg>

      <div className="analysis-schematic__legend">
        <div className="analysis-schematic__item">
          <span className="analysis-schematic__swatch analysis-schematic__swatch--fixed" />
          <span>{fixedCaption}</span>
        </div>
        <div className="analysis-schematic__item">
          <span className="analysis-schematic__swatch analysis-schematic__swatch--load" />
          <span>{loadCaption}</span>
        </div>
        <div className="analysis-schematic__size mono-small">{formatSize(sizeMm)}</div>
      </div>
    </div>
  );
}
