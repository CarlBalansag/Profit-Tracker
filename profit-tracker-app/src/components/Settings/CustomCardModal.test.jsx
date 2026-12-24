import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CustomCardModal } from './CustomCardModal';

vi.mock('./CatalogLinkPicker', () => ({ CatalogLinkPicker: () => null }));
afterEach(cleanup);

describe('closing and due days', () => {
  const open = (days) => {
    const onAddCard = vi.fn().mockResolvedValue({});
    render(<CustomCardModal isOpen onClose={() => {}} onAddCard={onAddCard} cardToEdit={{ id: 'a', name: 'QA Card', type: 'Credit', ...days }} />);
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
    return onAddCard;
  };

  it('saves days up to 31', async () => {
    const onAddCard = open({ statement_close_day: 29, due_day: 31 });
    await waitFor(() => expect(onAddCard).toHaveBeenCalledWith(expect.objectContaining({ statement_close_day: 29, due_day: 31 })));
  });

  it('refuses day 32', () => {
    const onAddCard = open({ statement_close_day: 32, due_day: 32 });
    expect(screen.getAllByText('Must be 1–31')).toHaveLength(2);
    expect(onAddCard).not.toHaveBeenCalled();
  });
});
