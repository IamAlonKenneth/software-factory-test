import { Link } from 'react-router-dom';
import type { VersionSummary } from '../lib/api';
import { formatDateTime, shortHash } from '../lib/format';
import { SkeletonCard } from './SkeletonCard';

interface VersionListProps {
  slug: string;
  versions: VersionSummary[];
  loading: boolean;
  loadingMore: boolean;
  hasMore: boolean;
  onLoadMore: () => void;
}

export function VersionList({
  slug,
  versions,
  loading,
  loadingMore,
  hasMore,
  onLoadMore,
}: VersionListProps): JSX.Element {
  if (loading) {
    return (
      <section className="version-list" aria-busy="true" aria-label="Loading versions">
        {Array.from({ length: 5 }, (_, index) => (
          <SkeletonCard key={index} />
        ))}
      </section>
    );
  }

  if (versions.length === 0) {
    return (
      <section className="panel-empty" aria-label="Versions">
        <h2>No versions recorded</h2>
        <p>This indicates a data problem — check system health.</p>
        <Link to="/health" className="button button-secondary">
          Check system health
        </Link>
      </section>
    );
  }

  return (
    <section className="version-list" aria-labelledby="versions-heading">
      <h2 id="versions-heading" className="panel-heading">
        Version history
      </h2>
      <ol className="version-timeline">
        {versions.map((version) => (
          <li key={version.id} className={`version-row${version.is_current ? ' is-current' : ''}`}>
            <Link
              to={`/t/${encodeURIComponent(slug)}/versions/${version.version}`}
              className="version-link"
              aria-label={`Version ${version.version}${version.is_current ? ', current version' : ''}`}
            >
              <span className="version-number">v{version.version}</span>
              <span className="version-detail">
                <span className="version-subject" title={version.subject}>
                  {version.subject}
                </span>
                <span className="version-meta">
                  {formatDateTime(version.created_at)} · sha256 {shortHash(version.content_hash)}
                </span>
              </span>
              {version.is_current ? <span className="badge badge-current">Current</span> : null}
            </Link>
          </li>
        ))}
      </ol>
      {hasMore ? (
        <button
          type="button"
          className="button button-secondary load-older"
          onClick={onLoadMore}
          disabled={loadingMore}
        >
          {loadingMore ? 'Loading…' : 'Load older versions'}
        </button>
      ) : null}
    </section>
  );
}
