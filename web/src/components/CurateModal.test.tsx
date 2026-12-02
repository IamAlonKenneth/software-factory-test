import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { CurateModal } from './CurateModal';
import { ToastProvider } from './Toast';
import { detail, errorResponse, jsonResponse } from '../test/fixtures';

function renderModal(overrides: Partial<Parameters<typeof CurateModal>[0]> = {}) {
  const props = {
    template: detail,
    onClose: vi.fn(),
    onOptimistic: vi.fn(),
    onRollback: vi.fn(),
    onSaved: vi.fn(),
    ...overrides,
  };
  render(
    <ToastProvider>
      <CurateModal {...props} />
    </ToastProvider>,
  );
  return props;
}

describe('CurateModal', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('validates that the name is required before sending a request', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const user = userEvent.setup();
    renderModal();

    const name = screen.getByLabelText('Name');
    await user.clear(name);
    await user.click(screen.getByRole('button', { name: 'Save changes' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Name is required.');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Name')).toHaveValue('');
  });

  it('applies an optimistic update and rolls it back when the PATCH is rejected', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => errorResponse(400, 'invalid_request', 'Rename refused.')));
    const user = userEvent.setup();
    const props = renderModal();

    const name = screen.getByLabelText('Name');
    await user.clear(name);
    await user.type(name, 'Welcome Email v2');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));

    await waitFor(() => expect(props.onRollback).toHaveBeenCalledTimes(1));
    expect(props.onOptimistic).toHaveBeenCalledWith({ name: 'Welcome Email v2' });
    expect(props.onSaved).not.toHaveBeenCalled();
    expect(screen.getByLabelText('Name')).toHaveValue('Welcome Email v2');
    expect((await screen.findAllByText(/Your edits are still here/)).length).toBeGreaterThan(0);
  });

  it('saves changed fields and closes on success', async () => {
    const updated = { ...detail, name: 'Welcome Email v2' };
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(updated)));
    const user = userEvent.setup();
    const props = renderModal();

    const name = screen.getByLabelText('Name');
    await user.clear(name);
    await user.type(name, 'Welcome Email v2');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));

    await waitFor(() => expect(props.onSaved).toHaveBeenCalledWith(updated));
    expect(props.onOptimistic).toHaveBeenCalledWith({ name: 'Welcome Email v2' });
    expect(props.onRollback).not.toHaveBeenCalled();
    expect(props.onClose).toHaveBeenCalled();
  });
});
