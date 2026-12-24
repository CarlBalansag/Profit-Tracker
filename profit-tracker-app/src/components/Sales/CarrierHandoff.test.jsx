// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { toast } from 'sonner';
import ExtraBoxes from './ExtraBoxes';

const mocks = vi.hoisted(() => ({ apiFetch: vi.fn() }));
vi.mock('../../hooks/useApi', () => ({
  apiFetch: mocks.apiFetch,
  useInvalidate: () => ({ inventory: vi.fn(), sales: vi.fn(), dashboard: vi.fn() }),
}));
beforeEach(() => { vi.clearAllMocks(); mocks.apiFetch.mockResolvedValue(new Response('{}', { status: 200 })); });
afterEach(cleanup);

const FEDEX = '387200000148';
const USPS = '9261290100000000000018';
const sale = (over = {}) => ({ id: 's1', tracking_number: FEDEX, extra_tracking_numbers: [], handoff_tracking_numbers: [], extra_tracking_info: null, ...over });
const sent = () => JSON.parse(mocks.apiFetch.mock.calls[0][1].body);
const field = (name = "Second carrier's tracking number") => screen.getByLabelText(name);

describe('a box that changes carrier', () => {
  it('shows both steps, with the second number linked to its carrier', () => {
    render(<ExtraBoxes sale={sale({ handoff_tracking_numbers: [USPS], tracking_info: { trackable: true, status: 'In Transit' }, extra_tracking_info: { [USPS]: { trackable: true, status: 'Out for Delivery' } } })} />);
    expect(screen.getByText('FedEx · Handed to USPS')).toBeInTheDocument();
    expect(screen.getByText('· Out for Delivery')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: USPS })).toHaveAttribute('href', expect.stringContaining('usps.com'));
    expect(screen.queryByText(/boxes in this shipment/)).toBeNull();
  });

  it('adds one', async () => {
    render(<ExtraBoxes sale={sale()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Changes carrier?' }));
    expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
    fireEvent.change(field(), { target: { value: ` ${USPS} ` } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mocks.apiFetch).toHaveBeenCalledTimes(1));
    expect(sent()).toEqual({ handoff_tracking_numbers: [USPS] });
    await waitFor(() => expect(screen.queryByLabelText("Second carrier's tracking number")).toBeNull());
  });

  it('changes one box without touching the others, and empty removes it', async () => {
    render(<ExtraBoxes sale={sale({ extra_tracking_numbers: ['1Z999AA10123456785'], handoff_tracking_numbers: [USPS, '9261290100000000000019'] })} />);
    fireEvent.click(screen.getByRole('button', { name: 'Edit second carrier, box 2' }));
    fireEvent.change(field("Second carrier's tracking number, box 2"), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(mocks.apiFetch).toHaveBeenCalledTimes(1));
    expect(sent()).toEqual({ handoff_tracking_numbers: [USPS, ''] });
  });

  it('refuses the box\'s own number, and says when it was another box', async () => {
    const error = vi.spyOn(toast, 'error');
    const success = vi.spyOn(toast, 'success');
    render(<ExtraBoxes sale={sale({ extra_tracking_numbers: [USPS] })} />);
    fireEvent.click(screen.getByRole('button', { name: 'Changes carrier?' }));
    fireEvent.change(field(), { target: { value: '3872 0000 0148' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(error).toHaveBeenCalledWith(expect.stringContaining('already has'));
    expect(mocks.apiFetch).not.toHaveBeenCalled();
    fireEvent.change(field(), { target: { value: USPS } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(success).toHaveBeenCalledWith(expect.stringContaining('was box 2')));
  });

  it('keeps what was typed when the save fails', async () => {
    mocks.apiFetch.mockResolvedValue(new Response(JSON.stringify({ error: 'nope' }), { status: 500 }));
    render(<ExtraBoxes sale={sale()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Changes carrier?' }));
    fireEvent.change(field(), { target: { value: USPS } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled());
    expect(field()).toHaveValue(USPS);
  });
});
