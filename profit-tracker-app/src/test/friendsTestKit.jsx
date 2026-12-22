// Shared by the Friends dialog tests: a stateful fake of the friends API
// behind apiFetch, and a mount helper with react-query and a router.
/* eslint-disable react-refresh/only-export-components -- test helper, never hot-reloaded */
import { render } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

export const reply = (body, status = 200) => Promise.resolve({ ok: status < 400, status, json: async () => body });

function Where() {
  const location = useLocation();
  return <p data-testid="where">{location.pathname}{location.search}</p>;
}

export function mountAt(element, path = '/friends') {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/friends" element={element} />
          <Route path="*" element={<Where />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

// The body a call sent, parsed.
export const sentBody = (apiFetch, method, path) => {
  const call = apiFetch.mock.calls.filter(([p, o]) => p === path && (o?.method || 'GET') === method).at(-1);
  return call && call[1].body ? JSON.parse(call[1].body) : undefined;
};


