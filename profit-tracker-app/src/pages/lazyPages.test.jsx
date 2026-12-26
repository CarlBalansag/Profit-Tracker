import '@testing-library/jest-dom/vitest';
import { Suspense } from 'react';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import ErrorBoundary from '../components/ErrorBoundary';
import { lazyWithPreload } from './lazyPages';

const reload = vi.fn();
const realLocation = window.location;
beforeEach(() => {
  sessionStorage.clear();
  reload.mockClear();
  Object.defineProperty(window, 'location', { configurable: true, value: { reload, href: 'http://localhost/', pathname: '/' } });
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  Object.defineProperty(window, 'location', { configurable: true, value: realLocation });
});

it('a page that fails to load ahead of time never reloads, and opening it tries again', async () => {
  const load = vi.fn().mockRejectedValueOnce(new Error('gone')).mockResolvedValue({ default: () => <p>The page</p> });
  const Page = lazyWithPreload(load);
  await expect(Page.preload()).rejects.toThrow('gone');
  expect(reload).not.toHaveBeenCalled();
  render(<Suspense fallback="…"><Page /></Suspense>);
  expect(await screen.findByText('The page')).toBeInTheDocument();
  expect(reload).not.toHaveBeenCalled();
});

it('a page being opened that fails to load reloads once, not in a loop', async () => {
  const open = () => {
    const Page = lazyWithPreload(() => Promise.reject(new Error('gone')));
    return render(<ErrorBoundary><Suspense fallback="…"><Page /></Suspense></ErrorBoundary>);
  };
  open();
  await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
  cleanup();
  const { container } = open();
  await waitFor(() => expect(container).not.toHaveTextContent('…'));
  expect(reload).toHaveBeenCalledTimes(1);
});
