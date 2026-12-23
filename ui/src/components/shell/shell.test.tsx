import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

import { Banner } from './Banner';
import { BootCard } from './BootCard';
import { Splitter } from './Splitter';
import { StatusBar } from './StatusBar';

describe('StatusBar', () => {
  it('shows only the facts the backend reported', async () => {
    const onOpenConnection = vi.fn();
    render(
      <StatusBar
        status="connected"
        health={{
          status: 'ok',
          service: 'dawn-cad-studio',
          version: '0.1.0',
          offline: true,
          step_available: true,
          design_available: true,
          integrations: [],
          providers: ['local'],
          geometry_worker: { state: 'ready', version: '7.9.3', design_available: true },
        }}
        runningBuildCount={1}
        designCount={3}
        appVersion="0.1.0"
        onOpenConnection={onOpenConnection}
      />,
    );
    expect(screen.getByText('Connected')).toBeInTheDocument();
    expect(screen.getByText('CAD ready')).toBeInTheDocument();
    expect(screen.getByText(/1 build running/)).toBeInTheDocument();
    expect(screen.getByText(/3 designs loaded/)).toBeInTheDocument();
    expect(screen.getByLabelText('No telemetry')).toBeInTheDocument();
    const details = screen.getByLabelText('Backend details. CAD ready');
    await userEvent.hover(details);
    const tooltip = await screen.findByRole('tooltip');
    expect(tooltip).toHaveTextContent('Dawn CAD 0.1.0');
    expect(tooltip).toHaveTextContent('Backend 0.1.0');
    expect(tooltip).toHaveTextContent('CAD engine ready 7.9.3');
    expect(tooltip).toHaveTextContent('STEP export available');
    fireEvent.click(screen.getByRole('button', { name: /Connected/ }));
    expect(onOpenConnection).toHaveBeenCalledTimes(1);
  });

  it('shows workspace, selection, activity and a retry action', () => {
    const retry = vi.fn();
    render(<StatusBar status="disconnected" health={null} runningBuildCount={0} designCount={0}
      appVersion="1" onOpenConnection={vi.fn()} onRetry={retry} engine="OpenCascade"
      workspace={{ units: 'mm', revision: 4, proposal: { status: 'pending' } }}
      selectionCount={2} turnActive />);
    expect(screen.getByText('OpenCascade')).toBeInTheDocument();
    expect(screen.getByText(/mm · Rev 4 · proposal awaiting approval/)).toBeInTheDocument();
    expect(screen.getByText('2 selected')).toBeInTheDocument();
    expect(screen.getByText('Agent turn active')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(retry).toHaveBeenCalledOnce();
  });

  it('does not invent backend facts when health is unknown', () => {
    render(
      <StatusBar
        status="disconnected"
        health={null}
        runningBuildCount={0}
        designCount={0}
        appVersion="0.1.0"
        onOpenConnection={() => undefined}
      />,
    );
    expect(screen.getByText('Disconnected')).toBeInTheDocument();
    expect(screen.queryByLabelText(/Backend details/)).toBeNull();
    expect(screen.queryByText(/Backend/)).toBeNull();
    expect(screen.getByLabelText('No telemetry')).toBeInTheDocument();
  });

  it('shows FEA solver readiness and connector count with click-through to CAD & Analysis settings', () => {
    const onOpenCadTools = vi.fn();
    render(
      <StatusBar
        status="connected"
        health={null}
        runningBuildCount={0}
        designCount={0}
        appVersion="0.1.0"
        onOpenConnection={vi.fn()}
        onOpenCadTools={onOpenCadTools}
        analysisSolvers={[
          {
            id: 'calculix',
            name: 'CalculiX',
            available: true,
            version: '2.22',
            capabilities: ['static_structural'],
          },
        ]}
        integrations={[
          {
            id: 'solidworks',
            name: 'SOLIDWORKS',
            category: 'cad',
            platforms: ['windows'],
            status: 'native_api_unavailable',
            capabilities: ['step'],
            notes: '',
          },
          {
            id: 'ansys_mechanical',
            name: 'ANSYS Mechanical',
            category: 'analysis',
            platforms: ['windows'],
            status: 'native_api_unavailable',
            capabilities: ['step'],
            notes: '',
          },
        ]}
      />,
    );
    expect(screen.getByText('FEA ready')).toBeInTheDocument();
    expect(screen.getByText('2 connectors')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Analysis solver status/ }));
    fireEvent.click(screen.getByRole('button', { name: /2 CAD and CAE connectors/ }));
    expect(onOpenCadTools).toHaveBeenCalledTimes(2);
  });
});

describe('BootCard', () => {
  it('accepts a pasted token, connects with the page origin and clears the field', async () => {
    const onConnect = vi.fn(async () => true);
    render(
      <BootCard
        phase="needs-token"
        error={null}
        authLost={false}
        baseUrl="http://127.0.0.1:5173"
        bridgeAvailable={false}
        onConnect={onConnect}
        onRetry={() => undefined}
        onOpenSetup={() => undefined}
        appVersion="0.1.0"
      />,
    );
    const token = screen.getByLabelText('Session token');
    await userEvent.type(token, 'token-0123456789abcdef');
    await userEvent.click(screen.getByRole('button', { name: 'Connect' }));
    await waitFor(() => expect(onConnect).toHaveBeenCalledTimes(1));
    expect(onConnect).toHaveBeenCalledWith('http://127.0.0.1:5173', 'token-0123456789abcdef');
    expect(token).toHaveValue('');
  });

  it('shows the restart message after a 401', () => {
    render(
      <BootCard
        phase="needs-token"
        error={null}
        authLost
        baseUrl={null}
        bridgeAvailable={false}
        onConnect={async () => false}
        onRetry={() => undefined}
        onOpenSetup={() => undefined}
        appVersion="0.1.0"
      />,
    );
    expect(
      screen.getByText('The backend restarted and this session’s token is no longer valid.'),
    ).toBeInTheDocument();
  });
});

describe('Splitter', () => {
  it('resizes with the arrow keys and resets on double click', () => {
    const onResize = vi.fn();
    const onReset = vi.fn();
    render(
      <Splitter width={420} min={320} max={720} onResize={onResize} onReset={onReset} />,
    );
    const splitter = screen.getByRole('separator', { name: 'Resize result panel' });
    fireEvent.keyDown(splitter, { key: 'ArrowLeft' });
    expect(onResize).toHaveBeenCalledWith(436);
    fireEvent.keyDown(splitter, { key: 'ArrowRight' });
    expect(onResize).toHaveBeenCalledWith(404);
    fireEvent.doubleClick(splitter);
    expect(onReset).toHaveBeenCalledTimes(1);
  });
});

describe('Banner', () => {
  it('carries the state in words and offers its actions', async () => {
    const onAction = vi.fn();
    const onDismiss = vi.fn();
    render(
      <Banner
        tone="warning"
        message="Local history is off. This conversation will disappear when you quit."
        actionLabel="Turn on"
        onAction={onAction}
        dismissible
        onDismiss={onDismiss}
      />,
    );
    expect(screen.getByRole('status')).toHaveTextContent('Local history is off');
    await userEvent.click(screen.getByRole('button', { name: 'Turn on' }));
    expect(onAction).toHaveBeenCalledTimes(1);
    await userEvent.click(screen.getByRole('button', { name: 'Dismiss banner' }));
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });
});
