import { useState } from 'react';
import { Link } from 'react-router-dom';
import type { TemplateSummary } from '../lib/api';
import { monogramStyle, monogramText, relativeTime, truncateMiddle } from '../lib/format';
import { StatusBadge } from './StatusBadge';

export function TemplateCard({ template }: { template: TemplateSummary }): JSX.Element {
  const [thumbFailed, setThumbFailed] = useState(false);
  const version = template.current_version?.version;
  const thumbnail = template.current_version?.thumbnail_url;
  const showImage = Boolean(thumbnail) && !thumbFailed;
  const extraTags = template.tags.length - 3;

  return (
    <article className={`card template-card${template.status === 'archived' ? ' is-archived' : ''}`}>
      <Link
        to={`/t/${encodeURIComponent(template.slug)}/preview`}
        className="card-link"
        aria-label={`${template.name}, version ${version ?? '—'}, ${template.status}`}
      >
        <div className="card-thumb" style={showImage ? undefined : monogramStyle(template.slug)}>
          {showImage ? (
            <img
              src={thumbnail ?? ''}
              alt=""
              loading="lazy"
              decoding="async"
              width={480}
              height={300}
              onError={() => setThumbFailed(true)}
            />
          ) : (
            <span className="card-monogram" aria-hidden="true">
              {monogramText(template.name)}
            </span>
          )}
          <span className="card-thumb-badges">
            <StatusBadge status={template.status} />
            {version !== undefined ? (
              <span className="version-pill">v{version}</span>
            ) : null}
          </span>
        </div>
        <div className="card-body">
          <h3 className="card-title" title={template.name}>
            {template.name}
          </h3>
          {template.description ? (
            <p className="card-description">{template.description}</p>
          ) : null}
          {template.tags.length > 0 ? (
            <ul className="tag-row" aria-label="Tags">
              {template.tags.slice(0, 3).map((tag) => (
                <li key={tag} className="tag-chip">
                  {tag}
                </li>
              ))}
              {extraTags > 0 ? <li className="tag-chip tag-more">+{extraTags}</li> : null}
            </ul>
          ) : null}
          <p className="card-meta">
            <span className="card-agent" title={template.source_agent}>
              {truncateMiddle(template.source_agent, 20)}
            </span>
            <span aria-hidden="true"> · </span>
            <span>updated {relativeTime(template.updated_at)}</span>
          </p>
        </div>
      </Link>
    </article>
  );
}
