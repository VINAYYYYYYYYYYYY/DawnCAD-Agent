import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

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
  it('renders the composer, the no-CAD attention state and the shared-context help', () => {
    render(<PromptComposer {...COMPOSER_PROPS} />);

    expect(screen.getByPlaceholderText('Ask Kala to design or explain…')).toBeInTheDocument();
    expect(screen.getByText('CAD: none')).toBeInTheDocument();
    expect(
      screen.getByText(
        'When a remote provider is selected, recent completed turns in this chat are shared with it alongside the current message; other conversations are not included.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send message' })).toBeDisabled();
    expect(screen.getByText('0 / 4,096')).toHaveClass('visually-hidden');
  });

  it('sends on Enter, leaves Shift+Enter to the textarea and ignores IME Enter', () => {
    const onSend = vi.fn();
    render(<PromptComposer {...COMPOSER_PROPS} draft="size a bracket" onSend={onSend} />);
    const textarea = screen.getByRole('textbox', { name: 'Message Kala' });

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
      <PromptComposer {...COMPOSER_PROPS} draft={'x'.repeat(3_800)} />,
    );
    expect(screen.getByText('3,800 / 4,096')).toHaveClass('chat-counter');

    rerender(<PromptComposer {...COMPOSER_PROPS} draft={'x'.repeat(4_097)} />);
    expect(screen.getByText(/4,097 \/ 4,096 · too long/)).toHaveClass('chat-counter');
    expect(screen.getByText(/1 character over the 4,096 limit/)).toBeInTheDocument();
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
            configured: false,
            available: null,
            source: 'none',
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

    await user.click(screen.getByRole('button', { name: 'Model: claude_code · sonnet' }));
    const dialog = screen.getByRole('dialog', { name: 'Provider and model' });
    expect(within(dialog).getByRole('radio', { name: /Claude Code/ })).toBeChecked();
    expect(within(dialog).getByRole('radio', { name: /OpenRouter/ })).not.toBeDisabled();

    await user.click(within(dialog).getByRole('radio', { name: /OpenRouter/ }));
    expect(onProviderChange).toHaveBeenCalledWith('openrouter');

    const freeOnly = within(dialog).getByRole('checkbox', { name: 'Free only' });
    await user.click(freeOnly);
    expect(within(dialog).getByRole('option', { name: /Haiku/ })).toBeInTheDocument();
    expect(within(dialog).queryByRole('option', { name: /^Sonnet/ })).toBeNull();

    await user.click(within(dialog).getByRole('button', { name: 'Reload models' }));
    expect(onReloadModels).toHaveBeenCalledTimes(1);

    await user.click(within(dialog).getByRole('option', { name: /Haiku/ }));
    expect(onModelChange).toHaveBeenCalledWith('haiku');

    const consent = within(dialog).getByRole('checkbox', {
      name: /Allow claude_code to receive this message and recent conversation context/,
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
    expect(screen.getByRole('checkbox', { name: /Allow claude_code/ })).not.toBeChecked();
    expect(screen.getByText('Grant consent for claude_code before sending.')).toBeInTheDocument();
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
        'Egress allowed for claude_code. This message and recent completed turns leave this machine.',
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

  it('shows Stop and the honest backend note while a turn is in flight', async () => {
    const user = userEvent.setup();
    const onStop = vi.fn();
    render(<PromptComposer {...COMPOSER_PROPS} sending elapsedMs={42_000} onStop={onStop} />);
    expect(screen.getByRole('button', { name: 'Stop' })).toBeInTheDocument();
    expect(screen.getByText('Working… 0:42')).toBeInTheDocument();
    expect(
      screen.getByText(/Stop ends this window’s wait; the backend may still finish the build./),
    ).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Message Kala' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Stop' }));
    expect(onStop).toHaveBeenCalledTimes(1);
  });

  it('opens the CAD picker when the empty-state Choose action requests it', () => {
    const { rerender } = render(<PromptComposer {...COMPOSER_PROPS} cadPickerOpenToken={0} />);
    expect(screen.queryByRole('dialog', { name: 'CAD tool' })).toBeNull();
    rerender(<PromptComposer {...COMPOSER_PROPS} cadPickerOpenToken={1} />);
    expect(screen.getByRole('dialog', { name: 'CAD tool' })).toBeInTheDocument();
  });

  it('does not disable Send while a subscription probe is checking', () => {
    render(
      <PromptComposer
        {...COMPOSER_PROPS}
        draft="Explain a fillet."
        providers={[
          makeProvider({
            id: 'codex_cli',
            name: 'Codex CLI',
            configured: false,
            available: null,
            reason: 'checking...',
          }),
        ]}
        providerId="codex_cli"
        modelId={null}
      />,
    );
    expect(screen.getByRole('button', { name: 'Send message' })).not.toBeDisabled();
    expect(screen.getByText(/The backend is probing this CLI automatically/)).toBeInTheDocument();
  });

  it('explains a blocked configuration instead of silently disabling Send', () => {
    render(
      <PromptComposer
        {...COMPOSER_PROPS}
        draft="Explain a fillet."
        providers={[makeProvider({ configured: false, available: false, reason: 'Sign in to the CLI.' })]}
      />,
    );
    expect(screen.getByRole('button', { name: 'Send message' })).toBeDisabled();
    expect(screen.getByText(/Sign in with the Claude Code CLI/)).toBeInTheDocument();
  });
});
