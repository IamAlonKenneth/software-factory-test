import type { GalleryState } from './urlState';

export type TemplateStatus = 'draft' | 'active' | 'archived';

export interface TemplateVariable {
  name: string;
  required?: boolean;
  example?: unknown;
}

export interface CurrentVersionSummary {
  version: number;
  subject: string;
  thumbnail_url: string | null;
}

export interface TemplateSummary {
  id: string;
  slug: string;
  name: string;
  description: string;
  category: string;
  tags: string[];
  status: TemplateStatus;
  source_agent: string;
  current_version: CurrentVersionSummary | null;
  updated_at: string | null;
}

export interface CurrentVersion {
  id: string;
  version: number;
  subject: string;
  preheader: string;
  html: string;
  preview_html: string;
  plain_text: string | null;
  variables: TemplateVariable[];
  thumbnail_url: string | null;
  content_hash: string;
  created_at: string | null;
}

export interface TemplateDetail {
  id: string;
  slug: string;
  name: string;
  description: string;
  category: string;
  tags: string[];
  status: TemplateStatus;
  source_agent: string;
  created_at: string | null;
  updated_at: string | null;
  current_version: CurrentVersion | null;
  version_count: number;
}

export interface VersionDetail {
  id: string;
  template_id: string;
  version: number;
  subject: string;
  preheader: string;
  html: string;
  preview_html: string;
  plain_text: string | null;
  variables: TemplateVariable[];
  thumbnail_url: string | null;
  content_hash: string;
  created_at: string | null;
}

export interface VersionSummary {
  id: string;
  version: number;
  subject: string;
  content_hash: string;
  thumbnail_url: string | null;
  created_at: string | null;
  is_current: boolean;
}

export interface PageMeta {
  number: number;
  size: number;
  total: number;
  has_more: boolean;
}

export interface ListResponse {
  data: TemplateSummary[];
  page: PageMeta;
}

export interface VersionsResponse {
  data: VersionSummary[];
  pagination: { next_cursor: string | null; has_more: boolean };
}

export interface HealthResponse {
  status: 'ok' | 'unavailable';
  version: string;
  checks: { database: string; object_storage: string };
  time: string;
}

export type CuratePatch = Partial<
  Pick<TemplateDetail, 'name' | 'description' | 'category' | 'tags' | 'status'>
>;

export class ApiClientError extends Error {
  readonly code: string;
  readonly status: number;
  readonly requestId: string | null;
  readonly details?: Record<string, unknown>;

  constructor(
    message: string,
    options: {
      code?: string;
      status?: number;
      requestId?: string | null;
      details?: Record<string, unknown>;
    } = {},
  ) {
    super(message);
    this.name = 'ApiClientError';
    this.code = options.code ?? 'internal';
    this.status = options.status ?? 0;
    this.requestId = options.requestId ?? null;
    this.details = options.details;
  }
}

const API_BASE = '/api/v1';
export const ADMIN_FLAG_KEY = 'tg.admin';

interface ErrorEnvelopeBody {
  error?: {
    code?: string;
    message?: string;
    request_id?: string;
    details?: Record<string, unknown>;
  };
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      credentials: 'include',
      headers:
        init.body === undefined ? init.headers : { 'content-type': 'application/json', ...init.headers },
      ...init,
    });
  } catch (error) {
    if ((error as Error).name === 'AbortError') throw error;
    throw new ApiClientError('The server did not respond.', { code: 'network_error' });
  }

  if (response.status === 204) return undefined as T;

  const text = await response.text();
  let body: unknown = null;
  if (text.length > 0) {
    try {
      body = JSON.parse(text);
    } catch {
      body = null;
    }
  }

  if (!response.ok) {
    const envelope = (body ?? {}) as ErrorEnvelopeBody;
    throw new ApiClientError(envelope.error?.message ?? `Request failed (${response.status}).`, {
      code: envelope.error?.code ?? 'internal',
      status: response.status,
      requestId: envelope.error?.request_id ?? response.headers.get('x-request-id'),
      details: envelope.error?.details,
    });
  }

  return body as T;
}

function queryString(params: Record<string, string | number | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== '') search.set(key, String(value));
  }
  const text = search.toString();
  return text ? `?${text}` : '';
}

