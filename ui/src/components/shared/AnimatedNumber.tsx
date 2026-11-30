import NumberFlow from '@number-flow/react';
import type { Format } from '@number-flow/react';

export interface AnimatedNumberProps {
  value: number;
  format?: Format | undefined;
  prefix?: string | undefined;
  suffix?: string | undefined;
  className?: string | undefined;
}

function supportsNumberFlow(): boolean {
  if (typeof window === 'undefined' || typeof HTMLElement === 'undefined') return false;
  if (!('attachInternals' in HTMLElement.prototype)) return false;
  if (document.documentElement.getAttribute('data-motion') === 'reduced') return false;
  if (
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches &&
    document.documentElement.getAttribute('data-motion') !== 'full'
  ) {
    return false;
  }
  return true;
}

function fallbackText(value: number, format?: Format, prefix = '', suffix = ''): string {
  const formatted = Number.isFinite(value)
    ? new Intl.NumberFormat('en-US', format as Intl.NumberFormatOptions | undefined).format(value)
    : '—';
  return `${prefix}${formatted}${suffix}`;
}

/**
 * Tabular numeric readout backed by NumberFlow in real browsers, with an
 * accessible static fallback under reduced motion and headless DOM test runs.
 */
export function AnimatedNumber({
  value,
  format,
  prefix = '',
  suffix = '',
  className,
}: AnimatedNumberProps) {
  if (!Number.isFinite(value) || !supportsNumberFlow()) {
    return (
      <span className={['tabular', className ?? ''].filter(Boolean).join(' ')}>
        {fallbackText(value, format, prefix, suffix)}
      </span>
    );
  }
  return (
    <NumberFlow
      value={value}
      {...(format ? { format } : {})}
      prefix={prefix}
      suffix={suffix}
      className={['tabular', className ?? ''].filter(Boolean).join(' ')}
    />
  );
}
