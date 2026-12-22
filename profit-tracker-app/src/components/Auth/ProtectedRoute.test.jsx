import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import '@testing-library/jest-dom/vitest';

vi.mock('../../context/AuthContext', () => ({ useAuth: () => ({ user: null, loading: false }) }));
const { default: ProtectedRoute } = await import('./ProtectedRoute');

const mount = (path) => render(
  <MemoryRouter initialEntries={[path]}>
    <Routes>
      <Route path="/login" element={<p>login page</p>} />
      <Route path="*" element={<ProtectedRoute><p>the app</p></ProtectedRoute>} />
    </Routes>
  </MemoryRouter>,
);

beforeEach(() => localStorage.clear());
afterEach(cleanup);

describe('ProtectedRoute', () => {
  it('remembers a friend invite link when signed out', () => {
    mount('/friends/join/abc');
    expect(screen.getByText('login page')).toBeInTheDocument();
    expect(localStorage.getItem('pt_friend_invite_path')).toBe('/friends/join/abc');
  });

  it('remembers nothing for other pages', () => {
    mount('/transactions');
    expect(screen.getByText('login page')).toBeInTheDocument();
    expect(localStorage.getItem('pt_friend_invite_path')).toBeNull();
  });
});
