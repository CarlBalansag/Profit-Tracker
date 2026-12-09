'use strict';

// Inventory > Other cash-outs: what other buying groups pay for the items the
// user has in stock, read from two public deal boards (their owners agreed).
//
// Light on the boards: each is read at most once every 30 minutes for all
// users together (they refresh about that often themselves), one request at a
// time, with a plain client name and no sign-in. When a read fails, the last
// good copy keeps being used and the board shows as out of date.

const prisma = require('../../prisma');
const { parseJsonBoard, parseEmbeddedBoard } = require('./parse');

const stockMatch = import('../../../shared/stockMatch.mjs');

const REFRESH_MS = 30 * 60 * 1000;
// After a failed read, wait this long before trying the board again.
const RETRY_MS = 5 * 60 * 1000;
const TIMEOUT_MS = 20 * 1000;
const MAX_BYTES = 15 * 1024 * 1024;
const USER_AGENT = 'ProfitTracker/1.0 (deal board reader; read every 30 min)';

const FEEDS = [
  { id: 'tbs', name: 'TBS', site: 'https://tbs.dapper.codes/', url: 'https://tbs.dapper.codes/deals.json', parse: parseJsonBoard },
  { id: 'resellflo', name: 'Resellflo Deals', site: 'https://deals.resellflo.com/', url: 'https://deals.resellflo.com/', parse: parseEmbeddedBoard },
];

// Our own connected cash-outs, by the group key the boards use.
const PROVIDER_GROUPS = { p4d: 'points4days', la: 'earnfrombuying' };

// feed id -> { data, fetchedAt, error, failedAt, pending }
const cache = new Map();

async function download(feed, fetchImpl) {
  const res = await fetchImpl(feed.url, {
    headers: { 'User-Agent': USER_AGENT, Accept: 'application/json, text/html;q=0.9' },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`the board answered ${res.status}`);
  const body = await res.text();
  if (body.length > MAX_BYTES) throw new Error('the board sent more data than expected');
  return body;
}

// One board's data, from the cache while it's fresh. Never throws: a failed
// read returns the last good copy (or none) with the error.
async function readFeed(feed, { fetchImpl = fetch, now = Date.now() } = {}) {
  const entry = cache.get(feed.id) || {};
  const fresh = entry.data && now - entry.fetchedAt < REFRESH_MS;
  const coolingDown = entry.failedAt && now - entry.failedAt < RETRY_MS;
  if (fresh || coolingDown) return entry;
  if (entry.pending) return entry.pending;

  const pending = (async () => {
    try {
      const data = feed.parse(await download(feed, fetchImpl));
      const next = { data, fetchedAt: now, error: null, failedAt: null };
      cache.set(feed.id, next);
      return next;
    } catch (err) {
      console.warn(`[market] ${feed.id} read failed:`, err.message);
      const next = { ...entry, pending: null, error: err.message || 'could not read the board', failedAt: now };
      cache.set(feed.id, next);
      return next;
    }
  })();
  cache.set(feed.id, { ...entry, pending });
  return pending;
}

const productKey = (p) => (p.upc && /^\d{8,14}$/.test(p.upc.replace(/\D/g, '')) && p.upc.replace(/\D/g, '').replace(/^0+/, ''))
  || (p.model && `m:${p.model.toLowerCase().replace(/[^a-z0-9]/g, '')}`)
  || p.id;

// One group's offer from several boards: the one still taking units, then the
// higher payout, filling in an end date, capacity or link from the others.
function mergeOffers(offers) {
  const byGroup = new Map();
  for (const offer of offers) {
    const list = byGroup.get(offer.group) || [];
    list.push(offer);
    byGroup.set(offer.group, list);
  }
  return [...byGroup.values()].map((list) => {
    const sorted = [...list].sort((a, b) => (b.available - a.available) || b.payout - a.payout);
    const best = { ...sorted[0] };
    for (const other of sorted.slice(1)) {
      if (!best.expiresAt && other.expiresAt) best.expiresAt = other.expiresAt;
      if (!best.capacity && other.capacity) best.capacity = other.capacity;
      if (!best.url && other.url) best.url = other.url;
    }
    return best;
  });
}

// Both boards' products as one list, the same product (same UPC, else model)
// once, with every group's offer.
function mergeBoards(boards) {
  const groupNames = {};
  const byKey = new Map();
  for (const board of boards) {
    Object.assign(groupNames, board.groupNames);
    for (const product of board.products) {
      const key = productKey(product);
      const existing = byKey.get(key);
      if (!existing) {
        byKey.set(key, { ...product, id: key, offers: [...product.offers] });
        continue;
      }
      existing.names = [...new Set([...existing.names, ...product.names])].slice(0, 8);
      existing.upc = existing.upc || product.upc;
      existing.model = existing.model || product.model;
      existing.retail = existing.retail ?? product.retail;
      existing.image = existing.image || product.image;
      existing.offers.push(...product.offers);
    }
  }
  const products = [...byKey.values()].map((p) => ({
    ...p,
    offers: mergeOffers(p.offers).sort((a, b) => (b.available - a.available) || b.payout - a.payout),
  }));
  return { groupNames, products };
}

// The user's in-stock item names matched to other groups' offers. Returns
// { feeds: [...status], items: [{ product_name, matches: [...] }], groupNames,
//   connectedGroups }. Item costs are left to the app, which already has them.
async function stockOffers(userId, opts = {}) {
  const { matchName, prepareCandidate } = await stockMatch;
  const results = [];
  for (const feed of FEEDS) results.push({ feed, entry: await readFeed(feed, opts) });

  const feeds = results.map(({ feed, entry }) => ({
    id: feed.id,
    name: feed.name,
    site: feed.site,
    ok: Boolean(entry.data) && !entry.error,
    error: entry.error || null,
    updatedAt: entry.data?.updatedAt || null,
    fetchedAt: entry.fetchedAt ? new Date(entry.fetchedAt).toISOString() : null,
    products: entry.data?.products.length || 0,
  }));
  const merged = mergeBoards(results.filter(({ entry }) => entry.data).map(({ entry }) => entry.data));
  const candidates = merged.products.map((product) => ({
    product,
    prepared: prepareCandidate({ names: product.names, ids: [product.upc, product.model].filter(Boolean) }),
  }));

  const [rows, connections] = await Promise.all([
    prisma.inventory.findMany({
      where: { user_id: userId, qty_on_hand: { gt: 0 } },
      select: { product_name: true },
      distinct: ['product_name'],
    }),
    prisma.cashoutConnection.findMany({ where: { user_id: userId }, select: { provider: true } }),
  ]);

  const items = [];
  for (const name of new Set(rows.map((row) => row.product_name))) {
    const matches = matchName(name, candidates).slice(0, 3).map(({ candidate, score, level, how }) => ({
      ...candidate.product,
      score: Math.round(score * 100) / 100,
      level,
      how,
    }));
    if (matches.length) items.push({ product_name: name, matches });
  }

  const connectedGroups = [...new Set(connections.map((c) => PROVIDER_GROUPS[c.provider]).filter(Boolean))];
  return { feeds, items, groupNames: merged.groupNames, connectedGroups };
}

const _resetCache = () => cache.clear();

module.exports = { stockOffers, readFeed, mergeBoards, FEEDS, REFRESH_MS, _resetCache };
