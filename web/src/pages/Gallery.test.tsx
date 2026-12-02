import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { Gallery } from './Gallery';
import { ToastProvider } from '../components/Toast';
import { emptyListResponse, jsonResponse, listResponse } from '../test/fixtures';

function renderGallery(initialPath: string): void {
  render(
    <ToastProvider>
      <MemoryRouter initialEntries={[initialPath]}>
        <Routes>
          <Route path="/" element={<Gallery />} />
          <Route path="/t" element={<Gallery />} />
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

  it('renders the empty-library state when no templates exist and no filters are set', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(emptyListResponse)));
    renderGallery('/');

    expect(await screen.findByRole('heading', { name: 'No templates yet' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy ingest example' })).toBeInTheDocument();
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
