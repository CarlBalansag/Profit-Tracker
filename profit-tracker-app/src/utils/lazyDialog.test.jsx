import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { toast } from 'sonner';
import { lazyDialog } from './lazyDialog';

vi.mock('sonner', () => ({ toast: { error: vi.fn() } }));
const Window = ({ name }) => <div role="dialog">{name}</div>;

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

describe('lazyDialog', () => {
  it('opens once its code arrives, and at once after that', async () => {
    const load = vi.fn(async () => ({ default: Window }));
    const Dialog = lazyDialog(load);
    const { unmount } = render(<Dialog name="First" />);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(await screen.findByRole('dialog')).toHaveTextContent('First');
    unmount();
    render(<Dialog name="Second" />);
    expect(screen.getByRole('dialog')).toHaveTextContent('Second');
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('opens at once when it was preloaded', async () => {
    const Dialog = lazyDialog(async () => ({ default: Window }));
    await Dialog.preload();
    render(<Dialog name="Ready" />);
    expect(screen.getByRole('dialog')).toHaveTextContent('Ready');
  });

  it('says so and closes when its code cannot load, and the next try works', async () => {
    const load = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue({ default: Window });
    const Dialog = lazyDialog(load);
    const onClose = vi.fn();
    const { unmount } = render(<Dialog name="Broken" onClose={onClose} />);
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("Couldn't open this."), {
      action: expect.objectContaining({ label: 'Reload' }),
    });
    unmount();
    render(<Dialog name="Again" onClose={onClose} />);
    expect(await screen.findByRole('dialog')).toHaveTextContent('Again');
  });

  it('does nothing when it was closed before its code arrived', async () => {
    let fail;
    const Dialog = lazyDialog(() => new Promise((_, reject) => { fail = reject; }));
    const onClose = vi.fn();
    const { unmount } = render(<Dialog onClose={onClose} />);
    unmount();
    fail(new Error('offline'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(onClose).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
  });
});
