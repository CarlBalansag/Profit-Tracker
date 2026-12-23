// match_deposit: which unpaid sales a deposit covers, and first of all whether
// that deposit is already recorded. Pure and read-only, like bookkeeping.js.
const { decimal, isRealizedSale, exactExpectedPayout } = require('./decimalFinance');
const { payoutStatus } = require('./payoutStatus');
const { needsPayoutBackfill } = require('./markSalesPaid');
const statusTransitions = require('./statusTransitions');
const { ADAPTERS } = require('./cashouts/registry');

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_NODES = 200000;
// A deposit entered as part of a day's payouts is looked for only among this
// many sales: more, and some subset adds up to almost any amount by chance.
const MAX_DAY_SUBSET = 10;
const MAX_ALREADY_RECORDED = 10;

const cents = (v) => decimal(v || 0).times(100).round().toNumber();
const dateOnly = (d) => (d ? new Date(d).toISOString().slice(0, 10) : null);
const dayNumber = (d) => Math.floor(new Date(d).getTime() / DAY_MS);
const squash = (text) => String(text || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
// Whether a saved payout reference and a (squashed) bank memo are about the
// same thing: one contains the other. Short scraps match nothing.
const referenceMatches = (reference, term) => {
  const saved = squash(reference);
  return term.length >= 4 && saved.length >= 4 && (saved.includes(term) || (saved.length >= 6 && term.includes(saved)));
};

// ------------------------------------------------------------------- payer

// The names one cashout goes by: "EB", "ElectronicsBuyer", "EarnFromBuying
// (LA)" (also as "EarnFromBuying" and "LA").
const adapterNames = Object.entries(ADAPTERS).map(([provider, adapter]) => ({
  provider,
  names: new Set([provider, adapter.name, adapter.settingsName, ...String(adapter.settingsName || '').split(/[()]/)].map(squash).filter(Boolean)),
}));

// Which payers (marketplaces, cashouts, buyers) a name means. A whole-name
// match wins over a partial one, and a cashout's own short name never falls
// back to a partial match, so "EB" is ElectronicsBuyer and never eBay.
// Failing that, the payout references already saved: once a "Coinflow" payout is
// recorded for Tradepost, "Coinflow" means Tradepost. Digits-only text is never
// a name.
// Returns { ids: Set of "platform:<id>" / "buyer:<id>", names, known }.
function resolvePayer(sales, connections, query) {
  const payers = new Map();
  const add = (key, label, aliases) => {
    if (!payers.has(key)) payers.set(key, { label, aliases: new Set() });
    for (const alias of aliases) if (squash(alias)) payers.get(key).aliases.add(squash(alias));
  };
  for (const sale of sales) {
    if (sale.platform_id && sale.platform) add(`platform:${sale.platform_id}`, sale.platform.name, [sale.platform.name]);
    if (sale.buyer_id && sale.buyer) add(`buyer:${sale.buyer_id}`, sale.buyer.name, [sale.buyer.name]);
  }
  for (const [key, payer] of payers) {
    if (!key.startsWith('platform:')) continue;
    const linked = connections.filter((c) => `platform:${c.platform_id}` === key);
    for (const c of linked) if (squash(c.display_name)) payer.aliases.add(squash(c.display_name));
    for (const { provider, names } of adapterNames) {
      if (linked.some((c) => c.provider === provider) || names.has(squash(payer.label))) names.forEach((n) => payer.aliases.add(n));
    }
  }
  const term = squash(query);
  const all = [...payers.entries()];
  let hits = all.filter(([, p]) => p.aliases.has(term));
  // "EB" in a group named "EB (ElectronicsBuyer)" that no connection is linked to.
  if (!hits.length && term) hits = all.filter(([, p]) => p.label.toLowerCase().split(/[^a-z0-9]+/).includes(term));
  if (!hits.length && term && !adapterNames.some(({ names }) => names.has(term))) {
    hits = all.filter(([, p]) => [...p.aliases].some((a) => a.includes(term) || (a.length >= 4 && term.includes(a))));
  }
  let byReference = false;
  if (!hits.length && term.length >= 4 && /[a-z]{4}/.test(term)) {
    const keys = new Set(sales.filter((s) => referenceMatches(s.paid_reference, term)).map((s) => (s.platform_id ? `platform:${s.platform_id}` : `buyer:${s.buyer_id}`)));
    hits = all.filter(([key]) => keys.has(key));
    byReference = hits.length > 0;
  }
  return {
    ids: new Set(hits.map(([key]) => key)),
    byReference,
    names: [...new Set(hits.map(([, p]) => p.label))],
    known: [...new Set(all.map(([, p]) => p.label))].sort(),
  };
}

// --------------------------------------------------------- already recorded

// Payouts already in the books that this deposit could be: a whole recorded
// deposit (same day, account and reference), everything one payer paid that
// day, a sale of several items, one sale, or a few of one day's sales. Sales
// that were part of a bigger deposit with its own reference are known to have
// come in as that deposit, so they are returned apart, as `parts`: two units at
// the same price must not make every new one look like a duplicate.
function alreadyRecorded(sales, { target, depositDay, windowDays, memo = '' }) {
  const paid = sales.filter((s) => s.paid_at && s.paid_amount !== null && s.paid_amount !== undefined && cents(s.paid_amount) > 0
    && (depositDay === null || Math.abs(dayNumber(s.paid_at) - depositDay) <= windowDays));
  const payerOf = (s) => s.platform_id || s.buyer_id || 'none';
  const groupsBy = (keyOf) => {
    const map = new Map();
    for (const s of paid) {
      const key = keyOf(s);
      if (key) map.set(key, [...(map.get(key) || []), s]);
    }
    return [...map.values()];
  };
  const sum = (rows) => rows.reduce((t, s) => t + cents(s.paid_amount), 0);
  const matches = (rows) => Math.abs(sum(rows) - target) <= 1;
  const depositKey = (s) => [dateOnly(s.paid_at), s.payout_account || '', s.paid_reference || ''].join('|');
  const deposits = groupsBy(depositKey);
  const depositTotals = new Map(deposits.map((rows) => [depositKey(rows[0]), sum(rows)]));

  const found = new Map();
  const keep = (rows, basis) => {
    const key = rows.map((s) => s.id).sort().join(',');
    if (!found.has(key)) found.set(key, { rows, basis });
  };
  const days = groupsBy((s) => `${dateOnly(s.paid_at)}|${payerOf(s)}`);
  deposits.filter(matches).forEach((rows) => keep(rows, 'exact_group_sum'));
  days.filter(matches).forEach((rows) => keep(rows, 'same_day_payer_total'));
  groupsBy((s) => s.sale_group_id && `${s.sale_group_id}|${dateOnly(s.paid_at)}`).filter(matches).forEach((rows) => keep(rows, 'multi_item_sale'));
  paid.filter((s) => matches([s])).forEach((s) => keep([s], 'single_sale'));
  const isPart = (rows) => rows.every((s) => s.paid_reference && depositKey(s) === depositKey(rows[0]))
    && Math.abs(depositTotals.get(depositKey(rows[0])) - target) > 1;
  if (![...found.values()].some(({ rows }) => !isPart(rows))) {
    for (const rows of days) {
      if (rows.length < 3 || rows.length > MAX_DAY_SUBSET) continue;
      for (let mask = 1; mask < 2 ** rows.length; mask++) {
        const subset = rows.filter((_, i) => mask & (1 << i));
        if (matches(subset) && !isPart(subset)) { keep(subset, 'part_of_a_day'); break; }
      }
    }
  }

  const distinct = (values) => [...new Set(values.filter(Boolean))].join(', ') || null;
  const describe = ({ rows, basis }) => ({
    payout_date: dateOnly(rows[0].paid_at),
    total_amount: sum(rows) / 100,
    buyer_or_platform: distinct(rows.map((s) => s.platform?.name || s.buyer?.name)),
    payout_account: distinct(rows.map((s) => s.payout_account)),
    payout_reference: distinct(rows.map((s) => s.paid_reference)),
    sale_count: rows.length,
    sale_ids: rows.map((s) => s.id),
    match_reason: basis,
    // The whole deposit these sales were recorded in, when it was bigger.
    recorded_deposit_total: depositTotals.get(depositKey(rows[0])) / 100,
    ...(depositDay === null ? {} : { days_apart: Math.abs(dayNumber(rows[0].paid_at) - depositDay) }),
  });
  const list = (part) => [...found.values()].filter(({ rows }) => isPart(rows) === part).map(describe)
    .sort((a, b) => (a.days_apart ?? 0) - (b.days_apart ?? 0) || b.payout_date.localeCompare(a.payout_date))
    .slice(0, MAX_ALREADY_RECORDED);
  // Deposits whose saved reference is in the memo, whatever they came to.
  const sameReference = memo ? deposits.filter((rows) => !matches(rows) && referenceMatches(rows[0].paid_reference, memo))
    .map((rows) => describe({ rows, basis: 'payout_reference' })).slice(0, MAX_ALREADY_RECORDED) : [];
  return { recorded: list(false), parts: list(true), sameReference };
}

// ------------------------------------------------------------ combinations

// Sets of candidates adding up to the target, fewest sales first. `pool` is
// sorted biggest first; `accept` can turn a set down. Returns the exact sets
// (enough to fill maxResults) or, with none, the closest.
function findSets(pool, { target, maxSales, maxResults, accept = () => true }) {
  const n = pool.length;
  const prefix = [0];
  for (const c of pool) prefix.push(prefix[prefix.length - 1] + c.net);
  const exact = [];
  let near = [];
  let nodes = 0;
  let cut = Infinity;
  const leaf = (picked, sum) => {
    if (!accept(picked)) return;
    if (sum === target) { exact.push([...picked]); cut = 0; return; }
    const diff = Math.abs(sum - target);
    if (exact.length || diff >= cut) return;
    near.push({ picked: [...picked], diff });
    near.sort((a, b) => a.diff - b.diff || a.picked.length - b.picked.length);
    near = near.slice(0, maxResults);
    if (near.length === maxResults) cut = near[near.length - 1].diff;
  };
  const search = (start, left, picked, sum) => {
    if (left === 0) { leaf(picked, sum); return; }
    for (let i = start; i <= n - left; i++) {
      if (nodes++ > MAX_NODES || exact.length >= 200) return;
      // The most this can still reach: the next `left` candidates. Going
      // further down the list only makes it smaller.
      if (sum + prefix[i + left] - prefix[i] < target - cut) return;
      const next = sum + pool[i].net;
      // The least it can still reach: this one plus the smallest ones left.
      if (next + prefix[n] - prefix[n - (left - 1)] > target + cut) continue;
      picked.push(pool[i]);
      search(i + 1, left - 1, picked, next);
      picked.pop();
    }
  };
  for (let size = 1; size <= Math.min(maxSales, n) && exact.length < maxResults; size++) search(0, size, [], 0);
  return { exact, near: exact.length ? [] : near, complete: nodes <= MAX_NODES };
}

function matchDeposit(sales, {
  amount, date = null, payer, platform, account, windowDays = 7, maxSales = 8, maxResults = 5, connections = [], similarity,
}) {
  const target = cents(amount);
  const depositDay = date ? dayNumber(`${date}T12:00:00.000Z`) : null;

  let scope = sales;
  if (platform) {
    const wanted = String(platform).toLowerCase();
    scope = scope.filter((s) => similarity(s.platform?.name, platform) >= 0.5 || String(s.platform?.name || '').toLowerCase().includes(wanted));
  }
  let payerMatched;
  let payerMatchedBy;
  if (payer) {
    const found = resolvePayer(sales, connections, payer);
    // With platform given, that decides whose sales these are, and payer (often
    // just the bank's label) only narrows it further when it is one of them.
    const isPayer = (s) => found.ids.has(`platform:${s.platform_id}`) || found.ids.has(`buyer:${s.buyer_id}`);
    if (!found.ids.size && !platform) {
      throw Object.assign(new Error(`No buyer, cash-out or marketplace matching "${payer}" has a sale, and no saved payout reference has it. Pass one of these as platform instead, or leave payer out: ${found.known.join(', ') || '(none)'}.`), { toolError: true });
    }
    const used = found.ids.size > 0 && (!platform || scope.some(isPayer));
    payerMatched = used ? found.names : [];
    payerMatchedBy = !used ? null : found.byReference ? 'payout_reference' : 'name';
    if (used) scope = scope.filter(isPayer);
  }

  const { recorded, parts, sameReference } = alreadyRecorded(scope, { target, depositDay, windowDays, memo: squash(payer) });

  // Platforms that have paid into this account before, so "account" can
  // narrow the search even though an unpaid sale has no account yet.
  let accountPlatforms = null;
  if (account) {
    accountPlatforms = new Set(sales.filter((s) => isRealizedSale(s) && s.payout_account && similarity(s.payout_account, account) >= 0.5).map((s) => s.platform_id).filter(Boolean));
    if (!accountPlatforms.size) accountPlatforms = null;
  }

  const excluded = { partial: 0, not_payable: 0 };
  const candidates = [];
  for (const sale of scope.filter(isRealizedSale)) {
    const status = payoutStatus(sale);
    if (status === 'paid' && !needsPayoutBackfill(sale)) continue;
    if (status === 'partial') { excluded.partial += 1; continue; }
    if (depositDay !== null && sale.sale_date && dayNumber(sale.sale_date) > depositDay) continue;
    if (accountPlatforms && !accountPlatforms.has(sale.platform_id)) continue;
    const payable = statusTransitions.isActionAllowed(sale, 'sale', 'mark_paid') || needsPayoutBackfill(sale);
    if (!payable) { excluded.not_payable += 1; continue; }
    // The same expected payout mark_sale_paid measures the deposit against.
    const net = cents(exactExpectedPayout(sale));
    if (net > 0) candidates.push({ sale, net });
  }
  candidates.sort((a, b) => b.net - a.net || new Date(a.sale.sale_date) - new Date(b.sale.sale_date));

  // One payer at a time first, then across payers, so a deposit's likeliest
  // combinations can't be crowded out by chance mixes.
  const payerKey = (c) => c.sale.platform_id || 'none';
  const pools = new Map();
  for (const c of candidates) pools.set(payerKey(c), [...(pools.get(payerKey(c)) || []), c]);
  const options = { target, maxSales, maxResults };
  const searches = [...pools.values()].map((pool) => findSets(pool, options));
  if (pools.size > 1) {
    searches.push(findSets(candidates, { ...options, accept: (picked) => picked.some((c) => payerKey(c) !== payerKey(picked[0])) }));
  }

  const describe = (picked) => {
    const total = picked.reduce((sum, r) => sum + r.net, 0);
    const platforms = [...new Set(picked.map((r) => r.sale.platform?.name || null))];
    return {
      row: {
        sale_ids: picked.map((r) => r.sale.id),
        sales: picked.map((r) => ({
          id: r.sale.id, item: r.sale.inventory.product_name, sale_date: dateOnly(r.sale.sale_date),
          platform: r.sale.platform?.name || null, status: r.sale.workflow_status || r.sale.status || null, expected_net: r.net / 100,
        })),
        total: total / 100,
        difference: (target - total) / 100,
        platforms,
      },
      rank: [platforms.length, picked.length, Math.min(...picked.map((r) => dayNumber(r.sale.sale_date)))],
    };
  };
  const byRank = (a, b) => a.rank[0] - b.rank[0] || a.rank[1] - b.rank[1] || a.rank[2] - b.rank[2];
  const exact = searches.flatMap((s) => s.exact).map(describe).sort(byRank).slice(0, maxResults).map((d) => d.row);
  const closest = exact.length ? [] : searches.flatMap((s) => s.near).map((n) => ({ ...describe(n.picked), diff: n.diff }))
    .sort((a, b) => a.diff - b.diff || byRank(a, b)).slice(0, maxResults).map((d) => d.row);

  const duplicate = recorded.length > 0;
  return {
    deposit: { amount: target / 100, date },
    ...(payerMatched ? { payer_matched: payerMatched, payer_matched_by: payerMatchedBy } : {}),
    possible_duplicate: duplicate,
    ...(duplicate ? { warning: `A payout matching this amount and date window is already recorded (${recorded.map((r) => `${r.payout_date}, ${r.buyer_or_platform || 'no payer'}`).join('; ')}). Do not call mark_sale_paid unless you confirm this is a separate deposit.` } : {}),
    already_recorded: recorded,
    // Paid sales of this amount that came in as part of a bigger deposit.
    ...(parts.length ? { part_of_other_deposits: parts } : {}),
    ...(sameReference.length ? { same_reference: sameReference } : {}),
    // With a likely duplicate nothing is suggested here; what would have been
    // is under unpaid_candidates.
    exact: duplicate ? [] : exact,
    closest: duplicate ? [] : closest,
    ...(duplicate ? {
      unpaid_candidates: {
        warning: 'Not recommended: these unpaid sales only happen to add up to (or near) this amount. Use one only if the user confirms the deposit is not the one in already_recorded.',
        exact,
        closest,
      },
    } : {}),
    candidates_considered: candidates.length,
    search_complete: searches.every((s) => s.complete),
    excluded,
    how_to_record: 'Pass a combination\'s sale_ids to mark_sale_paid with this deposit\'s date and full amount. If the deposit is smaller than the total, mark_sale_paid records the difference as a shortfall.',
  };
}

module.exports = { matchDeposit, resolvePayer };
