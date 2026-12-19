import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

vi.mock('../../hooks/useApi', () => ({
  usePaymentMethods: () => ({
    isLoading: false,
    data: [
      { id: 'c1', name: 'Chase Debit', type: 'Debit', last4: '1234' },
      { id: 'c2', name: 'Amex Gold', type: 'Credit' },
      { id: 'c3', name: 'Old Checking', type: 'Debit Card', last4: '9876' },
    ],
  }),
}));

import PaidToSelect from './PaidToSelect';

describe('PaidToSelect', () => {
  it('offers only debit cards and reports the pick', () => {
    const onChange = vi.fn();
    render(<PaidToSelect value={null} onChange={onChange} />);
    const select = screen.getByLabelText('Paid to');
    const options = [...select.querySelectorAll('option')].map((o) => o.textContent);
    expect(options).toEqual(['Not set', 'Chase Debit ••1234', 'Old Checking ••9876']);
    fireEvent.change(select, { target: { value: 'c1' } });
    expect(onChange).toHaveBeenCalledWith('c1');
    fireEvent.change(select, { target: { value: '' } });
    expect(onChange).toHaveBeenLastCalledWith(null);
  });
});
