export function SkeletonCard(): JSX.Element {
  return (
    <div className="card skeleton-card" aria-hidden="true">
      <div className="skeleton skeleton-thumb" />
      <div className="skeleton-body">
        <div className="skeleton skeleton-line skeleton-line-title" />
        <div className="skeleton skeleton-line" />
        <div className="skeleton skeleton-line skeleton-line-short" />
        <div className="skeleton skeleton-line skeleton-line-meta" />
      </div>
    </div>
  );
}

export function SkeletonGrid({ count = 12 }: { count?: number }): JSX.Element {
  return (
    <div className="template-grid" aria-busy="true" aria-label="Loading templates">
      {Array.from({ length: count }, (_, index) => (
        <SkeletonCard key={index} />
      ))}
    </div>
  );
}
