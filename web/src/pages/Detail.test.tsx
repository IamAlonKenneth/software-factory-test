import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { Detail } from './Detail';
import { ToastProvider } from '../components/Toast';
import { AdminProvider } from '../lib/adminContext';
import { detail, errorResponse, jsonResponse, versionsResponse } from '../test/fixtures';

function mockApi(): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/versions?')) return jsonResponse(versionsResponse);
    if (url.match(/\/versions\/\d+$/)) return jsonResponse(detail.current_version);
    return jsonResponse(detail);
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function renderDetail(initialPath: string): void {
  render(
    <ToastProvider>
      <AdminProvider>
        <MemoryRouter initialEntries={[initialPath]}>
          <Routes>
            <Route path="/t/:slug/edit" element={<Detail />} />
            <Route path="/t/:slug/versions/:version" element={<Detail />} />
            <Route path="/t/:slug/:tab" element={<Detail />} />
          </Routes>
        </MemoryRouter>
      </AdminProvider>
    </ToastProvider>,
  );
}

describe('Detail', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    window.sessionStorage.clear();
  });

  it('renders the header and a sandboxed preview without allow-scripts', async () => {
    mockApi();
    renderDetail('/t/welcome-email/preview');

    expect(await screen.findByRole('heading', { name: 'Welcome Email' })).toBeInTheDocument();
    expect(screen.getByText('Subject: Welcome to {{product}}!')).toBeInTheDocument();

    const frame = screen.getByTitle('Preview of Welcome Email, version 4');
    expect(frame.tagName).toBe('IFRAME');
    expect(frame).toHaveAttribute('sandbox', '');
    expect(frame.getAttribute('sandbox')).not.toContain('allow-scripts');
    expect(frame.getAttribute('sandbox')).not.toContain('allow-same-origin');
    expect(frame).toHaveAttribute('referrerpolicy', 'no-referrer');
  });

  it('renders each of the four tabs', async () => {
    mockApi();
    const user = userEvent.setup();
    renderDetail('/t/welcome-email/preview');

    await screen.findByRole('heading', { name: 'Welcome Email' });
    expect(screen.getAllByRole('tab')).toHaveLength(4);

    await user.click(screen.getByRole('tab', { name: 'Source' }));
    const source = await screen.findByRole('region', { name: 'Template HTML source' });
    expect(source).toHaveTextContent('Welcome, {{firstName}}');

    await user.click(screen.getByRole('tab', { name: 'Variables' }));
    expect(await screen.findByText('firstName')).toBeInTheDocument();
    expect(screen.getByText('required')).toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: 'Versions' }));
    expect(await screen.findByText('Version history')).toBeInTheDocument();
    expect(screen.getByLabelText('Version 4, current version')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Load older versions' })).toBeInTheDocument();
  });

  it('renders a pinned historical version with a banner', async () => {
    mockApi();
    renderDetail('/t/welcome-email/versions/3');

    expect(await screen.findByText(/This is not the current version/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to latest' })).toBeInTheDocument();
  });

  it('offers "Search templates" on a missing template instead of retrying the same slug (BUG-6)', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => errorResponse(404, 'not_found', 'No template with slug nope.')),
    );
    renderDetail('/t/nope/preview');

    expect(await screen.findByRole('heading', { name: "That template doesn't exist" })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Search templates' })).toHaveAttribute('href', '/t');
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  });
});
