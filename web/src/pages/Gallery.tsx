import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams, useNavigate } from 'react-router-dom';
import { ApiClientError, listTemplates, type ListResponse } from '../lib/api';
import { copyText } from '../lib/format';
import {
  activeFilterCount,
  DEFAULT_STATUS,
  parseGalleryState,
  serializeGalleryState,
  type GalleryState,
} from '../lib/urlState';
import { CategoryRail } from '../components/CategoryRail';
import { EmptyState } from '../components/EmptyState';
import { ErrorState } from '../components/ErrorState';
import { FilterBar } from '../components/FilterBar';
import { PaginationBar } from '../components/PaginationBar';
import { ResultCount } from '../components/ResultCount';
import { SearchInput } from '../components/SearchInput';
import { SkeletonGrid } from '../components/SkeletonCard';
import { TemplateCard } from '../components/TemplateCard';
import { useToast } from '../components/Toast';

const INGEST_EXAMPLE = `curl -X POST http://127.0.0.1:3000/api/v1/templates \\
  -H "Content-Type: application/json" \\
  -H "X-Api-Key: $TG_API_KEY" \\
  -H "Idempotency-Key: $(uuidgen)" \\
  -d '{"slug":"welcome-email","name":"Welcome Email","subject":"Welcome","html":"<h1>Hello</h1>"}'`;

export function Gallery(): JSX.Element {
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const toast = useToast();
  const state = useMemo(() => parseGalleryState(searchParams), [searchParams]);
  const stateKey = serializeGalleryState(state).toString();

  const [data, setData] = useState<ListResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<ApiClientError | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [retryToken, setRetryToken] = useState(0);
  const [facetPool, setFacetPool] = useState<ListResponse['data']>([]);
  const lastFetched = useRef<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    listTemplates(
      {
        q: '',
        category: '',
        tags: [],
        status: DEFAULT_STATUS,
        sourceAgents: [],
        sort: 'name',
        page: 1,
        size: 100,
      },
      controller.signal,
    )
      .then((response) => {
        if (active) setFacetPool(response.data);
      })
      .catch(() => undefined);
    return () => {
      active = false;
      controller.abort();
    };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    const isFirst = lastFetched.current === null;
    if (isFirst) setLoading(true);
    else setPending(true);
    setError(null);

    listTemplates(state, controller.signal)
      .then((response) => {
        if (!active) return;
        setData(response);
        setLoading(false);
        setPending(false);
        lastFetched.current = stateKey;
        if (response.page.number !== state.page) {
          setNotice(
            `Showing the last page — page ${state.page} doesn't exist.`,
          );
          const next = new URLSearchParams(
            serializeGalleryState({ ...state, page: response.page.number }),
          );
          setSearchParams(next, { replace: true });
        }
      })
      .catch((caught: unknown) => {
        if (!active || (caught as Error).name === 'AbortError') return;
        setError(
          caught instanceof ApiClientError
            ? caught
            : new ApiClientError('The server did not respond.', { code: 'network_error' }),
        );
        setLoading(false);
        setPending(false);
      });

    return () => {
      active = false;
      controller.abort();
    };
    // stateKey captures every URL-relevant filter; setSearchParams is stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [stateKey, retryToken, setSearchParams]);

  const update = (next: GalleryState, replace = false): void => {
    setSearchParams(serializeGalleryState(next), { replace });
  };

  const cats = data?.data ?? [];
  const facetSource = facetPool.length > 0 ? facetPool : cats;
  const categories = useMemo(
    () => Array.from(new Set(facetSource.map((item) => item.category).filter(Boolean))).sort(),
    [facetSource],
  );
  const tags = useMemo(
    () =>
      Array.from(new Set(facetSource.flatMap((item) => item.tags)))
        .sort()
        .slice(0, 20),
    [facetSource],
  );
  const agents = useMemo(
    () =>
      Array.from(new Set(facetSource.map((item) => item.source_agent).filter(Boolean))).sort(),
    [facetSource],
  );

  const filters = activeFilterCount(state);
  const total = data?.page.total ?? 0;
  const hasQuery = state.q.trim().length > 0;
  const emptyKind =
    total === 0
      ? state.status === 'archived' && !hasQuery && filters === 1
        ? 'archived'
        : !hasQuery && filters === 0 && state.status === DEFAULT_STATUS
          ? 'library'
          : 'filtered'
      : null;

  const copyIngest = useCallback(async () => {
    const ok = await copyText(INGEST_EXAMPLE);
    toast.push(
      ok ? 'Ingest example copied' : "Couldn't access the clipboard.",
      ok ? 'success' : 'error',
    );
  }, [toast]);

  return (
    <div className="gallery-layout">
      <CategoryRail state={state} categories={categories} onChange={update} />
      <div className="content-region">
        <header className="gallery-header">
          <h1>Templates</h1>
          <p>Every template your agents have published.</p>
        </header>

        <div className="gallery-toolbar">
          <SearchInput
            value={state.q}
            onChange={(q) => update({ ...state, q, page: 1 }, true)}
            autoFocus={false}
          />
        </div>

        <FilterBar
          state={state}
          onChange={update}
          categories={categories}
          tags={tags}
          agents={agents}
        />

        {notice ? (
          <p className="inline-notice" role="status">
            {notice}{' '}
            <button type="button" className="link-button" onClick={() => setNotice(null)}>
              Dismiss
            </button>
          </p>
        ) : null}

        {data ? (
          <ResultCount
            total={data.page.total}
            page={data.page.number}
            size={data.page.size}
            pending={pending}
          />
        ) : null}

        {error && data ? <ErrorState inline requestId={error.requestId} onRetry={() => setRetryToken((n) => n + 1)} /> : null}

        {loading ? (
          <SkeletonGrid count={12} />
        ) : error && !data ? (
          <ErrorState requestId={error.requestId} onRetry={() => setRetryToken((n) => n + 1)} />
        ) : emptyKind ? (
          <EmptyState
            kind={emptyKind}
            query={state.q}
            filterCount={filters}
            onCopyIngest={() => void copyIngest()}
            onHealth={() => navigate('/health')}
            onClearSearch={() => update({ ...state, q: '', page: 1 }, true)}
            onClearFilters={() =>
              update({ ...state, category: '', tags: [], sourceAgents: [], status: DEFAULT_STATUS, page: 1 })
            }
          />
        ) : (
          <>
            <div className="template-grid" data-testid="template-grid">
              {cats.map((template) => (
                <TemplateCard key={template.id} template={template} />
              ))}
            </div>
            {data ? (
              <PaginationBar
                page={data.page.number}
                size={data.page.size}
                total={data.page.total}
                onPage={(page) => update({ ...state, page })}
                onSize={(size) => update({ ...state, size, page: 1 })}
              />
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}
