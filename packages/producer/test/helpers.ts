import type { TemplateInput } from '../src/types.js';

export const BASE = 'http://127.0.0.1:3000/api/v1';
export const KEY = 'tg_test_key_0123456789abcdef'; // gitleaks:allow — synthetic test key, authenticates nowhere

export const input = (overrides: Partial<TemplateInput> = {}): TemplateInput => ({
  slug: 'welcome-email',
  name: 'Welcome Email',
  html: '<!doctype html><html><head><title>Welcome to {{product}}!</title></head><body>Hi</body></html>',
  sourceAgent: 'lifecycle-bot',
  tags: ['onboarding'],
  ...overrides,
});

export const okBody = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  template_id: '11111111-2222-4333-8444-555555555555',
  slug: 'welcome-email',
  version: 1,
  url: 'http://127.0.0.1:5173/t/welcome-email',
  thumbnail_url: null,
  status: 'draft',
  replayed: false,
  content_hash: 'a'.repeat(64),
  ...overrides,
});

export const json = (
  body: unknown,
  status = 200,
  headers: Record<string, string> = {},
): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', 'x-request-id': 'req_test', ...headers },
  });

export interface Call {
  url: string;
  init: RequestInit;
  headers: Record<string, string>;
}

/** Recording stub fetch: each handler is consumed in order; the last repeats. */
export function stubFetch(handlers: Array<() => Response | Promise<Response>>): {
  calls: Call[];
  fetchImpl: typeof fetch;
} {
  const calls: Call[] = [];
  let index = 0;
  const fetchImpl = (async (arg: string | URL | Request, init?: RequestInit) => {
    const headers = (init?.headers ?? {}) as Record<string, string>;
    calls.push({ url: String(arg), init: init ?? {}, headers: { ...headers } });
    const handler = handlers[Math.min(index, handlers.length - 1)];
    index += 1;
    if (!handler) throw new Error('stubFetch: no handler');
    return handler();
  }) as typeof fetch;
  return { calls, fetchImpl };
}

export const noWait = async (): Promise<void> => {};
