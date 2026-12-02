import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Link, Navigate, useLocation, useNavigate, useParams } from 'react-router-dom';
import {
  ApiClientError,
  getTemplate,
  getVersion,
  listVersions,
  type CuratePatch,
  type TemplateDetail,
  type VersionDetail,
  type VersionSummary,
} from '../lib/api';
import { useAdmin } from '../lib/adminContext';
import {
  copyText,
  downloadBlob,
  formatBytes,
  formatDate,
  formatDateTime,
  relativeTime,
  shortHash,
} from '../lib/format';
import { CurateModal } from '../components/CurateModal';
import { ErrorState } from '../components/ErrorState';
import { PreviewFrame } from '../components/PreviewFrame';
import { SourceViewer } from '../components/SourceViewer';
import { StatusBadge } from '../components/StatusBadge';
import { Tabs, type DetailTab } from '../components/Tabs';
import { useToast } from '../components/Toast';
import { VariablesTable } from '../components/VariablesTable';
import { VersionList } from '../components/VersionList';

const VALID_TABS: DetailTab[] = ['preview', 'source', 'variables', 'versions'];

function MetaRow({
  label,
  value,
  copyValue,
  copyLabel,
}: {
  label: string;
  value: ReactNode;
  copyValue?: string;
  copyLabel?: string;
}): JSX.Element {
  const toast = useToast();
  const copy = async (): Promise<void> => {
    if (!copyValue) return;
    const ok = await copyText(copyValue);
    toast.push(ok ? (copyLabel ?? 'Copied') : "Couldn't access the clipboard.", ok ? 'success' : 'error');
  };
  return (
    <div className="meta-row">
      <dt>{label}</dt>
      <dd>
        <span className="meta-value">{value}</span>
        {copyValue ? (
          <button
            type="button"
            className="icon-button meta-copy"
            aria-label={`Copy ${label.toLowerCase()}`}
            onClick={() => void copy()}
          >
            ⧉
          </button>
        ) : null}
      </dd>
    </div>
  );
}

