export interface SkeletonProps {
  rows?: number;
  label?: string;
  tall?: boolean;
}

/** A static loading frame. It never shimmers or animates (SPEC §8.1 rule 7). */
export function Skeleton({ rows = 3, label = 'Loading', tall = false }: SkeletonProps) {
  return (
    <div className="skeleton" role="status" aria-label={label}>
      {Array.from({ length: rows }, (_, index) =>
        tall && index === rows - 1 ? (
          <div key={index} className="skeleton__row skeleton__row--tall" aria-hidden="true" />
        ) : (
          <div
            key={index}
            className={[
              'skeleton__row',
              index === rows - 1 && !tall ? 'skeleton__row--short' : '',
            ]
              .filter(Boolean)
              .join(' ')}
            aria-hidden="true"
          />
        ),
      )}
    </div>
  );
}
