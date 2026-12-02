import { useEffect, useRef } from 'react';

type EmptyKind = 'library' | 'filtered' | 'archived';

interface EmptyStateProps {
  kind: EmptyKind;
  query?: string;
  filterCount?: number;
  onClearSearch?: () => void;
  onClearFilters?: () => void;
  onCopyIngest?: () => void;
  onHealth?: () => void;
}

export function EmptyState({
  kind,
  query = '',
  filterCount = 0,
  onClearSearch,
  onClearFilters,
  onCopyIngest,
  onHealth,
}: EmptyStateProps): JSX.Element {
  const headingRef = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    headingRef.current?.focus();
  }, [kind, query]);

  if (kind === 'library') {
    return (
      <section className="empty-state" aria-labelledby="empty-heading">
        <h2 id="empty-heading" ref={headingRef} tabIndex={-1}>
          No templates yet
        </h2>
        <p>
          When an agent publishes its first template, it appears here. Publishing is one POST to{' '}
          <code>/api/v1/templates</code>.
        </p>
        <div className="empty-actions">
          <button type="button" className="button button-primary" onClick={onCopyIngest}>
            Copy ingest example
          </button>
          <button type="button" className="button button-secondary" onClick={onHealth}>
            Check system health
          </button>
        </div>
      </section>
    );
  }

  if (kind === 'archived') {
    return (
      <section className="empty-state" aria-labelledby="empty-heading">
        <h2 id="empty-heading" ref={headingRef} tabIndex={-1}>
          Nothing archived yet
        </h2>
        <p>Archived templates stay accessible by link and can be restored at any time.</p>
        <div className="empty-actions">
          <button type="button" className="button button-secondary" onClick={onClearFilters}>
            Clear filters
          </button>
        </div>
      </section>
    );
  }

  const heading = query ? `No templates match “${query}”` : 'No templates match these filters';
  return (
    <section className="empty-state" aria-labelledby="empty-heading">
      <h2 id="empty-heading" ref={headingRef} tabIndex={-1}>
        {heading}
      </h2>
      <p>Search covers name, subject, and description. Try a shorter phrase, or clear a filter.</p>
      {filterCount > 0 ? (
        <p className="empty-hint">
          {filterCount} {filterCount === 1 ? 'filter is' : 'filters are'} narrowing the result set.
        </p>
      ) : null}
      <div className="empty-actions">
        {query ? (
          <button type="button" className="button button-secondary" onClick={onClearSearch}>
            Clear search
          </button>
        ) : null}
        {filterCount > 0 ? (
          <button type="button" className="button button-secondary" onClick={onClearFilters}>
            Clear filters
          </button>
        ) : null}
      </div>
    </section>
  );
}
