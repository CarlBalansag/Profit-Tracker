'use strict';

// Parsers for the two public deal boards behind Inventory > Other cash-outs.
// Both list what many buying groups (cash-outs) pay for each product. The
// owners agreed to us reading them. Each parser turns one board into the same
// shape:
//   { updatedAt, groupNames: { key: name }, products: [{ id, upc, model, title,
//     names, retail, image, offers: [{ group, payout, available, expiresAt,
//     capacity, url }] }] }
// `group` is a short key ("points4days") shared by both boards so the same
// group from both can be merged.

const money = (value) => {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null;
};
const text = (value, max = 300) => (typeof value === 'string' ? value.trim().slice(0, max) : '') || null;
const isoDate = (value) => {
  if (value === null || value === undefined || value === '') return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
};
const httpsUrl = (value) => (typeof value === 'string' && /^https:\/\//i.test(value) ? value.slice(0, 2000) : null);

// "sellerspeed:portal.miamibuyinggroup.com" or "www.bfmr.com" -> "miamibuyinggroup" / "bfmr".
function groupKeyFromHost(value) {
  const host = String(value || '').split(':').pop().toLowerCase().trim();
  return host.replace(/^(www|portal|app)\./, '').replace(/\.[a-z]+$/, '') || null;
}

function capacityOf(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const num = (v) => (Number.isFinite(Number(v)) && v !== null && v !== '' ? Number(v) : null);
  return {
    pct: num(raw.pct),
    committed: num(raw.committed),
    total: num(raw.total),
    full: raw.full === true,
    locked: raw.locked === true,
    userLimit: num(raw.userLimit),
  };
}

// Board 1: a JSON file. { updated, deals: { "model:X,upc:Y": [offer, ...] } }.
function parseJsonBoard(body) {
  const data = typeof body === 'string' ? JSON.parse(body) : body;
  if (!data || typeof data !== 'object' || !data.deals || typeof data.deals !== 'object') {
    throw new Error('unexpected format (no deals)');
  }
  const groupNames = {};
  const products = [];
  for (const [key, rawOffers] of Object.entries(data.deals)) {
    if (!Array.isArray(rawOffers) || rawOffers.length === 0) continue;
    const ids = Object.fromEntries(String(key).split(',').map((part) => {
      const at = part.indexOf(':');
      return at > 0 ? [part.slice(0, at).trim(), part.slice(at + 1).trim()] : [part.trim(), ''];
    }));
    const titles = [];
    let retail = null;
    let image = null;
    const offers = [];
    for (const raw of rawOffers) {
      if (!raw || typeof raw !== 'object') continue;
      const group = groupKeyFromHost(raw.source);
      const payout = money(raw.groupPrice);
      if (!group || payout === null) continue;
      const title = text(raw.title);
      if (title) titles.push(title);
      for (const p of Array.isArray(raw.productList) ? raw.productList : []) {
        if (text(p?.name)) titles.push(text(p.name));
        if (!image && httpsUrl(p?.image)) image = httpsUrl(p.image);
      }
      retail = retail ?? money(raw.retailPrice);
      if (!groupNames[group]) groupNames[group] = String(raw.source || '').split(':').pop().replace(/^(www|portal)\./, '');
      offers.push({ group, payout, available: raw.isAvailable !== false, expiresAt: null, capacity: null, url: httpsUrl(raw.url) });
    }
    if (offers.length === 0) continue;
    products.push({
      id: `j:${key}`,
      upc: text(ids.upc, 40),
      model: text(ids.model, 80),
      title: titles[0] || text(ids.model) || text(ids.upc) || 'Unnamed product',
      names: [...new Set(titles)].slice(0, 6),
      retail,
      image,
      offers,
    });
  }
  return { updatedAt: isoDate(data.updated), groupNames, products };
}

// Pulls the balanced JSON object starting at `start` out of a longer string.
function balancedObject(source, start) {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < source.length; i += 1) {
    const c = source[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (c === '\\') escaped = true;
      else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') inString = true;
    else if (c === '{') depth += 1;
    else if (c === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  throw new Error('unexpected format (board data cut short)');
}

// Board 2: a web page whose deal data is embedded in the page's script data
// (Next.js flight chunks). We read the {"board":…,"status":…} object from it.
function parseEmbeddedBoard(html) {
  const chunkPattern = /self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)/g;
  let flight = '';
  let match;
  while ((match = chunkPattern.exec(String(html || '')))) flight += JSON.parse(match[1]);
  const start = flight.indexOf('{"board":');
  if (start < 0) throw new Error('unexpected format (no board data in the page)');
  const data = JSON.parse(balancedObject(flight, start));
  const deals = data?.board?.deals;
  if (!Array.isArray(deals)) throw new Error('unexpected format (no deals)');

  const groupNames = {};
  for (const g of Array.isArray(data.status?.groups) ? data.status.groups : []) {
    const key = text(g?.slug, 60);
    if (key) groupNames[key.toLowerCase()] = text(g.name, 80) || key;
  }
  const products = [];
  for (const deal of deals) {
    if (!deal || typeof deal !== 'object') continue;
    const offers = [];
    for (const raw of Array.isArray(deal.offers) ? deal.offers : []) {
      const group = text(raw?.group, 60)?.toLowerCase();
      const payout = money(raw?.price);
      if (!group || payout === null) continue;
      // Buy links on this board are its own redirects, so none are kept.
      offers.push({ group, payout, available: raw.available !== false, expiresAt: isoDate(raw.expiresAt), capacity: capacityOf(raw.capacity), url: null });
    }
    if (offers.length === 0) continue;
    const title = text(deal.title) || 'Unnamed product';
    products.push({
      id: `e:${text(deal.id, 60) || title}`,
      upc: text(deal.upc, 40),
      model: text(deal.model, 80),
      title,
      names: [title],
      retail: money(deal.retailPrice),
      image: null,
      offers,
    });
  }
  const updated = data.board?.meta?.updated ?? data.status?.updatedAt;
  return { updatedAt: isoDate(typeof updated === 'number' ? Math.round(updated) : updated), groupNames, products };
}

module.exports = { parseJsonBoard, parseEmbeddedBoard, groupKeyFromHost, balancedObject };
