import { useId } from 'react';

/**
 * Dawn identity marks (docs/brand.md §5).
 *
 * - `SunMark` is the Dawn symbol: a half sun over two Water Blue horizon
 *   lines. It can animate a sunrise, a sunset, or a full rise-and-set cycle.
 *   At the exact moment the sun's top edge crosses the horizon ("first light",
 *   and again at "last light"), a gold glint runs along the horizon and a spark
 *   flashes at its centre.
 * - `AppMark` is the app logo: the sun with the cube under it.
 * - `CadMark` is the Dawn CAD Agent product mark: an isometric cube in Water
 *   Blue with Ember top edges.
 *
 * Both are decorative by default (`aria-hidden`). Motion is CSS only, and the
 * global reduced-motion rules in tokens.css stop it. With no animation the sun
 * rests fully risen.
 */

export type SunMarkAnimation = 'none' | 'rise' | 'set' | 'cycle';

export interface SunMarkProps {
  /** Rendered width in px. The height is three quarters of the width. */
  size?: number;
  animation?: SunMarkAnimation;
  /** Accessible name. Without it the mark is decorative. */
  title?: string;
  className?: string;
}

export function SunMark({ size = 64, animation = 'none', title, className }: SunMarkProps) {
  const id = useId().replace(/:/g, '');
  const gradient = `dawn-sun-${id}`;
  const clip = `dawn-sky-${id}`;
  const glint = `dawn-glint-${id}`;
  const classes = ['sun-mark', `sun-mark--${animation}`, className].filter(Boolean).join(' ');
  return (
    <svg
      className={classes}
      width={size}
      height={(size * 3) / 4}
      viewBox="0 0 64 48"
      role={title ? 'img' : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
      focusable="false"
    >
      <defs>
        <linearGradient id={gradient} x1="0" y1="14" x2="0" y2="30" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="var(--dawn-sun-gold)" />
          <stop offset="0.55" stopColor="var(--dawn-ember)" />
          <stop offset="1" stopColor="var(--dawn-sunset-red)" />
        </linearGradient>
        <linearGradient id={glint} x1="10" y1="0" x2="54" y2="0" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="var(--dawn-sun-gold)" stopOpacity="0" />
          <stop offset="0.5" stopColor="var(--dawn-sun-glint)" />
          <stop offset="1" stopColor="var(--dawn-sun-gold)" stopOpacity="0" />
        </linearGradient>
        <clipPath id={clip}>
          <rect x="0" y="0" width="64" height="30.4" />
        </clipPath>
      </defs>
      <g clipPath={`url(#${clip})`}>
        <path className="sun-mark__sun" d="M16 30.4a16 16 0 0 1 32 0Z" fill={`url(#${gradient})`} />
      </g>
      <rect className="sun-mark__horizon" x="10" y="31.6" width="44" height="2.6" rx="1.3" />
      <rect className="sun-mark__horizon-low" x="21" y="37.4" width="22" height="1.6" rx="0.8" />
      <rect
        className="sun-mark__glint"
        x="10"
        y="31.2"
        width="44"
        height="3.4"
        rx="1.7"
        fill={`url(#${glint})`}
      />
      <circle className="sun-mark__spark" cx="32" cy="30.6" r="3.2" />
    </svg>
  );
}

export interface AppMarkProps {
  size?: number;
  title?: string;
  className?: string;
}

/**
 * The Dawn CAD app logo: the Dawn sun rising over a Water Blue horizon, with
 * the CAD cube under the sun. Same drawing as the app icon (packaging/icons).
 */
export function AppMark({ size = 24, title, className }: AppMarkProps) {
  const id = useId().replace(/:/g, '');
  const gradient = `dawn-app-sun-${id}`;
  return (
    <svg
      className={['app-logo', className].filter(Boolean).join(' ')}
      width={size}
      height={size}
      viewBox="0 0 48 48"
      role={title ? 'img' : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
      focusable="false"
    >
      <defs>
        <linearGradient id={gradient} x1="0" y1="7" x2="0" y2="21" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="var(--dawn-sun-gold)" />
          <stop offset="0.55" stopColor="var(--dawn-ember)" />
          <stop offset="1" stopColor="var(--dawn-sunset-red)" />
        </linearGradient>
      </defs>
      <path d="M12 20.4a12 12 0 0 1 24 0Z" fill={`url(#${gradient})`} />
      <rect className="app-logo__horizon" x="8" y="21.6" width="32" height="2" rx="1" />
      <g
        transform="translate(12 22.2)"
        fill="none"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path
          className="cad-mark__body"
          d="M12 2.6 3.6 7.3v9.4l8.4 4.7 8.4-4.7V7.3M3.6 7.3 12 12l8.4-4.7M12 12v9.4"
        />
        <path className="cad-mark__edge" d="M12 2.6l8.4 4.7L12 12" />
      </g>
    </svg>
  );
}

export interface CadMarkProps {
  size?: number;
  title?: string;
  className?: string;
}

export function CadMark({ size = 20, title, className }: CadMarkProps) {
  return (
    <svg
      className={['cad-mark', className].filter(Boolean).join(' ')}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      role={title ? 'img' : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
      focusable="false"
    >
      <path
        className="cad-mark__body"
        d="M12 2.6 3.6 7.3v9.4l8.4 4.7 8.4-4.7V7.3M3.6 7.3 12 12l8.4-4.7M12 12v9.4"
      />
      <path className="cad-mark__edge" d="M12 2.6l8.4 4.7L12 12" />
    </svg>
  );
}
