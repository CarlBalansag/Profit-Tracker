import '@testing-library/jest-dom/vitest';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import ReportIssue from './ReportIssue';
import { notePage, recentErrors, reportClientError, _resetErrorReporter } from '../utils/errorReporter';
import { CURRENT_VERSION } from '../data/changelog';

const renderPage = () => render(
  <MemoryRouter initialEntries={['/report-issue']}>
    <Routes>
      <Route path="/report-issue" element={<ReportIssue />} />
      <Route path="/add-sale" element={<p>Record Sale page</p>} />
    </Routes>
  </MemoryRouter>,
);

const reply = (status, body) => ({ ok: status < 400, status, json: async () => body });

beforeEach(() => {
  _resetErrorReporter();
  notePage('/add-sale');
  notePage('/report-issue'); // the page itself is never "where you were"
  globalThis.fetch = vi.fn(async () => reply(201, { ok: true }));
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe('Report an issue', () => {
  it('lists what goes with the message, including recent errors', () => {
    reportClientError({ kind: 'crash', message: 'TypeError: boom' });
    renderPage();
    expect(screen.getByText(/the page you were on \(Record sale\)/)).toBeInTheDocument();
    expect(screen.getByText(new RegExp(`v${CURRENT_VERSION.replace('.', '\\.')}`))).toBeInTheDocument();
    expect(screen.getByText(/the last error the app hit here/)).toBeInTheDocument();
    expect(screen.getByRole('list', { name: 'Recent errors' })).toHaveTextContent('TypeError: boom');
  });

  it("won't send an empty report", () => {
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: /Send report/ }));
    expect(screen.getByRole('alert')).toHaveTextContent('Say what went wrong.');
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it('sends the message with the page, version and recent errors, then thanks you', async () => {
    reportClientError({ kind: 'save-failed', status: 503, method: 'POST', path: '/api/sales', message: 'Server answered 503' });
    renderPage();
    fireEvent.change(screen.getByLabelText(/What happened/), { target: { value: '  Save did nothing  ' } });
    fireEvent.click(screen.getByRole('button', { name: /Send report/ }));
    await screen.findByText('Thanks, your report was sent.');
    const [url, options] = globalThis.fetch.mock.calls[0];
    expect(url).toMatch(/\/api\/error-reports$/);
    expect(options.method).toBe('POST');
    expect(options.headers['X-Requested-With']).toBe('XMLHttpRequest');
    const body = JSON.parse(options.body);
    expect(body).toMatchObject({ description: 'Save did nothing', page: '/add-sale', app_version: CURRENT_VERSION });
    expect(body.recent_errors[0].message).toContain('503 POST /api/sales');

    fireEvent.click(screen.getByRole('button', { name: 'Back to Record sale' }));
    expect(screen.getByText('Record Sale page')).toBeInTheDocument();
  });

  it("shows the server's message and keeps the text when sending fails", async () => {
    globalThis.fetch = vi.fn(async () => reply(429, { error: 'Too many reports in a short time. Try again in a few minutes.' }));
    renderPage();
    fireEvent.change(screen.getByLabelText(/What happened/), { target: { value: 'Broken' } });
    fireEvent.click(screen.getByRole('button', { name: /Send report/ }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Too many reports'));
    expect(screen.getByLabelText(/What happened/)).toHaveValue('Broken');
    expect(screen.getByRole('button', { name: /Send report/ })).toBeEnabled();
  });

  it('says to check the connection when the server cannot be reached', async () => {
    globalThis.fetch = vi.fn(async () => { throw new TypeError('Failed to fetch'); });
    renderPage();
    fireEvent.change(screen.getByLabelText(/What happened/), { target: { value: 'Broken' } });
    fireEvent.click(screen.getByRole('button', { name: /Send report/ }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent("Couldn't reach the server"));
  });
});

describe('error reporter', () => {
  it('keeps the last five errors, newest first, and skips noise', () => {
    for (let i = 1; i <= 7; i += 1) reportClientError({ kind: 'unhandled', message: `Error ${i}` });
    reportClientError({ kind: 'unhandled', message: 'ResizeObserver loop completed with undelivered notifications.' });
    reportClientError({ kind: 'network', message: 'x', path: '/api/error-reports/client' });
    const list = recentErrors();
    expect(list).toHaveLength(5);
    expect(list[0].message).toBe('Error 7');
    expect(list[4].message).toBe('Error 3');
  });

  it('notes a failed save from apiFetch', async () => {
    const { apiFetch } = await import('../hooks/useApi');
    globalThis.fetch = vi.fn(async () => reply(502, {}));
    await apiFetch('/api/sales', { method: 'POST', body: '{}' });
    globalThis.fetch = vi.fn(async () => reply(502, {}));
    await apiFetch('/api/sales'); // a read is not a save
    expect(recentErrors()).toHaveLength(1);
    expect(recentErrors()[0]).toMatchObject({ kind: 'save-failed' });
    expect(recentErrors()[0].message).toContain('502 POST /api/sales');
  });
});
