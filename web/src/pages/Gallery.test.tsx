import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { Gallery } from './Gallery';
import { ToastProvider } from '../components/Toast';
import { emptyListResponse, jsonResponse, listResponse, summary } from '../test/fixtures';

const draftSummary = {
  ...summary,
  id: '44444444-4444-4444-8444-444444444444',
  slug: 'fresh-draft',
  name: 'Fresh Draft',
  status: 'draft' as const,
};

function renderGallery(initialPath: string): void {
  render(
    <ToastProvider>
      <MemoryRouter initialEntries={[initialPath]}>
        <Routes>
          <Route path="/" element={<Gallery />} />
          <Route path="/t" element={<Gallery />} />
          <Route path="/health" element={<h1>System health stub</h1>} />
        </Routes>
      </MemoryRouter>
    </ToastProvider>,
  );
}

describe('Gallery', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('shows the skeleton grid while the first request is in flight', () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => undefined)));
    renderGallery('/');
    expect(screen.getByLabelText('Loading templates')).toBeInTheDocument();
    expect(screen.queryByText('Welcome Email')).not.toBeInTheDocument();
  });

  it('renders cards and the result count when the request resolves', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(listResponse)));
    renderGallery('/');

    expect(await screen.findByRole('heading', { name: 'Welcome Email' })).toBeInTheDocument();
    expect(screen.getByText('1 template · page 1 of 1')).toBeInTheDocument();
    expect(screen.getByText('copy-agent')).toBeInTheDocument();
  });

  it('requests and renders active + draft at the default URL (BUG-2 / D1)', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      const body = url.includes('size=100')
        ? { data: [draftSummary], page: { number: 1, size: 100, total: 1, has_more: false } }
        : { data: [draftSummary], page: { number: 1, size: 24, total: 1, has_more: false } };
      return jsonResponse(body);
    });
    vi.stubGlobal('fetch', fetchMock);
    renderGallery('/');

    expect(await screen.findByRole('heading', { name: 'Fresh Draft' })).toBeInTheDocument();
    const galleryCall = fetchMock.mock.calls
      .map((call) => String(call[0]))
      .find((url) => !url.includes('size=100'));
    expect(galleryCall).toContain('status=active');
    expect(galleryCall).toContain('status=draft');
    expect(screen.getByRole('button', { name: 'All active + draft' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });

  it('renders the empty-library state when no templates exist and no filters are set', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(emptyListResponse)));
    renderGallery('/');

    expect(await screen.findByRole('heading', { name: 'No templates yet' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy ingest example' })).toBeInTheDocument();
  });

  it('wires the empty-library "Check system health" button to /health (BUG-5)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(emptyListResponse)));
    const user = userEvent.setup();
    renderGallery('/');

    await screen.findByRole('heading', { name: 'No templates yet' });
    await user.click(screen.getByRole('button', { name: 'Check system health' }));
    expect(await screen.findByRole('heading', { name: 'System health stub' })).toBeInTheDocument();
  });

  it('renders the filtered-empty state naming the query', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(emptyListResponse)));
    renderGallery('/t?q=welcome%20v3');

    expect(
      await screen.findByRole('heading', { name: 'No templates match “welcome v3”' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Clear search' })).toBeInTheDocument();
  });

  it('renders an inline error with a retry action when the request fails', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ error: { code: 'internal', message: 'boom', request_id: 'req_1' } }, 500)),
    );
    renderGallery('/');

    expect(await screen.findByRole('alert')).toHaveTextContent("We couldn't load the gallery");
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });
});
