import { useCallback, useEffect, useState } from 'react';
import { getHealth, type HealthResponse } from '../lib/api';
import { formatDateTime } from '../lib/format';
import { ErrorState } from '../components/ErrorState';

export function Health(): JSX.Element {
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [checkedAt, setCheckedAt] = useState<string | null>(null);
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(true);

  const check = useCallback(async (active: () => boolean) => {
    try {
      const response = await getHealth();
      if (!active()) return;
      setHealth(response);
      setCheckedAt(new Date().toISOString());
      setError(false);
    } catch {
      if (!active()) return;
      setError(true);
    } finally {
      if (active()) setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    const tick = (): void => {
      void check(() => active);
    };
    tick();
    const timer = window.setInterval(tick, 15000);
    const onVisibility = (): void => {
      if (!document.hidden) tick();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      active = false;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [check]);

  const degraded = error || health?.status === 'unavailable';

  if (loading) {
    return (
      <div className="content-region health-region" aria-busy="true">
        <div className="skeleton skeleton-line skeleton-line-title" />
        <div className="health-grid">
          {Array.from({ length: 3 }, (_, index) => (
            <div key={index} className="card skeleton-card">
              <div className="skeleton skeleton-line" />
              <div className="skeleton skeleton-line skeleton-line-short" />
            </div>
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="content-region health-region">
      <header className="gallery-header">
        <h1>System health</h1>
        <p>Live dependency status for the template gallery API.</p>
      </header>

      {degraded ? (
        <div className="degraded-banner" role="alert">
          <strong>{error ? 'Health check failed' : 'Service degraded'}</strong>
          <span>
            {error
              ? "The API didn't respond. Last known state is shown below."
              : 'One or more dependencies are unavailable. Publishes may be delayed.'}
          </span>
          <button type="button" className="button button-secondary" onClick={() => void check(() => true)}>
            Retry
          </button>
        </div>
      ) : (
        <p className="health-live" role="status" aria-live="polite">
          All systems operational{checkedAt ? ` · checked ${formatDateTime(checkedAt)}` : ''}
        </p>
      )}

      <section className="health-grid" aria-label="Service status">
        <article className="card health-card">
          <h2>API</h2>
          <p className={`health-state ${error ? 'is-down' : 'is-up'}`}>
            {error ? 'Unavailable' : 'Operational'}
          </p>
          <p className="health-detail">Version {health?.version ?? '—'}</p>
        </article>
        <article className="card health-card">
          <h2>Database</h2>
          <p className={`health-state ${health?.checks.database === 'ok' ? 'is-up' : 'is-down'}`}>
            {health?.checks.database === 'ok' ? 'Connected' : 'Degraded'}
          </p>
          <p className="health-detail">Postgres · read/write</p>
        </article>
        <article className="card health-card">
          <h2>Object storage</h2>
          <p
            className={`health-state ${
              health?.checks.object_storage === 'ok' ? 'is-up' : 'is-down'
            }`}
          >
            {health?.checks.object_storage === 'ok' ? 'Connected' : 'Degraded'}
          </p>
          <p className="health-detail">Stores template HTML and assets</p>
        </article>
      </section>

      {error ? <ErrorState inline title="Health check failed" body="Retrying every 15 seconds." /> : null}

      <section className="card health-note" aria-labelledby="ingest-heading">
        <h2 id="ingest-heading">Ingest events</h2>
        <p>
          The ingest ledger reads from a dedicated endpoint that this API version doesn&apos;t expose
          yet. The details tab shows each template&apos;s version history and content hash in the
          meantime.
        </p>
        <p className="health-detail">
          Last checked {checkedAt ? formatDateTime(checkedAt) : '—'} · polls every 15 s
        </p>
      </section>
    </div>
  );
}
