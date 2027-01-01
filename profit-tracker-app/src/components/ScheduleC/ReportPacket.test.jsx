// The report's line about sales still unpaid when the year ended. Reports
// finalized before the whole year was checked have no scope and keep their words.
import React from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { ReportPacket } from './ReportPacket';

afterEach(cleanup);

const report = (year_end_cutoff) => ({
  year: 2026, basis: '', expenses: { pending: 0, missing_receipts: 0 }, part1: [], part2: [], part2_total: '0.00', part3: [], part5: [],
  sales: { count: 2, by_platform: [] }, equipment: { items: [] }, mileage: { log: [] }, form_1099k: { forms: [], total: '0.00' }, payments: [], notes: [], year_end_cutoff,
});
const line = (cutoff) => {
  render(<ReportPacket report={report(cutoff)} heading="2026" />);
  return screen.queryByText(/counted on the sale date/)?.textContent ?? null;
};

describe('ReportPacket year-end cutoff', () => {
  it('says not paid by the end of the year when the whole year was checked', () => {
    expect(line({ count: 2, total: '140.00', scope: 'year' })).toBe('2 sales ($140.00) not paid by the end of the year are included, counted on the sale date.');
  });

  it('keeps the late-December wording for an older report', () => {
    expect(line({ count: 1, total: '80.00' })).toBe('1 late-December sale ($80.00) paid after the year ended is included, counted on the sale date.');
  });

  it('says nothing when there are none', () => {
    expect(line({ count: 0, total: '0.00' })).toBeNull();
  });
});
