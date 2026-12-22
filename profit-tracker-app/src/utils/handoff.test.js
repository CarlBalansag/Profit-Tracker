import { describe, expect, it } from 'vitest';
import { boxesForSave, handoffSteps } from './handoff';
import { carrierTrackingUrl, detectCarrier } from './carrier';

const FEDEX = '387200000148';
const USPS = '9261290100000000000018';
const sale = (over = {}) => ({ tracking_number: FEDEX, extra_tracking_numbers: [], handoff_tracking_numbers: [USPS], tracking_info: null, extra_tracking_info: null, ...over });
const info = (status) => ({ trackable: true, status });

describe('handoffSteps', () => {
  it('is null for an ordinary box', () => {
    expect(handoffSteps(sale({ handoff_tracking_numbers: [] }))).toBeNull();
    expect(handoffSteps(sale({ handoff_tracking_numbers: undefined }))).toBeNull();
  });

  it('is with FedEx until USPS shows it moving', () => {
    const steps = handoffSteps(sale({ tracking_info: info('In Transit'), extra_tracking_info: { [USPS]: info('Pre-Transit') } }));
    expect(steps).toMatchObject({ from: 'FedEx', to: 'USPS', firstText: 'In Transit', secondText: 'Pre-Transit' });
    expect(steps.current.number).toBe(FEDEX);
  });

  it('is with USPS once it is', () => {
    const steps = handoffSteps(sale({ tracking_info: info('In Transit'), extra_tracking_info: { [USPS]: info('Out for Delivery') } }));
    expect(steps).toMatchObject({ firstText: 'Handed to USPS', secondText: 'Out for Delivery' });
    expect(steps.current).toMatchObject({ number: USPS, info: { status: 'Out for Delivery' } });
  });

  it('stays on FedEx\'s updates when USPS refuses', () => {
    const steps = handoffSteps(sale({ tracking_info: info('In Transit'), extra_tracking_info: { [USPS]: { trackable: false, reason: 'restricted' } } }));
    expect(steps.current.info.status).toBe('In Transit');
    expect(steps.secondText).toBe('Carrier restricts this number');
  });

  it('reads the right box\'s numbers', () => {
    const steps = handoffSteps(sale({ extra_tracking_numbers: ['1Z999AA10123456785'], handoff_tracking_numbers: ['', USPS] }), 1);
    expect(steps).toMatchObject({ from: 'UPS', to: 'USPS' });
  });
});

it('boxesForSave keeps each second number with its box and drops blank boxes', () => {
  expect(boxesForSave([{ number: '', handoff: 'x' }, { number: ' A ', handoff: '' }, { number: 'B', handoff: ' C ' }]))
    .toEqual({ tracking_number: 'A', extra_tracking_numbers: ['B'], handoff_tracking_numbers: ['', 'C'] });
});

it('a number with the label\'s spaces is recognised and linked', () => {
  expect(detectCarrier('9261 2901 0000 0000 0000 18').label).toBe('USPS');
  expect(carrierTrackingUrl('FedEx', '3872 0000 0148')).toContain(FEDEX);
});
