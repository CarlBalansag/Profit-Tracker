import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import DashboardNotes from './DashboardNotes';
import { DASHBOARD_NOTE_SAVE_DELAY_MS, editedLabel } from '../../hooks/useDashboardNote';

const api = vi.hoisted(() => ({ calls: [], respond: null }));
vi.mock('../../hooks/useApi', () => ({
  apiFetch: (path, options = {}) => {
    api.calls.push({ path, method: options.method || 'GET', body: options.body ? JSON.parse(options.body) : undefined });
    return api.respond(path, options);
  },
}));

const json = (status, body) => Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(body) });
const T1 = '2026-12-09T10:00:00.000Z';
const T2 = '2026-12-09T10:05:00.000Z';

let server;
function standardServer(initial = { body: '', updated_at: null }) {
  server = { ...initial };
  api.respond = (path, options) => {
    if (!options.method) return json(200, { note: server });
    const sent = JSON.parse(options.body);
    if (!sent.force && sent.base_updated_at !== server.updated_at) return json(409, { error: 'changed', note: server });
    server = { body: sent.body, updated_at: new Date(Date.parse(T2) + api.calls.length * 1000).toISOString() };
    return json(200, { note: server });
  };
}

const puts = () => api.calls.filter((c) => c.method === 'PUT');
const openDialog = async () => {
  fireEvent.click(screen.getByRole('button', { name: /^Notes/ }));
  return screen.findByRole('dialog', { name: 'Notes' });
};

beforeEach(() => {
  api.calls = [];
  localStorage.clear();
});
afterEach(() => cleanup());

describe('DashboardNotes', () => {
  it('loads the saved note, shows a dot, and autosaves after a pause', async () => {
    standardServer({ body: 'Restock TVs', updated_at: T1 });
    render(<DashboardNotes userId="u1" />);
    await screen.findByRole('button', { name: 'Notes (has notes)' });
    expect(screen.getByTestId('dashboard-notes-dot')).toBeInTheDocument();

    await openDialog();
    const box = screen.getByRole('textbox', { name: 'Your notes' });
    expect(box).toHaveValue('Restock TVs');

    fireEvent.change(box, { target: { value: 'Restock TVs\nCall buyer' } });
    expect(screen.getByText(/Saving/)).toBeInTheDocument();
    await waitFor(() => expect(puts()).toHaveLength(1), { timeout: DASHBOARD_NOTE_SAVE_DELAY_MS + 1000 });
    expect(puts()[0].body).toEqual({ body: 'Restock TVs\nCall buyer', base_updated_at: T1 });
    await screen.findByText(/Saved · Edited/);
  });

  it('saves right away on close instead of waiting', async () => {
    standardServer();
    render(<DashboardNotes userId="u1" />);
    await waitFor(() => expect(api.calls).toHaveLength(1));
    expect(screen.queryByTestId('dashboard-notes-dot')).toBeNull();
    await openDialog();
    fireEvent.change(screen.getByRole('textbox', { name: 'Your notes' }), { target: { value: 'first note' } });
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(puts()).toHaveLength(1));
    expect(puts()[0].body).toEqual({ body: 'first note', base_updated_at: null });
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => expect(server.body).toBe('first note'));
  });

  it('keeps the text when a save fails, and a retry sends it', async () => {
    standardServer();
    const ok = api.respond;
    render(<DashboardNotes userId="u1" />);
    await waitFor(() => expect(api.calls).toHaveLength(1));
    await openDialog();
    api.respond = (path, options) => (options.method ? Promise.reject(new Error('offline')) : ok(path, options));
    fireEvent.change(screen.getByRole('textbox', { name: 'Your notes' }), { target: { value: 'do not lose me' } });
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(puts()).toHaveLength(1));
    // Still in this browser after the failed save.
    await waitFor(() => expect(JSON.parse(localStorage.getItem('dashboard_note:u1')).draft).toBe('do not lose me'));

    api.respond = ok;
    await openDialog();
    expect(screen.getByRole('textbox', { name: 'Your notes' })).toHaveValue('do not lose me');
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(server.body).toBe('do not lose me'));
  });

  it('sends text left unsaved last time once the note loads', async () => {
    localStorage.setItem('dashboard_note:u1', JSON.stringify({ saved: { body: 'old', updated_at: T1 }, draft: 'old + typed offline' }));
    standardServer({ body: 'old', updated_at: T1 });
    render(<DashboardNotes userId="u1" />);
    await waitFor(() => expect(server.body).toBe('old + typed offline'), { timeout: DASHBOARD_NOTE_SAVE_DELAY_MS + 1500 });
  });

  it('asks which text to keep when another device saved in between', async () => {
    localStorage.setItem('dashboard_note:u1', JSON.stringify({ saved: { body: 'old', updated_at: T1 }, draft: 'typed on phone' }));
    standardServer({ body: 'typed on laptop', updated_at: T2 });
    render(<DashboardNotes userId="u1" />);
    await openDialog();
    expect(await screen.findByText('Changed on another device')).toBeInTheDocument();
    expect(puts()).toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: 'Keep both' }));
    await waitFor(() => expect(server.body).toBe('typed on laptop\n\ntyped on phone'));
    expect(screen.getByRole('textbox', { name: 'Your notes' })).toHaveValue('typed on laptop\n\ntyped on phone');
  });

  it('can use the other device\'s text or keep this one', async () => {
    localStorage.setItem('dashboard_note:u1', JSON.stringify({ saved: { body: 'old', updated_at: T1 }, draft: 'mine' }));
    standardServer({ body: 'theirs', updated_at: T2 });
    const view = render(<DashboardNotes userId="u1" />);
    await openDialog();
    fireEvent.click(await screen.findByRole('button', { name: 'Use the other' }));
    expect(screen.getByRole('textbox', { name: 'Your notes' })).toHaveValue('theirs');
    expect(puts()).toHaveLength(0);
    view.unmount();
    cleanup();

    localStorage.setItem('dashboard_note:u1', JSON.stringify({ saved: { body: 'old', updated_at: T1 }, draft: 'mine' }));
    api.calls = [];
    render(<DashboardNotes userId="u1" />);
    await openDialog();
    fireEvent.click(await screen.findByRole('button', { name: 'Keep this one' }));
    await waitFor(() => expect(server.body).toBe('mine'));
    expect(puts()[0].body).toEqual({ body: 'mine', force: true });
  });

  it('closes on Escape and saves', async () => {
    standardServer();
    render(<DashboardNotes userId="u1" />);
    await waitFor(() => expect(api.calls).toHaveLength(1));
    const dialog = await openDialog();
    fireEvent.change(screen.getByRole('textbox', { name: 'Your notes' }), { target: { value: 'esc' } });
    await act(async () => { fireEvent.keyDown(dialog, { key: 'Escape' }); });
    await waitFor(() => expect(server.body).toBe('esc'));
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('editedLabel', () => {
  const now = Date.parse('2026-12-09T12:00:00Z');
  it('reads naturally', () => {
    expect(editedLabel(null, now)).toBeNull();
    expect(editedLabel('2026-12-09T11:59:40Z', now)).toBe('Edited just now');
    expect(editedLabel('2026-12-09T11:55:00Z', now)).toBe('Edited 5 min ago');
    expect(editedLabel('2026-12-09T09:00:00Z', now)).toBe('Edited 3 h ago');
    expect(editedLabel('2026-12-01T09:00:00Z', now)).toMatch(/^Edited Dec 1, /);
  });
});
