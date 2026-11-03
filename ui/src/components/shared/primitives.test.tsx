import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { Badge } from './Badge';
import { Button } from './Button';
import { IconButton } from './IconButton';
import { Input } from './Input';
import { KeyHint, shortcutTokens } from './KeyHint';
import { Select } from './Select';
import { Tabs } from './Tabs';
import { Toggle } from './Toggle';
import { Tooltip } from './Tooltip';
import { Search } from 'lucide-react';

describe('Button', () => {
  it('renders a labelled button and reports clicks', async () => {
    const onClick = vi.fn();
    render(
      <Button variant="primary" onClick={onClick}>
        Send
      </Button>,
    );
    const button = screen.getByRole('button', { name: 'Send' });
    expect(button).toHaveClass('btn', 'btn--primary');
    await userEvent.click(button);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('is disabled while loading and carries aria-busy', () => {
    render(<Button loading>Save key</Button>);
    const button = screen.getByRole('button', { name: 'Save key' });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('aria-busy', 'true');
  });
});

describe('IconButton', () => {
  it('has a required accessible name and a tooltip trigger', async () => {
    const onClick = vi.fn();
    render(<IconButton label="Collapse sidebar" icon={Search} onClick={onClick} />);
    const button = screen.getByRole('button', { name: 'Collapse sidebar' });
    await userEvent.click(button);
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(button.querySelector('svg')).not.toBeNull();
  });
});

describe('Input', () => {
  it('associates its label, hint and error', () => {
    render(
      <Input
        label="Session token"
        hint="Held in memory only"
        error="Too short"
        value="abc"
        onChange={() => undefined}
      />,
    );
    const input = screen.getByLabelText('Session token');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input).toHaveAccessibleDescription('Held in memory only Too short');
  });
});

describe('Select', () => {
  it('renders the placeholder with an accessible name', () => {
    render(
      <Select
        value={null}
        onValueChange={() => undefined}
        options={[{ value: 'freecad', label: 'FreeCAD' }]}
        placeholder="CAD: not selected"
        ariaLabel="CAD target"
      />,
    );
    const trigger = screen.getByRole('combobox', { name: 'CAD target' });
    expect(trigger).toHaveTextContent('CAD: not selected');
  });

  it('is disabled when there is nothing to choose', () => {
    render(
      <Select
        value={null}
        onValueChange={() => undefined}
        options={[]}
        placeholder="No providers reported"
        ariaLabel="Chat provider"
        disabled
      />,
    );
    expect(screen.getByRole('combobox', { name: 'Chat provider' })).toBeDisabled();
  });
});

describe('Tabs', () => {
  it('requests the selected page and exposes the tab list label', async () => {
    const onValueChange = vi.fn();
    render(
      <Tabs
        value="data"
        onValueChange={onValueChange}
        ariaLabel="Result panel"
        items={[
          { value: 'data', label: 'Data', content: <p>Measured values</p> },
          { value: 'files', label: 'Files', content: <p>Artifacts</p> },
        ]}
      />,
    );
    expect(screen.getByRole('tablist', { name: 'Result panel' })).toBeInTheDocument();
    expect(screen.getByText('Measured values')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('tab', { name: 'Files' }));
    expect(onValueChange).toHaveBeenCalledWith('files');
  });
});

describe('Toggle', () => {
  it('is a labelled switch and reports the change', async () => {
    const onCheckedChange = vi.fn();
    render(<Toggle checked={false} onCheckedChange={onCheckedChange} label="Local history" />);
    const control = screen.getByRole('switch', { name: 'Local history' });
    await userEvent.click(control);
    expect(onCheckedChange).toHaveBeenCalledWith(true);
  });
});

describe('Badge', () => {
  it('always carries a word alongside the tone', () => {
    render(<Badge tone="success">Verified</Badge>);
    const badge = screen.getByText('Verified');
    expect(badge).toHaveClass('badge', 'badge--success');
  });
});

describe('Tooltip', () => {
  it('wraps a focusable trigger without changing its name', () => {
    render(
      <Tooltip label="No telemetry">
        <button type="button">locked</button>
      </Tooltip>,
    );
    expect(screen.getByRole('button', { name: 'locked' })).toBeInTheDocument();
  });
});

describe('KeyHint', () => {
  it('renders platform modifiers', () => {
    expect(shortcutTokens('mod+k', 'mac')).toEqual(['⌘', 'K']);
    expect(shortcutTokens('mod+shift+e', 'other')).toEqual(['Ctrl', 'Shift', 'E']);
    render(<KeyHint keys="mod+n" platform="other" />);
    expect(screen.getByText('Ctrl')).toBeInTheDocument();
    expect(screen.getByText('N')).toBeInTheDocument();
  });

  it('does not blow up on an empty shortcut', () => {
    render(<KeyHint keys="" platform="mac" />);
    expect(document.querySelector('.key-hint')).not.toBeNull();
  });
});

describe('fireEvent smoke', () => {
  it('keeps pointer events available for Radix', () => {
    render(<Button>Press</Button>);
    fireEvent.click(screen.getByRole('button', { name: 'Press' }));
    expect(screen.getByRole('button', { name: 'Press' })).toBeInTheDocument();
  });
});
