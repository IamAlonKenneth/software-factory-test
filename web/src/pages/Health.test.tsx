import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { Health } from './Health';
import { jsonResponse } from '../test/fixtures';

const DEGRADED_503 = {
  status: 'unavailable',
  version: '1.0.0',
  checks: { database: 'degraded', object_storage: 'ok' },
  time: '2026-12-03T10:00:00.000Z',
};

function card(name: string): HTMLElement {
  const heading = screen.getByRole('heading', { name });
  const article = heading.closest('article');
  if (!article) throw new Error(`No card for ${name}`);
  return article;
}

describe('Health — per-check attribution (BUG-4)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('renders a 503 readiness body field by field instead of blaming the API', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(DEGRADED_503, 503)));
    render(<Health />);

    expect(await screen.findByText('Service degraded')).toBeInTheDocument();
    expect(card('API')).toHaveTextContent('Operational');
    expect(card('API')).not.toHaveTextContent('Unavailable');
    expect(card('Database')).toHaveTextContent('Degraded');
    expect(card('Object storage')).toHaveTextContent('Connected');
    expect(screen.queryByText('Health check failed')).not.toBeInTheDocument();
  });

  it('marks the API unavailable only when the request itself fails', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('connection refused');
      }),
    );
    render(<Health />);

    expect(await screen.findByText('Health check failed')).toBeInTheDocument();
    expect(card('API')).toHaveTextContent('Unavailable');
    expect(card('Database')).toHaveTextContent('Unknown');
    expect(card('Object storage')).toHaveTextContent('Unknown');
  });
});
