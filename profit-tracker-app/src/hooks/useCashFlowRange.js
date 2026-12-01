// The Cash Flow tiles' date range, kept on this device. Defaults to 30 Days.
import { useEffect, useState } from 'react';
import { isValidRange, rangeLabel } from '../utils/dateRange';

export const RANGE_PRESETS = ['7 Days', '30 Days', 'YTD', 'All Time'];
const STORAGE_KEY = 'pt-cashflow-range';

function readSaved() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
    const range = isValidRange(saved.range) ? { from: saved.range.from, to: saved.range.to } : null;
    const date = RANGE_PRESETS.includes(saved.date) ? saved.date : saved.date === 'Custom' && range ? 'Custom' : '30 Days';
    return { date, range };
  } catch { return { date: '30 Days', range: null }; }
}

// { date, range, setDate, setRange, label } for the page; saved on change.
export function useCashFlowRange() {
  const [state, setState] = useState(readSaved);
  useEffect(() => {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch { /* private mode */ }
  }, [state]);
  const isCustom = state.date === 'Custom' && Boolean(state.range);
  return {
    date: state.date,
    range: state.range,
    isCustom,
    label: isCustom ? rangeLabel(state.range) : state.date,
    setDate: (date) => setState((s) => ({ ...s, date })),
    applyRange: (range) => setState({ date: 'Custom', range }),
  };
}

