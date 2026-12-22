import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { AboutSection } from './AboutSection';

describe('AboutSection notices and safety', () => {
  it('shows copyright, bundled native licences and the safety/trademark notice', () => {
    render(
      <AboutSection
        appVersion="1.2.3"
        health={null}
        providers={[]}
        cadProviders={[]}
        buildDate={null}
        lastErrorCode={null}
      />,
    );

    expect(screen.getByText('Copyright (c) 2026 Dawn CAD Contributors')).toBeInTheDocument();
    expect(screen.getByText('MIT OR Apache-2.0')).toBeInTheDocument();
    expect(screen.getByText('Local backend')).toBeInTheDocument();
    expect(screen.getByText('Unreachable')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy diagnostics' })).toBeInTheDocument();

    expect(screen.getByText('Open CASCADE Technology (OCCT 7.9.3)')).toBeInTheDocument();
    expect(screen.getByText('LGPL-2.1-only WITH OCCT-exception-1.0')).toBeInTheDocument();
    expect(
      screen.getByText('FreeCAD adapter integration (optional host FreeCAD)'),
    ).toBeInTheDocument();
    expect(screen.getByText('LGPL-2.0-or-later')).toBeInTheDocument();
    expect(screen.getByText('Chromium / FFmpeg (via Electron)')).toBeInTheDocument();
    expect(screen.getByText('BSD-3-Clause / LGPL-2.1-or-later')).toBeInTheDocument();
    expect(screen.getByText('SQLite (via rusqlite)')).toBeInTheDocument();
    expect(screen.getByText('Public Domain / MIT')).toBeInTheDocument();
    expect(screen.getByText('Three.js')).toBeInTheDocument();

    expect(
      screen.getByRole('heading', { name: 'Engineering safety & trademarks' }),
    ).toBeInTheDocument();
    expect(screen.getByText(/not certified for safety-critical, load-bearing structural/)).toBeInTheDocument();
    expect(screen.getByText(/independently verify dimensions, tolerances, fits/)).toBeInTheDocument();
    expect(
      screen.getByText(/FreeCAD, Open CASCADE Technology \(OCCT\), Solid Edge/),
    ).toBeInTheDocument();
    expect(screen.getByText(/not affiliated with, sponsored by, or endorsed/)).toBeInTheDocument();
  });
});
