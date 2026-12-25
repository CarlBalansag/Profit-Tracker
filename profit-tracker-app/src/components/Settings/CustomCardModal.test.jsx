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

describe('credit limit', () => {
  const open = (credit_limit) => {
    const onAddCard = vi.fn().mockResolvedValue({});
    render(<CustomCardModal isOpen onClose={() => {}} onAddCard={onAddCard} cardToEdit={{ id: 'a', name: 'QA Card', type: 'Credit', credit_limit }} />);
    return onAddCard;
  };
  const save = () => fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));
  const type = (value) => fireEvent.change(screen.getByLabelText('Credit Limit ($)'), { target: { value } });

  it('asks before saving one under $100, and saves it once confirmed', async () => {
    const onAddCard = open(5000);
    type('5');
    save();
    expect(screen.getByRole('alert')).toHaveTextContent('$5 looks too low');
    expect(onAddCard).not.toHaveBeenCalled();
    fireEvent.click(screen.getByLabelText('Yes, the limit really is $5'));
    save();
    await waitFor(() => expect(onAddCard).toHaveBeenCalledWith(expect.objectContaining({ credit_limit: 5, confirm_low_limit: true })));
  });

  it('a new amount has to be confirmed again', () => {
    const onAddCard = open(5000);
    type('5');
    save();
    fireEvent.click(screen.getByLabelText('Yes, the limit really is $5'));
    type('50');
    save();
    expect(screen.getByRole('alert')).toHaveTextContent('$50 looks too low');
    expect(onAddCard).not.toHaveBeenCalled();
  });

  it('does not ask about a normal one, an empty one, or one already saved', async () => {
    for (const [saved, next] of [[5000, '2250'], [5000, ''], [5, '5']]) {
      const onAddCard = open(saved);
      type(next);
      save();
      await waitFor(() => expect(onAddCard).toHaveBeenCalled());
      expect(onAddCard.mock.calls[0][0].confirm_low_limit).toBeUndefined();
      cleanup();
    }
  });
});
