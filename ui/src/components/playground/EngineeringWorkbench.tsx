import { useEffect, useMemo, useState } from 'react';
import type { DesignResult, SectionResponse } from '../../api/types';
import { downloadText } from '../../lib/download';
import type { SectionPlane } from '../../lib/ids';
import { View3D } from '../result/View3D';
import { SectionView } from '../result/SectionView';
import { calculateStack, compareDesigns } from './engineering';
import { Experiment } from './Experiment';
import { SolidComparison } from './SolidComparison';
import { FitCheck } from './FitCheck';
import { FeatureInspector } from './FeatureInspector';
import { ManufacturingAnalysis } from './ManufacturingAnalysis';
import type { ManufacturingReview } from './ManufacturingAnalysis';
import type { FeatureMeasurement } from '../../api/design';
import type { FitReview } from './FitCheck';
import type { SolidComparison as SolidComparisonResult } from '../../api/design';
import type { StackTerm } from './engineering';
import '../../styles/result.css';
import './engineering-workbench.css';

type Tool = 'inspect' | 'measure' | 'section' | 'compare' | 'experiment' | 'fit' | 'tolerance' | 'manufacture';
const TOOLS: { id: Tool; label: string }[] = [
  { id: 'inspect', label: 'Inspect' }, { id: 'measure', label: 'Measure' }, { id: 'section', label: 'Section' },
  { id: 'compare', label: 'Compare' }, { id: 'experiment', label: 'Experiment' }, { id: 'fit', label: 'Fit' },
  { id: 'tolerance', label: 'Tolerance' }, { id: 'manufacture', label: 'Manufacturing' },
];
const blankTerm = (): StackTerm => ({ name: '', nominal: '', minus: '', plus: '', direction: 1 });
const numberText = (value: number | null): string => value === null || !Number.isFinite(value) ? 'Not reported' : String(Number(value.toPrecision(12)));
// Avoid rounding small tolerances to zero in the displayed result.
const stackText = (value: number): string => String(Number(value.toPrecision(12)));

