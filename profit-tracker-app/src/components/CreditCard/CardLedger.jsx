// Every charge, credit and payment behind a card's numbers, one statement cycle
// at a time, newest first, with the steps from its charges to what is left.
// The rows are the server's own (services/cardLedger.js), the same ones the
// totals and the AI tools are added up from.
import React, { useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { useCardLedger } from '../../hooks/useApi';
import { ALLOCATIONS, day } from '../../utils/cardBills';
import { balanceText, money, rangeText } from './format';

const SHOWN = 3;
const KINDS = { purchase: 'Purchase', expense: 'Expense', label: 'Shipping label', refund: 'Store refund' };
const PARTS = { items: 'items', tax: 'tax', fees: 'fees', shipping: 'inbound shipping', gift_card: 'gift card' };
const signed = (v) => (v < 0 ? `−${money(-v)}` : money(v));
const partsText = (parts = {}) => (Object.keys(parts).length > 1 ? Object.entries(parts).map(([key, v]) => `${PARTS[key]} ${signed(v)}`).join(' · ') : null);

function cycleState(cycle) {
  if (cycle.state === 'open') return { label: 'Open', tone: 'none' };
  if (cycle.left > 0) return { label: `${money(cycle.left)} not paid`, tone: 'amber' };
  if (cycle.settled_by === 'assumed') return { label: 'Assumed paid', tone: 'none' };
  if (cycle.settled_by) return { label: 'Reselling paid', tone: 'green' };
  return { label: cycle.moved_on > 0 ? 'Moved on' : 'No reselling owed', tone: 'none' };
}

function sumLines(cycle) {
  const open = cycle.state === 'open';
  return [
    cycle.carried_in !== 0 && [cycle.carried_in < 0 ? 'Credit from earlier' : 'Moved in from earlier', cycle.carried_in],
    ['Reselling charges', cycle.charges],
    cycle.credits > 0 && ['Store refunds', -cycle.credits],
    cycle.credit_used_before > 0 && ['Refunds that paid the statement before', cycle.credit_used_before],
    cycle.moved_on > 0 && ['Moved to the next statement', -cycle.moved_on],
    cycle.refunded_after > 0 && ['Refunds after it closed', -cycle.refunded_after],
    cycle.settled !== 0 && [cycle.settled_by === 'assumed' ? 'Assumed paid' : cycle.settled_by === 'marked' ? 'Marked paid' : 'Paid', -cycle.settled],
    [open ? 'Reselling so far' : 'Reselling left to pay', cycle.left],
  ].filter(Boolean);
}

function Cycle({ cycle }) {
  const state = cycleState(cycle);
  const sub = [cycle.due_date && `due ${day(cycle.due_date)}`, cycle.statement_balance !== null && `statement ${balanceText(cycle.statement_balance)}`].filter(Boolean).join(' · ');
  return (
    <section className="cc-ledger-cycle" aria-label={`${rangeText(cycle)} cycle`}>
      <header>
        <div><h4>{rangeText(cycle)}</h4>{sub && <p>{sub}</p>}</div>
        <span className={`cc-chip ${state.tone === 'none' ? 'cc-chip-none' : `cc-tone-${state.tone}`}`}>{state.label}</span>
      </header>
      {cycle.rows.length > 0 && (
        <ul className="cc-ledger-rows">
          {cycle.rows.map((r) => (
            <li key={`${r.kind}-${r.id}`}>
              <div><p>{r.name}</p><small>{KINDS[r.kind]} · {day(r.date)}</small>{partsText(r.parts) && <small>{partsText(r.parts)}</small>}</div>
              <b className={r.amount < 0 ? 'cc-green' : ''}>{signed(r.amount)}</b>
            </li>
          ))}
        </ul>
      )}
      {cycle.payments.length > 0 && (
        <div>
          <h5>Card payments</h5>
          <ul className="cc-ledger-rows">
            {cycle.payments.map((p) => (
              <li key={p.id}>
                <div>
                  <p>{ALLOCATIONS[p.allocation] || 'Not said what it covered'}</p>
                  <small>{[day(p.date), p.paid_from_account && `from ${p.paid_from_account}`, `for the bill due ${day(p.due_date)}`].filter(Boolean).join(' · ')}</small>
                  {p.in_statement && <small>Made before the statement closed, so already in its balance</small>}
                </div>
                <b>{money(p.amount)}</b>
              </li>
            ))}
          </ul>
        </div>
      )}
      <dl className="cc-ledger-sum">{sumLines(cycle).map(([label, v]) => <div key={label}><dt>{label}</dt><dd>{signed(v)}</dd></div>)}</dl>
    </section>
  );
}

function Ledger({ cardId }) {
  const { data, isLoading, isError, refetch } = useCardLedger(cardId);
  const [all, setAll] = useState(false);
  if (isLoading) return <p className="cc-quiet" role="status">Loading…</p>;
  if (isError || !data) return <p className="cc-quiet">Couldn&apos;t load the charges. <button type="button" className="page-btn page-btn-secondary page-btn-sm" onClick={() => refetch()}>Try again</button></p>;
  const { cycles, summary, uncharged = [] } = data;
  const last = summary.last_cycle?.reselling_unpaid || 0;
  const open = cycles.find((c) => c.state === 'open')?.left || 0;
  const hidden = cycles.length - SHOWN;
  return (
    <>
      <p className="cc-quiet">
        Est. reselling balance {balanceText(summary.est_reselling_balance)}{last > 0 && <> = {money(last)} left on the last cycle {open < 0 ? '−' : '+'} {money(Math.abs(open))} in the open one</>}. Only what is in the tracker, not the card&apos;s bank balance.
        {summary.assumes_past_paid && ' Nothing is recorded as paid on this card yet, so cycles past their due date are assumed paid.'}
      </p>
      {uncharged.length > 0 && (
        <section className="cc-ledger-cycle" aria-label="Not charged yet">
          <header>
            <div><h4>Not charged yet</h4><p>In no statement or balance until the order ships</p></div>
            <span className="cc-chip cc-chip-none">{money(summary.uncharged_reselling_total)}</span>
          </header>
          <ul className="cc-ledger-rows">
            {uncharged.map((r) => (
              <li key={r.inventory_id}>
                <div><p>{r.name}</p><small>Ordered {day(r.date)}</small></div>
                <b>{money(r.amount)}</b>
              </li>
            ))}
          </ul>
        </section>
      )}
      {(all ? cycles : cycles.slice(0, SHOWN)).map((c) => <Cycle key={c.end_date} cycle={c} />)}
      {hidden > 0 && !all && <button type="button" className="page-btn page-btn-secondary" onClick={() => setAll(true)}>Show {hidden} older</button>}
    </>
  );
}

export default function CardLedger({ card }) {
  const [open, setOpen] = useState(false);
  const id = `ledger-${card.id}`;
  return (
    <div className="cc-ledger">
      <button type="button" className="cc-payments-toggle" aria-expanded={open} aria-controls={id} onClick={() => setOpen((v) => !v)}>
        <ChevronDown size={15} className="cc-chev" aria-hidden="true" /> Every charge behind these numbers
      </button>
      {open && <div id={id} className="cc-ledger"><Ledger cardId={card.id} /></div>}
    </div>
  );
}
