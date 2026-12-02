import type {
  ListResponse,
  TemplateDetail,
  TemplateSummary,
  VersionSummary,
  VersionsResponse,
} from '../lib/api';

export const summary: TemplateSummary = {
  id: '11111111-1111-4111-8111-111111111111',
  slug: 'welcome-email',
  name: 'Welcome Email',
  description: 'Sent immediately after signup.',
  category: 'welcome',
  tags: ['onboarding', 'signup'],
  status: 'active',
  source_agent: 'copy-agent',
  current_version: {
    version: 4,
    subject: 'Welcome to {{product}}!',
    thumbnail_url: null,
  },
  updated_at: '2026-12-03T00:02:00.000Z',
};

export const detail: TemplateDetail = {
  id: summary.id,
  slug: summary.slug,
  name: summary.name,
  description: summary.description,
  category: summary.category,
  tags: summary.tags,
  status: 'active',
  source_agent: summary.source_agent,
  created_at: '2026-11-28T09:14:00.000Z',
  updated_at: summary.updated_at,
  current_version: {
    id: '22222222-2222-4222-8222-222222222222',
    version: 4,
    subject: 'Welcome to {{product}}!',
    preheader: 'Your account is ready',
    html: '<!doctype html><html><body><h1>Welcome, {{firstName}}</h1></body></html>',
    preview_html:
      '<!doctype html><html><body style="margin:0"><h1>Welcome, Ada</h1></body></html>',
    plain_text: 'Welcome, Ada!',
    variables: [
      { name: 'firstName', required: true, example: 'Ada' },
      { name: 'product', required: false, example: 'Acme' },
    ],
    thumbnail_url: null,
    content_hash: 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0a1b2',
    created_at: '2026-12-03T00:02:00.000Z',
  },
  version_count: 4,
};

export const listResponse: ListResponse = {
  data: [summary],
  page: { number: 1, size: 24, total: 1, has_more: false },
};

export const emptyListResponse: ListResponse = {
  data: [],
  page: { number: 1, size: 24, total: 0, has_more: false },
};

export const versionRows: VersionSummary[] = [
  {
    id: '22222222-2222-4222-8222-222222222222',
    version: 4,
    subject: 'Welcome to {{product}}!',
    content_hash: 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0a1b2',
    thumbnail_url: null,
    created_at: '2026-12-03T00:02:00.000Z',
    is_current: true,
  },
  {
    id: '33333333-3333-4333-8333-333333333333',
    version: 3,
    subject: 'Welcome aboard',
    content_hash: 'b1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0a1b2b1',
    thumbnail_url: null,
    created_at: '2026-11-30T12:00:00.000Z',
    is_current: false,
  },
];

export const versionsResponse: VersionsResponse = {
  data: versionRows,
  pagination: { next_cursor: 'cursor-abc', has_more: true },
};

export function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => null },
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

export function errorResponse(
  status: number,
  code: string,
  message = 'Request failed.',
): Response {
  return jsonResponse({ error: { code, message, request_id: 'req_test_123' } }, status);
}
