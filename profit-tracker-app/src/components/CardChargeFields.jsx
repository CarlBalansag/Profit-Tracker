// "Not charged yet" and the day the card was charged, for a purchase paid with
// a credit card. Shared by Add Transaction, Edit Transaction and the cash-out
// Log Purchase form. The box only shows before the order ships.
import React, { useId } from 'react';
import { isCreditCard } from '../utils/cardCharge';
import { localToday } from '../utils/returnWindow';

export default function CardChargeFields({ card, canWait, waiting, date, purchaseDate, wasWaiting = false, onChange, inputClass = '', labelClass = 'pt-label mb-1.5', dateClass = '' }) {
  const id = useId();
  if (!isCreditCard(card)) return null;
  const notYet = canWait && waiting;
  // Unticking an order that was waiting means it was just charged.
  const toggle = (checked) => onChange({ waiting: checked, date: !checked && wasWaiting ? localToday() : '' });
  return (
    <div className="space-y-2">
      {canWait && (
        <label className="card-charge-check flex items-start gap-2.5 min-h-[44px] py-2 cursor-pointer select-none">
          <input type="checkbox" checked={notYet} aria-labelledby={`${id}-name`} aria-describedby={`${id}-hint`} onChange={(e) => toggle(e.target.checked)} className="mt-0.5 w-4 h-4 shrink-0 rounded" />
          <span className="min-w-0">
            <span id={`${id}-name`} className="block text-sm text-[var(--dp-text-primary)]">Not charged yet</span>
            <span id={`${id}-hint`} className="block text-xs text-[var(--dp-text-secondary)]">
              {notYet ? 'Kept out of this card’s balance until the order ships.' : 'Tick if the store charges your card when it ships.'}
            </span>
          </span>
        </label>
      )}
      {!notYet && (
        <div className={dateClass}>
          <label htmlFor={`${id}-date`} className={`block ${labelClass}`}>Card charged on (optional)</label>
          <input
            id={`${id}-date`} type="date" value={date || ''} min={purchaseDate || undefined} max={localToday()}
            onChange={(e) => onChange({ waiting: false, date: e.target.value })} className={inputClass}
          />
          <p className="mt-1 text-xs text-[var(--dp-text-secondary)]">
            {wasWaiting && !date ? 'Blank uses today, now that it isn’t waiting any more.' : 'Blank uses the purchase date.'}
          </p>
        </div>
      )}
    </div>
  );
}
