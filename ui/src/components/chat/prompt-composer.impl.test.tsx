import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useState } from 'react';

import { usePreferences } from '../../state/preferences';
import { fetchReferenceImageBlob, searchReferenceImages } from '../../api/referenceImages';
import { traceImageFile } from '../../lib/silhouetteTracer';
import { PromptComposer } from './PromptComposer';
import {
  COMPOSER_PROPS,
  DESIGN_ID,
  makeCad,
  makeModel,
  makeProvider,
} from './chatTestFixtures';

vi.mock('../../api/referenceImages', () => ({
  searchReferenceImages: vi.fn(),
  fetchReferenceImageBlob: vi.fn(),
}));

vi.mock('../../lib/silhouetteTracer', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/silhouetteTracer')>();
  return { ...actual, traceImageFile: vi.fn() };
});

beforeEach(() => {
  vi.clearAllMocks();
});

describe('PromptComposer', () => {
  it('walks back and forward through earlier prompts with the arrows', async () => {
    function Harness() {
      const [draft, setDraft] = useState('half typed');
      return <PromptComposer {...COMPOSER_PROPS} draft={draft} onDraftChange={setDraft} history={['first prompt', 'second prompt']} />;
    }
    render(<Harness />);
    const box = screen.getByLabelText('Message Dawn CAD') as HTMLTextAreaElement;
    box.setSelectionRange(0, 0);
    fireEvent.keyDown(box, { key: 'ArrowUp' });
    expect(box.value).toBe('second prompt');
    box.setSelectionRange(0, 0);
    fireEvent.keyDown(box, { key: 'ArrowUp' });
    expect(box.value).toBe('first prompt');
    box.setSelectionRange(0, 0);
    fireEvent.keyDown(box, { key: 'ArrowUp' });
    expect(box.value).toBe('first prompt');
    box.setSelectionRange(box.value.length, box.value.length);
    fireEvent.keyDown(box, { key: 'ArrowDown' });
    expect(box.value).toBe('second prompt');
    box.setSelectionRange(box.value.length, box.value.length);
    fireEvent.keyDown(box, { key: 'ArrowDown' });
    expect(box.value).toBe('half typed');
  });
  it('leaves the up arrow to move the caret inside a multi-line draft', () => {
    function Harness() {
      const [draft, setDraft] = useState('line one\nline two');
      return <PromptComposer {...COMPOSER_PROPS} draft={draft} onDraftChange={setDraft} history={['earlier']} />;
    }
    render(<Harness />);
    const box = screen.getByLabelText('Message Dawn CAD') as HTMLTextAreaElement;
    box.setSelectionRange(box.value.length, box.value.length);
    fireEvent.keyDown(box, { key: 'ArrowUp' });
    expect(box.value).toBe('line one\nline two');
  });
  it('shows selectable parts in revise mode', async () => {
    const onTogglePart = vi.fn();
    render(<PromptComposer {...COMPOSER_PROPS} revise={{ designId: DESIGN_ID, label: 'Assembly' }} reviseParts={['base', 'nut']} selectedParts={['base']} onTogglePart={onTogglePart} />);
    expect(screen.getByRole('button', { name: 'base' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'nut' })).toHaveAttribute('aria-pressed', 'false');
    await userEvent.click(screen.getByRole('button', { name: 'nut' }));
    expect(onTogglePart).toHaveBeenCalledWith('nut');
  });
  it('keeps reasoning in the model menu and hides it for unsupported providers', async () => {
    usePreferences.getState().reset();
    const provider = makeProvider({ id: 'openai', reasoning_supported: true });
    const { rerender } = render(<PromptComposer {...COMPOSER_PROPS} providers={[provider]} providerId="openai" />);
    await userEvent.click(screen.getByRole('button', { name: /^Model:/ }));
    await userEvent.click(screen.getByRole('radio', { name: 'High' }));
    expect(usePreferences.getState().reasoningEffort).toBe('high');
    rerender(<PromptComposer {...COMPOSER_PROPS} providers={[{ ...provider, reasoning_supported: false }]} providerId="openai" />);
    expect(screen.queryByRole('group', { name: 'Reasoning effort' })).not.toBeInTheDocument();
    usePreferences.getState().reset();
  });

  it('renders the composer, the no-CAD attention state and the shared-context help', () => {
    render(<PromptComposer {...COMPOSER_PROPS} />);

    expect(screen.getByPlaceholderText('Ask Dawn CAD to design or explain…')).toBeInTheDocument();
    expect(screen.getByText('CAD: none')).toBeInTheDocument();
    expect(
      screen.getByText(
        'When a remote provider is selected, recent completed turns in this chat are shared with it alongside the current message; other conversations are not included.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send message' })).toBeDisabled();
    expect(screen.getByText('0 / 32,768')).toHaveClass('visually-hidden');
  });

  it('sends on Enter, leaves Shift+Enter to the textarea and ignores IME Enter', () => {
    const onSend = vi.fn();
    render(<PromptComposer {...COMPOSER_PROPS} draft="size a bracket" onSend={onSend} />);
    const textarea = screen.getByRole('textbox', { name: 'Message Dawn CAD' });

    fireEvent.keyDown(textarea, { key: 'Enter', shiftKey: true });
    expect(onSend).not.toHaveBeenCalled();

    const composing = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    Object.defineProperty(composing, 'isComposing', { value: true });
    textarea.dispatchEvent(composing);
    expect(onSend).not.toHaveBeenCalled();

    fireEvent.keyDown(textarea, { key: 'Enter' });
    expect(onSend).toHaveBeenCalledTimes(1);
  });

  it('sends with Mod+Enter from anywhere in the composer toolbar', () => {
    const onSend = vi.fn();
    render(<PromptComposer {...COMPOSER_PROPS} draft="size a bracket" onSend={onSend} />);
    fireEvent.keyDown(screen.getByRole('button', { name: 'Send message' }), {
      key: 'Enter',
      ctrlKey: true,
    });
    expect(onSend).toHaveBeenCalledTimes(1);
  });

  it('shows the counter near the limit, blocks over it and explains why', () => {
    const { rerender } = render(
      <PromptComposer {...COMPOSER_PROPS} draft={'x'.repeat(32_472)} />,
    );
    expect(screen.getByText('32,472 / 32,768')).toHaveClass('chat-counter');

    rerender(<PromptComposer {...COMPOSER_PROPS} draft={'x'.repeat(32_769)} />);
    expect(screen.getByText(/32,769 \/ 32,768 · too long/)).toHaveClass('chat-counter');
    expect(screen.getByText(/1 character over the 32,768 limit/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send message' })).toBeDisabled();
  });

  it('opens the provider popover, filters models and fires the catalogue actions', async () => {
    const user = userEvent.setup();
    const onProviderChange = vi.fn();
    const onModelChange = vi.fn();
    const onReloadModels = vi.fn();
    const onConsentChange = vi.fn();
    render(
      <PromptComposer
        {...COMPOSER_PROPS}
        providers={[
          makeProvider(),
          makeProvider({
            id: 'openrouter',
            name: 'OpenRouter',
            kind: 'api_key',
            configured: true,
            available: null,
            source: null,
            key_env: 'OPENROUTER_API_KEY',
            notes: 'Remote API key.',
          }),
        ]}
        models={[
          makeModel(),
          makeModel({ id: 'haiku', name: 'Haiku', free: true }),
        ]}
        consentRequired
        onProviderChange={onProviderChange}
        onModelChange={onModelChange}
        onReloadModels={onReloadModels}
        onConsentChange={onConsentChange}
      />,
    );

    await user.click(
      screen.getByRole('button', { name: 'Model: Anthropic · claude-sonnet-4-5' }),
    );
    const dialog = screen.getByRole('dialog', { name: 'Provider and model' });
    expect(within(dialog).getByRole('radio', { name: /Anthropic/ })).toBeChecked();
    expect(within(dialog).getByRole('radio', { name: /OpenRouter/ })).not.toBeDisabled();

    await user.click(within(dialog).getByRole('radio', { name: /OpenRouter/ }));
    expect(onProviderChange).toHaveBeenCalledWith('openrouter');

    const freeOnly = within(dialog).getByRole('checkbox', { name: 'Free only' });
    await user.click(freeOnly);
    expect(within(dialog).getByRole('option', { name: /Haiku/ })).toBeInTheDocument();
    expect(within(dialog).queryByRole('option', { name: /^Claude Sonnet/ })).toBeNull();

    await user.click(within(dialog).getByRole('button', { name: 'Reload models' }));
    expect(onReloadModels).toHaveBeenCalledTimes(1);

    await user.click(within(dialog).getByRole('option', { name: /Haiku/ }));
    expect(onModelChange).toHaveBeenCalledWith('haiku');

    const consent = within(dialog).getByRole('checkbox', {
      name: /Allow Anthropic to receive this message and recent conversation context/,
    });
    await user.click(consent);
    expect(onConsentChange).toHaveBeenCalledWith(true);
  });

  it('requires consent for a remote provider and reports the missing decision', () => {
    render(
      <PromptComposer
        {...COMPOSER_PROPS}
        draft="Explain a chamfer."
        consentRequired
        consentGranted={false}
      />,
    );
    expect(screen.getByRole('checkbox', { name: /Allow Anthropic/ })).not.toBeChecked();
    expect(screen.getByText('Allow sharing with Anthropic before sending.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send message' })).toBeDisabled();
  });

  it('keeps granted consent out of the composer and lets the user change it in the model menu', async () => {
    const user = userEvent.setup();
    const onConsentChange = vi.fn();
    render(
      <PromptComposer {...COMPOSER_PROPS} draft="Explain a chamfer." consentRequired consentGranted onConsentChange={onConsentChange} />,
    );
    expect(screen.queryByText(/Sharing this message and recent context/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Revoke' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /^Model:/ }));
    const consent = screen.getByRole('checkbox', { name: /Allow Anthropic to receive this message/ });
    expect(consent).toBeChecked();
    await user.click(consent);
    expect(onConsentChange).toHaveBeenCalledWith(false);
  });

  it('starts the CAD target at none and selects a reported provider only on request', async () => {
    const user = userEvent.setup();
    const onCadProviderChange = vi.fn();
    render(
      <PromptComposer
        {...COMPOSER_PROPS}
        cadProviders={[
          makeCad(),
          makeCad({
            id: 'opencascade',
            name: 'OpenCascade',
            available: false,
            version: null,
            reason: 'The opt-in shared library is missing.',
            mode: 'opt-in',
          }),
        ]}
        onCadProviderChange={onCadProviderChange}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'CAD tool: none' }));
    const dialog = screen.getByRole('dialog', { name: 'CAD tool' });
    expect(within(dialog).getByRole('radio', { name: /No CAD tool/ })).toBeChecked();
    expect(within(dialog).getByRole('radio', { name: /FreeCAD/ })).not.toBeChecked();
    expect(within(dialog).getByRole('radio', { name: /OpenCascade/ })).toBeDisabled();
    expect(within(dialog).getByText('The opt-in shared library is missing.')).toBeInTheDocument();

    await user.click(within(dialog).getByRole('radio', { name: /FreeCAD/ }));
    expect(onCadProviderChange).toHaveBeenCalledWith('freecad');
  });

  it('shows the revise chip, focus validation and clear action', async () => {
    const user = userEvent.setup();
    const onClearRevise = vi.fn();
    const onReviseFocusChange = vi.fn();
    render(
      <PromptComposer
        {...COMPOSER_PROPS}
        revise={{ designId: DESIGN_ID, label: 'L-bracket 03' }}
        reviseFocus="the upright junction"
        onClearRevise={onClearRevise}
        onReviseFocusChange={onReviseFocusChange}
      />,
    );

    expect(screen.getByText(/Revising/)).toBeInTheDocument();
    expect(screen.getByText(DESIGN_ID.slice(0, 8))).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Stop revising L-bracket 03' }));
    expect(onClearRevise).toHaveBeenCalledTimes(1);

    const focus = screen.getByRole('textbox', { name: 'What should change? (optional)' });
    fireEvent.change(focus, { target: { value: 'a\tb' } });
    expect(onReviseFocusChange).not.toHaveBeenCalled();
    expect(screen.getByText('The focus cannot contain tabs or control characters.')).toBeInTheDocument();

    fireEvent.change(focus, { target: { value: 'the base' } });
    expect(onReviseFocusChange).toHaveBeenCalledWith('the base');
  });

  it('shows Stop but no second working indicator while a turn is in flight', async () => {
    const user = userEvent.setup();
    const onStop = vi.fn();
    render(<PromptComposer {...COMPOSER_PROPS} sending elapsedMs={42_000} onStop={onStop} />);
    expect(screen.getByRole('button', { name: 'Stop' })).toBeInTheDocument();
    // The thread's working row is the one progress indicator; the composer has none.
    expect(screen.queryByText(/Working…/)).toBeNull();
    expect(document.querySelector('.chat-composer__working')).toBeNull();
    expect(screen.getByRole('textbox', { name: 'Message Dawn CAD' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Stop' }));
    expect(onStop).toHaveBeenCalledTimes(1);
  });

  it('opens the CAD picker when the empty-state Choose action requests it', () => {
    const { rerender } = render(<PromptComposer {...COMPOSER_PROPS} cadPickerOpenToken={0} />);
    expect(screen.queryByRole('dialog', { name: 'CAD tool' })).toBeNull();
    rerender(<PromptComposer {...COMPOSER_PROPS} cadPickerOpenToken={1} />);
    expect(screen.getByRole('dialog', { name: 'CAD tool' })).toBeInTheDocument();
  });

  it('explains a missing key instead of silently disabling Send', () => {
    render(
      <PromptComposer
        {...COMPOSER_PROPS}
        draft="Explain a fillet."
        providers={[
          makeProvider({
            configured: false,
            source: null,
            reason: null,
          }),
        ]}
      />,
    );
    expect(screen.getByRole('button', { name: 'Send message' })).toBeDisabled();
    expect(screen.getByText(/No API key is configured for Anthropic/)).toBeInTheDocument();
  });

  it('shows the Reference STEP chip with measured dimensions and clears it', async () => {
    const user = userEvent.setup();
    const onClearReferenceStep = vi.fn();
    render(
      <PromptComposer
        {...COMPOSER_PROPS}
        referenceStep={{
          filename: 'nema17-motor.step',
          min_mm: [-21, -21, 0],
          max_mm: [21, 21, 48],
          size_mm: [42, 42, 48],
          centroid_mm: [0, 0, 24],
          volume_mm3: 79840.5,
          solids: 1,
          notes: null,
        }}
        onClearReferenceStep={onClearReferenceStep}
      />,
    );

    expect(screen.getByText('Reference STEP')).toBeInTheDocument();
    expect(screen.getByText('nema17-motor.step')).toBeInTheDocument();
    expect(screen.getByText('42.0 × 42.0 × 48.0 mm')).toBeInTheDocument();
    expect(screen.getByText('1 solid')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Remove reference STEP' }));
    expect(onClearReferenceStep).toHaveBeenCalledTimes(1);
  });

  it('shows extracted bore, boss and face datum counts in the Reference STEP chip', () => {
    const cylinder = {
      origin_mm: [0, 0, 0] as [number, number, number],
      axis: [0, 0, 1] as [number, number, number],
      diameter_mm: 5,
      length_mm: 20,
      is_hole: true,
    };
    const plane = {
      origin_mm: [0, 0, 0] as [number, number, number],
      normal: [0, 0, 1] as [number, number, number],
      offset_mm: 0,
      area_mm2: 100,
    };
    render(
      <PromptComposer
        {...COMPOSER_PROPS}
        referenceStep={{
          filename: 'housing.step',
          min_mm: [0, 0, 0],
          max_mm: [50, 50, 20],
          size_mm: [50, 50, 20],
          solids: 1,
          cylinders: [
            { ...cylinder },
            { ...cylinder, origin_mm: [10, 10, 0] },
            { ...cylinder, origin_mm: [20, 20, 0] },
            { ...cylinder, is_hole: false },
          ],
          planes: [{ ...plane }, { ...plane, offset_mm: 20, origin_mm: [0, 0, 20] }],
        }}
      />,
    );

    const chip = document.querySelector('.chat-ref-step');
    expect(chip).not.toBeNull();
    expect(chip).toHaveTextContent('· 3 bores, 1 boss, 2 faces');
  });

  it('renders an inline alert for a reference STEP attach error', () => {
    render(
      <PromptComposer
        {...COMPOSER_PROPS}
        referenceStepError="The STEP file could not be imported."
      />,
    );
    expect(screen.getByRole('alert')).toHaveTextContent(
      'The STEP file could not be imported.',
    );
  });

  it('opens the STEP file picker and forwards the chosen file', async () => {
    const user = userEvent.setup();
    const onAttachReferenceStep = vi.fn();
    render(
      <PromptComposer
        {...COMPOSER_PROPS}
        onAttachReferenceStep={onAttachReferenceStep}
      />,
    );

    const input = screen.getByLabelText('Choose a reference STEP file') as HTMLInputElement;
    expect(input).toHaveAttribute('accept', '.step,.stp');
    const clickSpy = vi.spyOn(input, 'click');
    await user.click(screen.getByRole('button', { name: /Attach STEP/ }));
    expect(clickSpy).toHaveBeenCalledTimes(1);

    const file = new File(['ISO-10303-21'], 'motor.step', { type: 'application/step' });
    await user.upload(input, file);
    expect(onAttachReferenceStep).toHaveBeenCalledTimes(1);
    expect(onAttachReferenceStep.mock.calls[0]?.[0]?.name).toBe('motor.step');
    expect(input.value).toBe('');
  });

  it('renders the Concept toggle off by default and invokes the toggle on click', async () => {
    const user = userEvent.setup();
    const onToggleConceptMode = vi.fn();
    render(
      <PromptComposer
        {...COMPOSER_PROPS}
        onToggleConceptMode={onToggleConceptMode}
      />,
    );

    const toggle = screen.getByRole('button', { name: 'Concept' });
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    expect(toggle).toHaveAttribute('data-active', 'false');
    expect(screen.queryByText(/Concept mode —/)).not.toBeInTheDocument();

    await user.click(toggle);
    expect(onToggleConceptMode).toHaveBeenCalledTimes(1);
  });

  it('shows the Concept mode disclosure banner and Turn off action when enabled', async () => {
    const user = userEvent.setup();
    const onToggleConceptMode = vi.fn();
    render(
      <PromptComposer
        {...COMPOSER_PROPS}
        conceptMode
        onToggleConceptMode={onToggleConceptMode}
      />,
    );

    expect(screen.getByRole('button', { name: 'Concept' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(
      screen.getByText(
        'Concept mode — uses public web reference dimensions when online and estimates unspecified sub-parts (verify before manufacture).',
      ),
    ).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Turn off' }));
    expect(onToggleConceptMode).toHaveBeenCalledTimes(1);
  });

  it('shows the FEA analysis context chip with measured values and clears it', async () => {
    const user = userEvent.setup();
    const onClearAnalysisContext = vi.fn();
    const analysisContext = {
      design_id: DESIGN_ID,
      solver: 'calculix',
      material: '6061-T6',
      fixed_face: 'min_z',
      load_face: 'max_z',
      load_n: 200,
      load_direction: [0, 0, -1] as [number, number, number],
      target_safety_factor: 2,
      status: 'fail',
      max_von_mises_mpa: 310,
      max_displacement_mm: 0.42,
      safety_factor: 0.89,
      yield_strength_mpa: 276,
      node_count: 4200,
      element_count: 18900,
      warnings: ['Peak stress exceeds the target safety factor.'],
    };
    const { rerender } = render(
      <PromptComposer
        {...COMPOSER_PROPS}
        analysisContext={analysisContext}
        onClearAnalysisContext={onClearAnalysisContext}
      />,
    );

    const chip = document.querySelector('.chat-fea-context');
    expect(chip).not.toBeNull();
    const status = screen.getByText('FEA FAIL');
    expect(status).toHaveAttribute('data-status', 'fail');
    expect(screen.getByText('6061-T6')).toBeInTheDocument();
    expect(screen.getByText('σ 310.0 MPa')).toBeInTheDocument();
    expect(screen.getByText('δ 0.420 mm')).toBeInTheDocument();
    expect(screen.getByText('SF 0.89 / 2.0')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Remove FEA analysis context' }));
    expect(onClearAnalysisContext).toHaveBeenCalledTimes(1);

    rerender(
      <PromptComposer
        {...COMPOSER_PROPS}
        analysisContext={{ ...analysisContext, status: 'pass' }}
        onClearAnalysisContext={onClearAnalysisContext}
      />,
    );
    expect(screen.getByText('FEA PASS')).toHaveAttribute('data-status', 'pass');
  });

  it('shows the attached PDF datasheet chip with specs and page count, and clears it', async () => {
    const user = userEvent.setup();
    const onClearDatasheet = vi.fn();
    render(
      <PromptComposer
        {...COMPOSER_PROPS}
        datasheet={{
          filename: 'skf-6204.pdf',
          page_count: 2,
          specs: [
            'Bore diameter d = 20 mm',
            'Outside diameter D = 47 mm',
            'Width B = 14 mm',
          ],
          excerpt: 'Deep groove ball bearing.',
        }}
        onClearDatasheet={onClearDatasheet}
      />,
    );

    const chip = document.querySelector('.chat-datasheet');
    expect(chip).not.toBeNull();
    expect(chip).toHaveTextContent('Datasheet · skf-6204.pdf · 3 specs · 2 pp');
    await user.click(screen.getByRole('button', { name: 'Remove PDF datasheet' }));
    expect(onClearDatasheet).toHaveBeenCalledTimes(1);
  });

  it('renders an inline alert for a PDF datasheet attach error', () => {
    render(
      <PromptComposer
        {...COMPOSER_PROPS}
        datasheetError="The PDF could not be read."
      />,
    );
    expect(screen.getByRole('alert')).toHaveTextContent('The PDF could not be read.');
  });

  it('opens the PDF file picker and forwards the chosen file', async () => {
    const user = userEvent.setup();
    const onAttachDatasheet = vi.fn();
    render(
      <PromptComposer
        {...COMPOSER_PROPS}
        onAttachDatasheet={onAttachDatasheet}
      />,
    );

    const input = screen.getByLabelText('Choose a PDF datasheet file') as HTMLInputElement;
    expect(input).toHaveAttribute('accept', '.pdf,application/pdf');
    const clickSpy = vi.spyOn(input, 'click');
    await user.click(screen.getByRole('button', { name: /Attach PDF/ }));
    expect(clickSpy).toHaveBeenCalledTimes(1);

    const file = new File(['%PDF-1.4'], 'skf-6204.pdf', { type: 'application/pdf' });
    await user.upload(input, file);
    expect(onAttachDatasheet).toHaveBeenCalledTimes(1);
    expect(onAttachDatasheet.mock.calls[0]?.[0]?.name).toBe('skf-6204.pdf');
    expect(input.value).toBe('');
  });

  it('renders the traced silhouette chip with SVG preview, vertex count, width/plane controls and clear', async () => {
    const user = userEvent.setup();
    const onClearSilhouette = vi.fn();
    const onRescaleSilhouette = vi.fn();
    const onChangeSilhouettePlane = vi.fn();
    const points: [number, number][] = [
      [0, 0],
      [25, 0],
      [50, 0],
      [50, 12.5],
      [50, 25],
      [25, 25],
      [0, 25],
      [0, 12.5],
    ];
    render(
      <PromptComposer
        {...COMPOSER_PROPS}
        silhouette={{
          filename: 'bracket.png',
          plane: 'XZ',
          width_mm: 100,
          height_mm: 50,
          points,
        }}
        onClearSilhouette={onClearSilhouette}
        onRescaleSilhouette={onRescaleSilhouette}
        onChangeSilhouettePlane={onChangeSilhouettePlane}
      />,
    );

    const chip = document.querySelector('.chat-silhouette');
    expect(chip).not.toBeNull();
    expect(chip).toHaveTextContent('Silhouette · bracket.png · 8 pts');
    const svg = chip!.querySelector('svg');
    expect(svg).not.toBeNull();
    expect(svg).toHaveAttribute('width', '40');
    expect(svg).toHaveAttribute('height', '28');
    const polygon = chip!.querySelector('svg polygon');
    expect(polygon).not.toBeNull();
    expect(polygon!.getAttribute('points')?.trim().split(/\s+/)).toHaveLength(8);

    const widthInput = screen.getByLabelText('Silhouette width in mm') as HTMLInputElement;
    expect(widthInput.value).toBe('100');
    fireEvent.change(widthInput, { target: { value: '250' } });
    expect(onRescaleSilhouette).toHaveBeenCalledWith(250);

    const planeSelect = screen.getByLabelText('Silhouette plane') as HTMLSelectElement;
    expect(planeSelect.value).toBe('XZ');
    fireEvent.change(planeSelect, { target: { value: 'XY' } });
    expect(onChangeSilhouettePlane).toHaveBeenCalledWith('XY');

    await user.click(screen.getByRole('button', { name: 'Remove traced silhouette' }));
    expect(onClearSilhouette).toHaveBeenCalledTimes(1);
  });

  it('renders an inline alert for an image trace error', () => {
    render(
      <PromptComposer
        {...COMPOSER_PROPS}
        silhouetteError="Could not detect a clear foreground silhouette in this image."
      />,
    );
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Could not detect a clear foreground silhouette in this image.',
    );
  });

  it('opens the image file picker and forwards the chosen image file', async () => {
    const user = userEvent.setup();
    const onAttachSilhouette = vi.fn();
    render(
      <PromptComposer {...COMPOSER_PROPS} onAttachSilhouette={onAttachSilhouette} />,
    );

    const input = screen.getByLabelText('Choose an image file') as HTMLInputElement;
    expect(input).toHaveAttribute(
      'accept',
      '.png,.jpg,.jpeg,.webp,.svg,image/png,image/jpeg,image/webp,image/svg+xml',
    );
    const clickSpy = vi.spyOn(input, 'click');
    await user.click(screen.getByRole('button', { name: /Attach Image/ }));
    expect(clickSpy).toHaveBeenCalledTimes(1);

    const file = new File(['png-bytes'], 'blueprint.png', { type: 'image/png' });
    await user.upload(input, file);
    expect(onAttachSilhouette).toHaveBeenCalledTimes(1);
    expect(onAttachSilhouette.mock.calls[0]?.[0]?.name).toBe('blueprint.png');
    expect(input.value).toBe('');
  });

  it('searches free Wikimedia reference images and traces a chosen result', async () => {
    const user = userEvent.setup();
    const onSetSilhouette = vi.fn();
    vi.mocked(searchReferenceImages).mockResolvedValue({
      images: [
        {
          title: 'Bicycle side view',
          thumb_url: 'https://upload.wikimedia.org/wikipedia/commons/thumb.jpg',
          source_url: 'https://commons.wikimedia.org/wiki/File:Bicycle.jpg',
          width: 512,
          height: 288,
        },
      ],
    });
    vi.mocked(fetchReferenceImageBlob).mockResolvedValue(
      new Blob(['img'], { type: 'image/png' }),
    );
    vi.mocked(traceImageFile).mockResolvedValue({
      filename: 'Bicycle side view.png',
      plane: 'XZ',
      width_mm: 100,
      height_mm: 56.25,
      points: [
        [0, 0],
        [100, 0],
        [100, 56.25],
      ],
    });

    render(
      <PromptComposer
        {...COMPOSER_PROPS}
        draft="bicycle"
        onSetSilhouette={onSetSilhouette}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Find Ref' }));
    expect(searchReferenceImages).toHaveBeenCalledWith('bicycle', expect.anything());
    expect(await screen.findByText('Bicycle side view')).toBeInTheDocument();
    expect(screen.getByText('512 × 288')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: /Trace/ }));
    expect(fetchReferenceImageBlob).toHaveBeenCalledWith(
      'https://upload.wikimedia.org/wikipedia/commons/thumb.jpg',
      expect.any(AbortSignal),
    );
    await waitFor(() =>
      expect(onSetSilhouette).toHaveBeenCalledWith(
        expect.objectContaining({ filename: 'Bicycle side view.png', plane: 'XZ' }),
      ),
    );
  });

  it('shows a clean inline message when reference search is offline or finds nothing', async () => {
    const user = userEvent.setup();
    vi.mocked(searchReferenceImages).mockResolvedValue({ images: [], offline: true });
    const { unmount } = render(
      <PromptComposer {...COMPOSER_PROPS} draft="car side view" />,
    );
    await user.click(screen.getByRole('button', { name: 'Find Ref' }));
    expect(
      await screen.findByText(/Reference image search is offline/),
    ).toBeInTheDocument();
    unmount();

    vi.mocked(searchReferenceImages).mockResolvedValue({ images: [] });
    render(<PromptComposer {...COMPOSER_PROPS} draft="nothing to find" />);
    await user.click(screen.getByRole('button', { name: 'Find Ref' }));
    expect(await screen.findByText('No reference images found.')).toBeInTheDocument();
  });
});
