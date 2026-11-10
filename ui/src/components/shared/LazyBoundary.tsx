import { TriangleAlert } from 'lucide-react';
import { Component, Suspense } from 'react';
import type { ErrorInfo, ReactNode } from 'react';

import { Button } from './Button';
import { Skeleton } from './Skeleton';

export interface LazyBoundaryProps {
  /** Human-readable feature name used in the loading and error copy. */
  label: string;
  children: ReactNode;
  /** Rows in the accessible placeholder while the deferred module downloads. */
  rows?: number;
}

interface LazyErrorBoundaryProps {
  label: string;
  children: ReactNode;
}

interface LazyErrorBoundaryState {
  error: Error | null;
}

/**
 * Catches a failed deferred import (usually a stale hashed chunk after a
 * deploy) and offers the only recovery that reloads React.lazy's cache: a
 * full reload.
 */
class LazyErrorBoundary extends Component<LazyErrorBoundaryProps, LazyErrorBoundaryState> {
  override state: LazyErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): LazyErrorBoundaryState {
    return { error };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error(`Failed to load ${this.props.label}`, error, info);
  }

  override render(): ReactNode {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div
        className="notice notice--error"
        role="alert"
        style={{ margin: 'var(--space-4)' }}
      >
        <TriangleAlert size={14} strokeWidth={1.5} aria-hidden="true" />
        <div>
          <strong>{this.props.label} could not be loaded.</strong>
          <p>
            The application may have been updated while this page was open. Reload to fetch the
            current build.
          </p>
          <Button size="sm" variant="secondary" onClick={() => window.location.reload()}>
            Reload
          </Button>
        </div>
      </div>
    );
  }
}

/**
 * A Suspense boundary with an accessible loading frame and a visible error
 * state for a deferred feature. Use it around every `React.lazy` component so
 * a slow or missing chunk never leaves a blank pane.
 */
export function LazyBoundary({ label, rows = 4, children }: LazyBoundaryProps) {
  return (
    <LazyErrorBoundary label={label}>
      <Suspense
        fallback={
          <div style={{ padding: 'var(--space-4)' }}>
            <Skeleton rows={rows} tall label={`Loading ${label}`} />
          </div>
        }
      >
        {children}
      </Suspense>
    </LazyErrorBoundary>
  );
}