export function EngineeringWorkbench({ designs, onClose, onOpenDesign }: {
  designs: readonly DesignResult[];
  onClose(): void;
  onOpenDesign(id: string): void;
}) {
  const [selectedId, setSelectedId] = useState(designs[0]?.design_id ?? '');
  const [compareId, setCompareId] = useState('');
  const [fitId, setFitId] = useState('');
  const [fitReview, setFitReview] = useState<FitReview | null>(null);
  const [featurePoint, setFeaturePoint] = useState<[number, number, number] | null>(null);
  const [featureResult, setFeatureResult] = useState<FeatureMeasurement | null>(null);
  const [manufacturingScreen, setManufacturingScreen] = useState<ManufacturingReview | null>(null);
  const [tool, setTool] = useState<Tool>('inspect');
  const [plane, setPlane] = useState<SectionPlane>('XZ');
  const [midplane, setMidplane] = useState(true);
  const [offset, setOffset] = useState(0);
  const [section, setSection] = useState<SectionResponse | null>(null);
  const [terms, setTerms] = useState<StackTerm[]>([blankTerm(), blankTerm()]);
  const [process, setProcess] = useState('');
  const [toolDiameter, setToolDiameter] = useState('');
  const [cornerRadius, setCornerRadius] = useState('');
  const [reviewNotes, setReviewNotes] = useState('');
  const [density, setDensity] = useState('');
  const [experiment, setExperiment] = useState<DesignResult | null>(null);
  const [solidComparison, setSolidComparison] = useState<SolidComparisonResult | null>(null);
  const design = designs.find((item) => item.design_id === selectedId) ?? null;
  useEffect(() => {
    if (!design && designs.length > 0) setSelectedId(designs[0]!.design_id);
  }, [design, designs]);
  const comparison = designs.find((item) => item.design_id === compareId) ?? null;
  const stack = useMemo(() => calculateStack(terms), [terms]);
  const densityValue = density.trim() === '' ? null : Number(density);
  const estimatedMass = design?.measured.volume_mm3 !== null && design?.measured.volume_mm3 !== undefined && densityValue !== null && Number.isFinite(densityValue) && densityValue > 0 ? design.measured.volume_mm3 * densityValue / 1000 : null;
  const rows = useMemo(() => design && comparison ? compareDesigns(comparison, design) : [], [design, comparison]);
  const diameter = toolDiameter.trim() === '' ? null : Number(toolDiameter);
  const radius = cornerRadius.trim() === '' ? null : Number(cornerRadius);
  const toolCheckValid = diameter !== null && radius !== null && Number.isFinite(diameter) && Number.isFinite(radius) && diameter > 0 && radius >= 0;
  const toolFits = toolCheckValid ? diameter / 2 <= radius : null;

  function updateTerm(index: number, patch: Partial<StackTerm>) {
    setTerms((current) => current.map((term, position) => position === index ? { ...term, ...patch } : term));
  }

  function exportReview() {
    if (!design) return;
    const report = {
      format: 'dawn-cad-inspection-v1', created_at: new Date().toISOString(),
      design: { id: design.design_id, label: design.label, provider: design.provider,
        provider_version: design.provider_version, measured_by: design.measured_by,
        step_sha256: design.artifacts.step_sha256, script_sha256: design.artifacts.script_sha256,
        measured: design.measured, checks: design.checks, fit: design.fit ?? null,
        material: design.material, tolerances: design.tolerances, warnings: design.warnings },
      comparison: comparison && comparison.design_id !== design.design_id ? { baseline_id: comparison.design_id, baseline_label: comparison.label, baseline_step_sha256: comparison.artifacts.step_sha256, baseline_measured_by: comparison.measured_by, rows, solid_comparison: solidComparison?.design_id === design.design_id && solidComparison.baseline_id === comparison.design_id ? solidComparison : null } : null,
      experiment: experiment ? { source_design_id: design.design_id, preview_design_id: experiment.design_id, preview_script: experiment.script, preview_script_sha256: experiment.artifacts.script_sha256, preview_step_sha256: experiment.artifacts.step_sha256, measured_by: experiment.measured_by, measured: experiment.measured, checks: experiment.checks, scalar_comparison: compareDesigns(design, experiment) } : null,
      static_fit: fitReview?.result.design_id === design.design_id && fitReview.result.baseline_id === fitId ? fitReview : null,
      feature_measurement: featureResult?.design_id === design.design_id ? featureResult : null,
      section: section?.design_id === design.design_id ? section : null,
      density_estimate: estimatedMass !== null && Number.isFinite(estimatedMass) ? { density_g_per_cm3: densityValue, volume_mm3: design.measured.volume_mm3, mass_g: estimatedMass } : null,
      linear_stack: stack ? { method: 'one-dimensional worst case, millimetres', terms, result: stack } : null,
      manufacturing_review: { process: process || null, notes: reviewNotes || null,
        geometry_screen: manufacturingScreen?.result.design_id === design.design_id ? manufacturingScreen : null,
        manual_corner_check: process === 'cnc-milling' && toolCheckValid ? { tool_diameter_mm: diameter, internal_corner_radius_mm: radius, tool_radius_within_corner: toolFits } : null },
      limitations: ['Solid comparisons use stored coordinates; difference overlays are tessellated for display.', 'Feature selection starts from an approximate display-mesh point; measurements are from the nearest B-rep features.', 'Manufacturing screening covers bounding dimensions and cylindrical faces only, without recognizing internal versus external faces or checking tool access.', 'The manual corner check uses user-entered values.', 'This report does not constitute an approval.'],
    };
    downloadText(JSON.stringify(report, null, 2), `dawn-inspection-${design.design_id.slice(0, 8)}.json`, 'application/json');
  }

  if (!design) return <div className="screen engineering-workbench"><header className="screen__header"><h1 className="screen__title">Engineering workbench</h1><button type="button" className="btn btn--secondary btn--sm" onClick={onClose}>Back to primitives</button></header><p className="engineering-empty">No saved designs are loaded in this session. Build a design in chat, then open it here.</p></div>;

  return <div className="screen engineering-workbench">
    <header className="screen__header engineering-header">
      <div className="screen__heading"><h1 className="screen__title">Engineering workbench</h1><p className="screen__subline">Inspect a saved design and explore calculations.</p></div>
      <button type="button" className="btn btn--secondary btn--sm" onClick={exportReview}>Export review</button>
      <button type="button" className="btn btn--ghost btn--sm" onClick={onClose}>Primitives and STEP</button>
    </header>
    <div className="engineering-source">
      <label htmlFor="engineering-design">Design</label>
      <select id="engineering-design" className="engineering-select" value={design.design_id} onChange={(event) => { setSelectedId(event.target.value); setFeaturePoint(null); setFeatureResult(null); setSection(null); setCompareId(''); setFitId(''); setTerms([blankTerm(), blankTerm()]); setProcess(''); setToolDiameter(''); setCornerRadius(''); setReviewNotes(''); setDensity(''); }}>
        {designs.map((item) => <option key={item.design_id} value={item.design_id}>{item.label} ({item.design_id.slice(0, 8)})</option>)}
      </select>
      <button type="button" className="btn btn--ghost btn--sm" onClick={() => onOpenDesign(design.design_id)}>Open in chat</button>
    </div>
    <div className="engineering-body">
      <div className="engineering-view" aria-label="Design viewport"><View3D key={experiment?.design_id ?? design.design_id} design={experiment ?? design} onFeaturePick={tool === 'measure' ? setFeaturePoint : undefined} differenceMeshes={tool === 'compare' && solidComparison?.design_id === design.design_id && solidComparison.baseline_id === compareId ? solidComparison.difference_meshes : null} /></div>
      <aside className="engineering-tools" aria-label="Engineering tools">
        <nav className="engineering-tabs" aria-label="Engineering tools">
          {TOOLS.map((item) => <button key={item.id} type="button" aria-pressed={tool === item.id} onClick={() => setTool(item.id)}>{item.label}</button>)}
        </nav>
        <div className="engineering-content">
          {tool === 'inspect' && <section><h2>Design facts</h2><dl className="engineering-facts">
            <div><dt>Design ID</dt><dd className="mono">{design.design_id}</dd></div>
            <div><dt>Measured by</dt><dd>{design.measured_by}{design.provider_version ? ` ${design.provider_version}` : ''}</dd></div>
            <div><dt>Solid validity</dt><dd>{design.measured.valid === null ? 'Not reported' : design.measured.valid ? 'Valid' : 'Invalid'}</dd></div>
            <div><dt>Solids</dt><dd>{numberText(design.measured.solid_count)}</dd></div>
            <div><dt>Volume</dt><dd>{numberText(design.measured.volume_mm3)}{design.measured.volume_mm3 === null ? '' : ' mm³'}</dd></div>
            <div><dt>Surface area</dt><dd>{numberText(design.measured.surface_area_mm2)}{design.measured.surface_area_mm2 === null ? '' : ' mm²'}</dd></div>
            <div><dt>Size (X × Y × Z)</dt><dd>{design.measured.size_mm ? `${design.measured.size_mm.map((value) => numberText(value)).join(' × ')} mm` : 'Not reported'}</dd></div>
            <div><dt>Centroid (X, Y, Z)</dt><dd>{design.measured.centroid_mm ? `${design.measured.centroid_mm.map((value) => numberText(value)).join(', ')} mm` : 'Not reported'}</dd></div>
            <div><dt>Material</dt><dd>{design.material ?? 'Not specified'}</dd></div>
            <div><dt>Mass</dt><dd>{numberText(design.measured.mass_g)}{design.measured.mass_g === null ? '' : ' g'}</dd></div>
            <div><dt>STEP digest</dt><dd className="mono">{design.artifacts.step_sha256 ?? 'Not available'}</dd></div>
          </dl><label>Estimate mass using density (g/cm³)<input inputMode="decimal" value={density} onChange={(event) => setDensity(event.target.value)} /></label>
          {estimatedMass !== null && Number.isFinite(estimatedMass) ? <p>Estimated mass: {stackText(estimatedMass)} g, using the entered density and reported volume.</p> : density !== '' ? <p className="engineering-note">Enter a positive, finite density; a reported volume is required.</p> : null}
          <p className="engineering-note">The viewport’s point measurement uses the display mesh; it is not an exact solid measurement. Sections use the saved STEP geometry.</p>
          {design.view.parts?.names.length ? <><h3>Components</h3><ul>{design.view.parts.names.map((name, index) => <li key={`${name}-${index}`}>{name}</li>)}</ul></> : null}
          {design.warnings.length > 0 && <ul>{design.warnings.map((warning, i) => <li key={i}>{warning}</li>)}</ul>}</section>}
          {tool === 'section' && <section className="engineering-section"><h2>Section</h2><SectionView key={design.design_id} design={design} plane={plane} onPlaneChange={(value) => { setPlane(value); setSection(null); }} midplane={midplane} onMidplaneChange={(value) => { setMidplane(value); setSection(null); }} offsetMm={offset} onOffsetChange={(value) => { setOffset(value); setSection(null); }} onResolved={setSection} /></section>}
          {tool === 'measure' && <FeatureInspector key={design.design_id} designId={design.design_id} point={featurePoint} onPoint={setFeaturePoint} onResult={setFeatureResult} />}
          {tool === 'experiment' && <Experiment key={design.design_id} design={design} onPreview={setExperiment} />}
          {tool === 'compare' && <section><h2>Compare designs</h2><label htmlFor="engineering-baseline">Baseline</label><select id="engineering-baseline" className="engineering-select" value={compareId} onChange={(event) => setCompareId(event.target.value)}><option value="">Choose a baseline</option>{designs.filter((item) => item.design_id !== design.design_id).map((item) => <option value={item.design_id} key={item.design_id}>{item.label} ({item.design_id.slice(0, 8)})</option>)}</select>
            {comparison && comparison.design_id !== design.design_id ? <><p className="engineering-note">Baseline → {design.label}. Reported properties are compared below; run the solid comparison to show differences in the viewport.</p><div className="engineering-table-wrap"><table><thead><tr><th>Property</th><th>Baseline</th><th>Current</th><th>Change</th></tr></thead><tbody>{rows.map((row) => <tr key={row.label}><th>{row.label}{row.unit ? ` (${row.unit})` : ''}</th><td>{numberText(row.before)}</td><td>{numberText(row.after)}</td><td>{row.before === null || row.after === null ? 'Not reported' : numberText(row.after - row.before)}</td></tr>)}</tbody></table></div><SolidComparison key={`${design.design_id}-${comparison.design_id}`} designId={design.design_id} baselineId={comparison.design_id} onResult={setSolidComparison} /></> : <p className="engineering-note">Choose another loaded design to compare reported measurements.</p>}</section>}
          {tool === 'fit' && <section><h2>Static fit</h2><label htmlFor="engineering-fit-other">Other design</label><select id="engineering-fit-other" className="engineering-select" value={fitId} onChange={(event) => { setFitId(event.target.value); setFitReview(null); }}><option value="">Choose another design</option>{designs.filter((item) => item.design_id !== design.design_id).map((item) => <option value={item.design_id} key={item.design_id}>{item.label} ({item.design_id.slice(0, 8)})</option>)}</select>{fitId && fitId !== design.design_id && <FitCheck key={`${design.design_id}-${fitId}`} designId={design.design_id} otherId={fitId} onReview={setFitReview} />}<h3>Reported build findings</h3>{design.fit === undefined ? <p>No fit results were reported for this design.</p> : design.fit.length === 0 ? <p>No fit findings were reported. This does not establish clearance, motion, or tolerance compliance.</p> : <ul>{design.fit.map((finding, index) => <li key={index}><strong>{finding.parts.join(' / ')}</strong><p>{finding.message}</p></li>)}</ul>}<p className="engineering-note">Build findings above are separate from the static check.</p></section>}
          {tool === 'tolerance' && <section><h2>Linear tolerance stack</h2><p className="engineering-note">Worksheet inputs are temporary; export the review to keep them. One-dimensional worst case in mm. Enter nominal values and positive minus/plus magnitudes; reverse a term to subtract it. Results are not a GD&amp;T analysis.</p>
            <div className="engineering-stack">{terms.map((term, index) => <fieldset key={index}><legend>Term {index + 1}</legend><label>Name<input value={term.name} onChange={(event) => updateTerm(index, { name: event.target.value })} /></label><label>Direction<select value={term.direction} onChange={(event) => updateTerm(index, { direction: event.target.value === '-1' ? -1 : 1 })}><option value="1">Add</option><option value="-1">Subtract</option></select></label>{(['nominal', 'minus', 'plus'] as const).map((key) => <label key={key}>{key === 'nominal' ? 'Nominal' : key === 'minus' ? 'Minus' : 'Plus'}<input inputMode="decimal" value={term[key]} onChange={(event) => updateTerm(index, { [key]: event.target.value })} /></label>)}<button type="button" onClick={() => setTerms((current) => current.filter((_, i) => i !== index))}>Remove term</button></fieldset>)}</div>
            <button type="button" className="btn btn--secondary btn--sm" onClick={() => setTerms((current) => [...current, blankTerm()])}>Add term</button>
            {stack ? <dl className="engineering-facts engineering-result"><div><dt>Nominal</dt><dd>{stackText(stack.nominal)} mm</dd></div><div><dt>Minimum</dt><dd>{stackText(stack.minimum)} mm</dd></div><div><dt>Maximum</dt><dd>{stackText(stack.maximum)} mm</dd></div></dl> : <p className="engineering-note">Enter finite values for every term; tolerances must be zero or greater.</p>}
          </section>}
          {tool === 'manufacture' && <section><h2>Manufacturing review</h2><p className="engineering-note">Notes are temporary; export the review to keep them. Record the intended process and review notes.</p><label htmlFor="engineering-process">Process</label><select id="engineering-process" className="engineering-select" value={process} onChange={(event) => setProcess(event.target.value)}><option value="">Not selected</option><option value="cnc-milling">CNC milling</option><option value="turning">Turning</option><option value="sheet-metal">Sheet metal</option><option value="additive">Additive manufacturing</option><option value="other">Other</option></select>
            <ManufacturingAnalysis key={design.design_id} designId={design.design_id} onReview={setManufacturingScreen} />
            {process === 'cnc-milling' && <div className="engineering-manual"><h3>Manual corner check</h3><p className="engineering-note">This calculation uses your entries; it does not identify corners or account for tool access and deflection.</p><label>Tool diameter (mm)<input inputMode="decimal" value={toolDiameter} onChange={(event) => setToolDiameter(event.target.value)} /></label><label>Internal corner radius (mm)<input inputMode="decimal" value={cornerRadius} onChange={(event) => setCornerRadius(event.target.value)} /></label>{toolFits !== null && <p role="status">{toolFits ? 'The entered tool radius fits the entered corner radius.' : 'The entered tool radius exceeds the entered corner radius.'}</p>}</div>}
            <label htmlFor="engineering-notes">Review notes</label><textarea id="engineering-notes" rows={4} value={reviewNotes} onChange={(event) => setReviewNotes(event.target.value)} />
          </section>}
        </div>
      </aside>
    </div>
  </div>;
}