export function listTemplates(state: GalleryState, signal?: AbortSignal): Promise<ListResponse> {
  const params = new URLSearchParams();
  if (state.q) params.set('q', state.q);
  if (state.category) params.set('category', state.category);
  for (const tag of state.tags) params.append('tag', tag);
  for (const agent of state.sourceAgents) params.append('source_agent', agent);
  // D1: the default view is active + draft (archived hidden). Repeated `status`
  // params are what the API accepts; `open` is the SPA-only union sentinel.
  if (state.status === 'open') {
    params.append('status', 'active');
    params.append('status', 'draft');
  } else {
    params.set('status', state.status);
  }
  if (state.sort !== 'updated_at') params.set('sort', state.sort);
  if (state.page > 1) params.set('page', String(state.page));
  if (state.size !== 24) params.set('size', String(state.size));
  const qs = params.toString();
  return request<ListResponse>(`/templates${qs ? `?${qs}` : ''}`, { signal });
}

export function getTemplate(slug: string, signal?: AbortSignal): Promise<TemplateDetail> {
  return request<TemplateDetail>(`/templates/${encodeURIComponent(slug)}`, { signal });
}

export function getVersion(
  slug: string,
  version: number,
  signal?: AbortSignal,
): Promise<VersionDetail> {
  return request<VersionDetail>(
    `/templates/${encodeURIComponent(slug)}/versions/${encodeURIComponent(String(version))}`,
    { signal },
  );
}

export function listVersions(
  slug: string,
  cursor: string | null = null,
  limit = 20,
  signal?: AbortSignal,
): Promise<VersionsResponse> {
  const params = new URLSearchParams({ limit: String(limit) });
  if (cursor) params.set('cursor', cursor);
  return request<VersionsResponse>(
    `/templates/${encodeURIComponent(slug)}/versions?${params.toString()}`,
    { signal },
  );
}

export function patchTemplate(slug: string, patch: CuratePatch): Promise<TemplateDetail> {
  return request<TemplateDetail>(`/templates/${encodeURIComponent(slug)}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
}

export async function login(password: string): Promise<void> {
  await request<{ ok: boolean }>('/auth/login', {
    method: 'POST',
    body: JSON.stringify({ password }),
  });
}

export async function logout(): Promise<void> {
  await request<{ ok: boolean }>('/auth/logout', { method: 'POST' });
}

/**
 * Readiness returns 503 with a full body when a dependency is down; that body is
 * the answer, not a failure (QA BUG-4). Only a transport/parse failure means the
 * API itself is unreachable.
 */
export async function getHealth(signal?: AbortSignal): Promise<HealthResponse> {
  let response: Response;
  try {
    response = await fetch(`${API_BASE}/health`, { credentials: 'include', signal });
  } catch (error) {
    if ((error as Error).name === 'AbortError') throw error;
    throw new ApiClientError('The server did not respond.', { code: 'network_error' });
  }

  const text = await response.text();
  let body: unknown = null;
  if (text.length > 0) {
    try {
      body = JSON.parse(text);
    } catch {
      body = null;
    }
  }

  if (response.status === 503 && body !== null && typeof body === 'object' && 'checks' in body) {
    return body as HealthResponse;
  }

  if (!response.ok) {
    const envelope = (body ?? {}) as ErrorEnvelopeBody;
    throw new ApiClientError(envelope.error?.message ?? `Request failed (${response.status}).`, {
      code: envelope.error?.code ?? 'internal',
      status: response.status,
      requestId: envelope.error?.request_id ?? response.headers.get('x-request-id'),
      details: envelope.error?.details,
    });
  }

  return body as HealthResponse;
}

/** Client-side admin marker. The session cookie is HttpOnly, so the SPA cannot
 * introspect it; see the deviation log in the task report. */
export function markAdminSession(active: boolean): void {
  if (typeof window === 'undefined') return;
  if (active) window.sessionStorage.setItem(ADMIN_FLAG_KEY, '1');
  else window.sessionStorage.removeItem(ADMIN_FLAG_KEY);
}

export function hasAdminSession(): boolean {
  if (typeof window === 'undefined') return false;
  return window.sessionStorage.getItem(ADMIN_FLAG_KEY) === '1';
}

export { queryString };
