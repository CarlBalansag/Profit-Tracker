import '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import WorkflowPipeline from './WorkflowPipeline';
import { TransactionDetailsContext } from '../../context/TransactionDetailsContext';

// The status dropdown is tested on its own; here it only has to stay separate
// from the name.
const pickerChange = vi.fn();
vi.mock('./PipelineStatusPicker', () => ({
  default: ({ item }) => (
    <select aria-label={`Status of ${item.name}`} value={item.status} onChange={(e) => pickerChange(item.id, e.target.value)}>
      <option value="OUTBOUND">Outbound</option>
      <option value="DELIVERED_TO_PROVIDER">Delivered to Provider</option>
    </select>
  ),
}));

afterEach(() => { cleanup(); vi.clearAllMocks(); });

const pipeline = {
  stages: [{
    status: 'OUTBOUND', count: 12, value: 600, itemCount: 2,
    items: [
      { id: 'sale-s1', saleId: 's1', inventoryId: 'inv1', name: 'Echo Dot Max', party: 'EB', quantity: 8, value: 400, status: 'OUTBOUND', kind: 'cashout' },
      { id: 'inventory-inv2', inventoryId: 'inv2', name: 'Fire TV Stick', party: 'Store', quantity: 4, value: 200, kind: 'stock' },
    ],
  }],
};

const mount = (open) => render(
  <TransactionDetailsContext.Provider value={open}>
    <WorkflowPipeline pipeline={pipeline} onNavigate={vi.fn()} />
  </TransactionDetailsContext.Provider>,
);

describe('Status Pipeline item names', () => {
  it('open the exact sale or purchase tapped', () => {
    const open = vi.fn();
    mount(open);
    fireEvent.click(screen.getByRole('button', { name: /^Outbound/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Echo Dot Max ×8' }));
    expect(open).toHaveBeenLastCalledWith({ inventoryId: 'inv1', saleId: 's1' });
    fireEvent.click(screen.getByRole('button', { name: 'Fire TV Stick ×4' }));
    expect(open).toHaveBeenLastCalledWith({ inventoryId: 'inv2', saleId: null });
  });

  it('leave the row\'s status dropdown working on its own', () => {
    const open = vi.fn();
    mount(open);
    fireEvent.click(screen.getByRole('button', { name: /^Outbound/ }));
    fireEvent.change(screen.getByRole('combobox', { name: 'Status of Echo Dot Max' }), { target: { value: 'DELIVERED_TO_PROVIDER' } });
    expect(pickerChange).toHaveBeenCalledWith('sale-s1', 'DELIVERED_TO_PROVIDER');
    expect(open).not.toHaveBeenCalled();
  });
});
