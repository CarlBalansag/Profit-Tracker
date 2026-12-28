// All the cards' statements together: what was billed, what is reselling, what
// is paid and what is left.
import React from 'react';
import { money } from './format';

export default function BillsSummary({ totals, monthLabel }) {
  if (!totals) return null;
  const known = totals.percent_paid !== null;
  const counts = [
    [totals.count_paid, 'paid'], [totals.count_partial, 'partial'], [totals.count_unpaid, 'unpaid'],
    [totals.count_assumed_paid, 'assumed paid'], [totals.count_nothing_owed, 'with no reselling owed'], [totals.count_unconfigured, 'unconfigured'],
  ].filter(([n]) => n > 0).map(([n, label]) => `${n} ${label}`).join(' · ');
  // An unconfigured card is said in the counts; here only bills missing a balance.
  const missing = totals.count_without_balance - totals.count_unconfigured;
  const tiles = [
    ['Statement balances', money(totals.total_statement_balance), totals.total_credits > 0 ? `plus ${money(totals.total_credits)} in credits` : null],
    ['Reselling net to pay', money(totals.total_reselling_net_to_pay), `${money(totals.total_reselling_remaining)} left`],
    ['Paid off', money(totals.total_amount_paid), null],
    ['Remaining due', money(totals.total_remaining_due), missing > 0 ? `${missing} statement${missing === 1 ? '' : 's'} not set` : null],
  ];
  return (
    <section className="cc-bills cc-panel" aria-labelledby="card-bills-title">
      <header>
        <h2 id="card-bills-title">Card bills</h2>
        <p>{monthLabel ? `Due in ${monthLabel}` : 'Next bill on each card, and any still open'}{counts && ` · ${counts}`}</p>
      </header>
      <dl className="cc-bills-tiles">
        {tiles.map(([label, value, sub]) => <div key={label}><dt>{label}</dt><dd>{value}{sub && <small>{sub}</small>}</dd></div>)}
      </dl>
      {known && (
        <div className="cc-bills-progress">
          <div className="cc-paybar" role="img" aria-label={`${totals.percent_paid}% paid off`}><span className="cc-pay-reselling" style={{ width: `${totals.percent_paid}%` }} /></div>
          <b>{totals.percent_paid}% paid off</b>
        </div>
      )}
    </section>
  );
}
