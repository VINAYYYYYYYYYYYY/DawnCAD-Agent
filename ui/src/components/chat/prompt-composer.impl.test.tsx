import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { useState } from 'react';

import { usePreferences } from '../../state/preferences';
import { PromptComposer } from './PromptComposer';
import {
  COMPOSER_PROPS,
  DESIGN_ID,
  makeCad,
  makeModel,
  makeProvider,
} from './chatTestFixtures';

function fileInput(): HTMLInputElement {
  const input = document.querySelector<HTMLInputElement>('input[type="file"]');
  if (!input) throw new Error('the STEP file input is missing');
  return input;
}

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
  it('changes the reasoning chip and disables it for unsupported providers', async () => {
    usePreferences.getState().reset();
    const provider = makeProvider({ id: 'openai', reasoning_supported: true });
    const { rerender } = render(<PromptComposer {...COMPOSER_PROPS} providers={[provider]} providerId="openai" />);
    await userEvent.click(screen.getByRole('button', { name: 'Reasoning: auto' }));
    await userEvent.click(screen.getByRole('radio', { name: 'High' }));
    expect(screen.getByRole('button', { name: 'Reasoning: high' })).toBeEnabled();
    rerender(<PromptComposer {...COMPOSER_PROPS} providers={[{ ...provider, reasoning_supported: false }]} providerId="openai" />);
    expect(screen.getByRole('button', { name: 'Reasoning: high' })).toBeDisabled();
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

  it('shows granted consent and lets the user revoke it', async () => {
    const user = userEvent.setup();
    const onConsentChange = vi.fn();
    render(
      <PromptComposer
        {...COMPOSER_PROPS}
        draft="Explain a chamfer."
        consentRequired
        consentGranted
        onConsentChange={onConsentChange}
      />,
    );
    expect(
      screen.getByText(
        'Sharing this message and recent context with Anthropic.',
      ),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Revoke' }));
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

  it('accepts only .step and .stp files for the view-only import', () => {
    const onImportStep = vi.fn();
    render(<PromptComposer {...COMPOSER_PROPS} onImportStep={onImportStep} />);

    const input = fileInput();
    const text = new File(['hello'], 'notes.txt', { type: 'text/plain' });
    fireEvent.change(input, { target: { files: [text] } });
    expect(onImportStep).not.toHaveBeenCalled();
    expect(screen.getByText('Only .step or .stp files can be imported.')).toBeInTheDocument();

    const step = new File(['STEP'], 'bracket.step', { type: 'application/step' });
    fireEvent.change(input, { target: { files: [step] } });
    expect(onImportStep).toHaveBeenCalledWith(step);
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
});