export function Detail(): JSX.Element {
  const { slug = '', tab: rawTab, version: versionParam } = useParams();
  const tab = (VALID_TABS.includes(rawTab as DetailTab) ? rawTab : 'preview') as DetailTab;
  const location = useLocation();
  const navigate = useNavigate();
  const toast = useToast();
  const { isAdmin } = useAdmin();
  const isEdit = location.pathname.endsWith('/edit');

  const [template, setTemplate] = useState<TemplateDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<ApiClientError | null>(null);
  const [retryToken, setRetryToken] = useState(0);
  const rollbackRef = useRef<TemplateDetail | null>(null);

  const [pinned, setPinned] = useState<VersionDetail | null>(null);
  const [pinnedError, setPinnedError] = useState<ApiClientError | null>(null);
  const [pinnedLoading, setPinnedLoading] = useState(Boolean(versionParam));

  const [versions, setVersions] = useState<VersionSummary[]>([]);
  const [versionsLoading, setVersionsLoading] = useState(false);
  const [versionsMore, setVersionsMore] = useState(false);
  const [versionsLoadingMore, setVersionsLoadingMore] = useState(false);
  const [cursor, setCursor] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    getTemplate(slug, controller.signal)
      .then((detail) => {
        if (!active) return;
        setTemplate(detail);
        setLoading(false);
      })
      .catch((caught: unknown) => {
        if (!active || (caught as Error).name === 'AbortError') return;
        setError(
          caught instanceof ApiClientError
            ? caught
            : new ApiClientError('The server did not respond.', { code: 'network_error' }),
        );
        setLoading(false);
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [slug, retryToken]);

  // Pinned snapshot. If the requested version is current, canonicalize to the tab URL.
  useEffect(() => {
    if (!versionParam) {
      setPinned(null);
      setPinnedError(null);
      setPinnedLoading(false);
      return;
    }
    if (!template) return;
    const requested = Number.parseInt(versionParam, 10);
    if (!Number.isFinite(requested) || requested < 1) {
      setPinnedError(new ApiClientError('Version not found.', { code: 'not_found', status: 404 }));
      setPinnedLoading(false);
      return;
    }
    if (template.current_version && template.current_version.version === requested) {
      navigate(`/t/${encodeURIComponent(slug)}/${tab}`, { replace: true });
      return;
    }
    let active = true;
    const controller = new AbortController();
    setPinnedLoading(true);
    setPinnedError(null);
    getVersion(slug, requested, controller.signal)
      .then((detail) => {
        if (!active) return;
        setPinned(detail);
        setPinnedLoading(false);
      })
      .catch((caught: unknown) => {
        if (!active || (caught as Error).name === 'AbortError') return;
        setPinnedError(
          caught instanceof ApiClientError
            ? caught
            : new ApiClientError('The server did not respond.', { code: 'network_error' }),
        );
        setPinnedLoading(false);
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [versionParam, template, navigate, slug, tab]);

  // Version history lazily loads when the Versions tab is active.
  useEffect(() => {
    if (tab !== 'versions' || versionParam) return;
    let active = true;
    const controller = new AbortController();
    setVersionsLoading(true);
    listVersions(slug, null, 20, controller.signal)
      .then((response) => {
        if (!active) return;
        setVersions(response.data);
        setCursor(response.pagination.next_cursor);
        setVersionsMore(response.pagination.has_more);
        setVersionsLoading(false);
      })
      .catch(() => {
        if (!active) return;
        setVersionsLoading(false);
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [tab, slug, versionParam]);

  const loadOlder = async (): Promise<void> => {
    if (!cursor || versionsLoadingMore) return;
    setVersionsLoadingMore(true);
    try {
      const response = await listVersions(slug, cursor, 20);
      setVersions((current) => [...current, ...response.data]);
      setCursor(response.pagination.next_cursor);
      setVersionsMore(response.pagination.has_more);
    } catch {
      toast.push("Couldn't load older versions.", 'error');
    } finally {
      setVersionsLoadingMore(false);
    }
  };

  const content = pinned ?? template?.current_version ?? null;
  const displayVersion = content?.version ?? 0;

  const manifest = useMemo(() => {
    if (!template || !content) return '';
    return JSON.stringify(
      {
        schema: 'manifest.v1',
        slug: template.slug,
        name: template.name,
        version: content.version,
        subject: content.subject,
        preheader: content.preheader,
        variables: content.variables.map((variable) => ({
          name: variable.name,
          required: variable.required ?? false,
          example: variable.example ?? null,
        })),
        content_hash: content.content_hash,
        source_agent: template.source_agent,
        exported_at: new Date().toISOString(),
      },
      null,
      2,
    );
  }, [template, content]);

  if (isEdit && !isAdmin) {
    const returnTo = `${location.pathname}${location.search}`;
    return <Navigate to={`/login?return_to=${encodeURIComponent(returnTo)}`} replace />;
  }

  if (loading) {
    return (
      <div className="content-region detail-region" aria-busy="true">
        <div className="skeleton skeleton-line skeleton-line-title detail-skeleton-title" />
        <div className="skeleton skeleton-line skeleton-line-short" />
        <div className="skeleton skeleton-block detail-skeleton-block" />
      </div>
    );
  }

  if (error) {
    if (error.code === 'not_found') {
      return (
        <div className="content-region">
          <ErrorState
            title="That template doesn't exist"
            body="The slug may be mistyped, or the template was never published."
            requestId={error.requestId}
          />
          <p className="center-actions">
            <Link className="button button-primary" to="/t">
              Search templates
            </Link>
            <Link className="button button-secondary" to="/">
              Go to gallery
            </Link>
          </p>
        </div>
      );
    }
    return (
      <div className="content-region">
        <ErrorState requestId={error.requestId} onRetry={() => setRetryToken((value) => value + 1)} />
      </div>
    );
  }

  if (!template) return <div className="content-region" />;

  const copyHtml = async (): Promise<void> => {
    if (!content) return;
    const ok = await copyText(content.html);
    toast.push(
      ok ? `HTML copied — v${content.version}, ${formatBytes(new Blob([content.html]).size)}` : "Couldn't access the clipboard.",
      ok ? 'success' : 'error',
    );
  };

  const downloadHtml = (): void => {
    if (!content) return;
    downloadBlob(content.html, `${template.slug}-v${content.version}.html`, 'text/html;charset=utf-8');
    toast.push(
      `Downloaded ${template.slug}-v${content.version}.html (${formatBytes(new Blob([content.html]).size)})`,
      'success',
    );
  };

  const copyManifest = async (): Promise<void> => {
    const ok = await copyText(manifest);
    toast.push(
      ok ? `Manifest copied — JSON, ${formatBytes(new Blob([manifest]).size)}` : "Couldn't access the clipboard.",
      ok ? 'success' : 'error',
    );
  };

  const applyOptimistic = (patch: CuratePatch): void => {
    rollbackRef.current = template;
    setTemplate((current) => (current ? { ...current, ...patch } : current));
  };

  const patchVersionLabel = versionParam && pinned ? `v${pinned.version}` : null;

  return (
    <div className="content-region detail-region">
      <nav className="breadcrumb" aria-label="Breadcrumb">
        <Link to="/">Gallery</Link>
        <span aria-hidden="true">/</span>
        {template.category ? (
          <Link
            to={`/t?category=${encodeURIComponent(template.category)}${
              template.status === 'archived' ? '&status=archived' : ''
            }`}
          >
            {template.category}
          </Link>
        ) : (
          <span>Uncategorized</span>
        )}
        <span aria-hidden="true">/</span>
        <span aria-current="page">{template.name}</span>
        {patchVersionLabel ? (
          <>
            <span aria-hidden="true">/</span>
            <span>{patchVersionLabel} (historical)</span>
          </>
        ) : null}
      </nav>

      {pinned ? (
        <div className="historical-banner" role="status">
          <span>
            Viewing v{pinned.version}, published {formatDate(pinned.created_at)}. This is not the
            current version.
          </span>
          <Link className="button button-secondary" to={`/t/${encodeURIComponent(slug)}/${tab}`}>
            Back to latest
          </Link>
        </div>
      ) : null}

      <header className="detail-header">
        <div className="title-block">
          <div className="title-line">
            <h1 title={template.name}>{template.name}</h1>
            <StatusBadge status={template.status} />
            {displayVersion > 0 ? (
              <Link
                className="version-pill"
                to={`/t/${encodeURIComponent(slug)}/versions`}
                title={`Version ${displayVersion} · ${relativeTime(content?.created_at ?? null)} by ${template.source_agent}`}
              >
                v{displayVersion}
                {pinned ? ' · historical' : ''}
              </Link>
            ) : null}
          </div>
          {content?.subject ? <p className="subject-line">Subject: {content.subject}</p> : null}
          {template.description ? <p className="detail-description">{template.description}</p> : null}
        </div>
        <div className="detail-actions">
          <details className="export-menu">
            <summary className="button button-primary">Export ▾</summary>
            <div className="menu-panel">
              <button type="button" className="menu-item" onClick={downloadHtml}>
                {pinned ? `Download v${pinned.version} HTML` : 'Download HTML'}
              </button>
              <button type="button" className="menu-item" onClick={() => void copyHtml()}>
                Copy HTML
              </button>
              <button type="button" className="menu-item" onClick={() => void copyManifest()}>
                Copy manifest
              </button>
            </div>
          </details>
          {isAdmin ? (
            <Link className="button button-secondary" to={`/t/${encodeURIComponent(slug)}/edit`}>
              Edit details
            </Link>
          ) : null}
        </div>
      </header>

      {template.status === 'archived' ? (
        <p className="archived-banner">
          This template is archived. It is hidden from the default gallery.
        </p>
      ) : null}

      {pinnedError ? (
        <ErrorState
          title="Version not found"
          body={`Version ${versionParam} doesn't exist for this template.`}
          requestId={pinnedError.requestId}
        />
      ) : pinnedLoading ? (
        <div className="skeleton skeleton-block detail-skeleton-block" aria-busy="true" />
      ) : (
        <>
          {!pinned ? <Tabs slug={slug} active={tab} /> : null}

          <div className={`detail-body${pinned ? ' is-pinned' : ''}`}>
            <div className="tab-panel">
              {!content ? (
                <p className="panel-empty">This template has no published version yet.</p>
              ) : tab === 'preview' || pinned ? (
                <PreviewFrame
                  html={content.preview_html}
                  name={template.name}
                  version={content.version}
                />
              ) : null}

              {content && tab === 'source' && !pinned ? (
                <SourceViewer
                  html={content.html}
                  plainText={content.plain_text}
                  slug={template.slug}
                  version={content.version}
                />
              ) : null}

              {content && tab === 'variables' && !pinned ? (
                <VariablesTable variables={content.variables} />
              ) : null}

              {tab === 'versions' && !pinned ? (
                <VersionList
                  slug={slug}
                  versions={versions}
                  loading={versionsLoading}
                  loadingMore={versionsLoadingMore}
                  hasMore={versionsMore}
                  onLoadMore={() => void loadOlder()}
                />
              ) : null}

              {pinned && content ? (
                <SourceViewer
                  html={content.html}
                  plainText={content.plain_text}
                  slug={template.slug}
                  version={content.version}
                />
              ) : null}
            </div>

            <aside className="meta-panel" aria-label="Template metadata">
              <dl>
                <MetaRow label="Status" value={<StatusBadge status={template.status} />} />
                <MetaRow label="Category" value={template.category || '—'} />
                <MetaRow
                  label="Tags"
                  value={template.tags.length > 0 ? template.tags.join(', ') : '—'}
                />
                <MetaRow label="Source agent" value={template.source_agent} />
                <MetaRow
                  label="Current version"
                  value={
                    template.current_version
                      ? `v${template.current_version.version} · ${relativeTime(template.current_version.created_at)}`
                      : '—'
                  }
                />
                <MetaRow
                  label="Content hash"
                  value={content ? <code>{shortHash(content.content_hash)}</code> : '—'}
                  copyValue={content?.content_hash}
                  copyLabel="Content hash copied"
                />
                <MetaRow label="Created" value={formatDateTime(template.created_at)} />
                <MetaRow label="Updated" value={formatDateTime(template.updated_at)} />
                <MetaRow
                  label="Slug"
                  value={<code>{template.slug}</code>}
                  copyValue={template.slug}
                  copyLabel="Slug copied"
                />
                <MetaRow
                  label="Template ID"
                  value={<code>{shortHash(template.id)}</code>}
                  copyValue={template.id}
                  copyLabel="Template ID copied"
                />
              </dl>
            </aside>
          </div>
        </>
      )}

      {isEdit && isAdmin ? (
        <CurateModal
          template={template}
          categories={Array.from(new Set([template.category].filter(Boolean)))}
          onClose={() => navigate(`/t/${encodeURIComponent(slug)}/${tab}`, { replace: true })}
          onOptimistic={applyOptimistic}
          onRollback={() => {
            if (rollbackRef.current) setTemplate(rollbackRef.current);
          }}
          onSaved={(detail) => setTemplate(detail)}
        />
      ) : null}
    </div>
  );
}

export function DetailRedirect(): JSX.Element {
  const { slug = '' } = useParams();
  return <Navigate to={`/t/${encodeURIComponent(slug)}/preview`} replace />;
}
