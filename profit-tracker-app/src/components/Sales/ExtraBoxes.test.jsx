// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ExtraBoxes from './ExtraBoxes';

const mocks = vi.hoisted(() => ({ apiFetch: vi.fn() }));
vi.mock('../../hooks/useApi', () => ({
  apiFetch: mocks.apiFetch,
  useInvalidate: () => ({ inventory: vi.fn(), sales: vi.fn(), dashboard: vi.fn() }),
}));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.apiFetch.mockResolvedValue(new Response('{}', { status: 200 }));
});
afterEach(cleanup);

const sale = (over = {}) => ({ id: 's1', tracking_number: '1Z1', extra_tracking_numbers: [], extra_tracking_info: null, ...over });
const sentBody = () => JSON.parse(mocks.apiFetch.mock.calls[0][1].body);

describe('More boxes on a sale', () => {
  it('lists every box beyond the first with what its last check said', () => {
    render(<ExtraBoxes sale={sale({ extra_tracking_numbers: ['1Z2', '1Z3'], extra_tracking_info: { '1Z2': { trackable: true, status: 'Delivered' } } })} />);
    expect(screen.getByText('3 boxes in this shipment')).toBeInTheDocument();
    expect(screen.getByText('· Delivered')).toBeInTheDocument();
    expect(screen.getByText('· Not checked yet')).toBeInTheDocument();
  });

  it('adds a box to a sale that has one, and saves the list', async () => {
    render(<ExtraBoxes sale={sale()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Add another box' }));
    fireEvent.change(screen.getByLabelText('Tracking number, box 2'), { target: { value: ' 1Z2 ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save boxes' }));
    await waitFor(() => expect(mocks.apiFetch).toHaveBeenCalledWith('/api/sales/s1', expect.objectContaining({ method: 'PUT' })));
    expect(sentBody()).toEqual({ extra_tracking_numbers: ['1Z2'] });
  });

  it('removes a box, and shows nothing without a first tracking number', async () => {
    const { unmount } = render(<ExtraBoxes sale={sale({ extra_tracking_numbers: ['1Z2', '1Z3'] })} />);
    fireEvent.click(screen.getByRole('button', { name: 'Edit boxes' }));
    fireEvent.click(screen.getByRole('button', { name: 'Remove box 2' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save boxes' }));
    await waitFor(() => expect(mocks.apiFetch).toHaveBeenCalled());
    expect(sentBody()).toEqual({ extra_tracking_numbers: ['1Z3'] });
    unmount();
    const { container } = render(<ExtraBoxes sale={sale({ tracking_number: null })} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe('checking a box on its own', () => {
  it('offers a check per box only when the page gives one, and passes the box number', () => {
    const onCheckBox = vi.fn();
    const { unmount } = render(<ExtraBoxes sale={sale({ extra_tracking_numbers: ['1Z2'] })} />);
    expect(screen.queryByRole('button', { name: 'Check status of box 2' })).toBeNull();
    unmount();
    render(<ExtraBoxes sale={sale({ extra_tracking_numbers: ['1Z2', '1Z3'] })} onCheckBox={onCheckBox} checkingBox="1Z3" />);
    fireEvent.click(screen.getByRole('button', { name: 'Check status of box 2' }));
    expect(onCheckBox).toHaveBeenCalledWith('1Z2');
    // The box being checked can't be pressed again meanwhile.
    expect(screen.getByRole('button', { name: 'Check status of box 3' })).toBeDisabled();
  });

  it('says why a box could not be checked instead of Not checked yet', () => {
    render(<ExtraBoxes sale={sale({ extra_tracking_numbers: ['TBA1'], extra_tracking_info: { TBA1: { trackable: false, reason: 'not_configured' } } })} />);
    expect(screen.getByText('· Carrier API not set up')).toBeInTheDocument();
  });
});
