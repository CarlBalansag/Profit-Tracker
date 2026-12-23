// What a commitment is for: the deal's name, the item's name and its code,
// saved on the CashoutCommitment row. The provider only describes a deal while
// it is listed, so without this a commitment turns into two bare ids the day
// its deal ends.
const ASIN_IN_URL = /amazon\.com\/(?:.*\/)?(?:dp|gp\/product)\/([A-Z0-9]{10})(?:[/?#]|$)/i;

// `deal` and `item` are the adapters' normalized shapes (eb.js, la.js, p4d.js).
// Only what the provider gives: nothing here is guessed.
function dealDetails(deal, item) {
  if (!deal) return {};
  const codes = (item?.upcs || []).map(String).filter(Boolean);
  // EB puts a model number where a UPC goes for some items.
  const upc = codes.find((code) => /^\d{12,13}$/.test(code)) || null;
  const asin = (item?.purchaseLinks || []).map((link) => String(link?.url || '').match(ASIN_IN_URL)?.[1]).find(Boolean) || null;
  return {
    deal_name: deal.name || null,
    item_name: item?.name || null,
    item_upc: upc,
    item_model: item?.sku || codes.find((code) => code !== upc && !/^\d{12,13}$/.test(code)) || null,
    item_asin: asin ? asin.toUpperCase() : null,
  };
}

// The details a row doesn't have yet, from a deal that is still listed.
function missingDetails(row, deal) {
  const item = (deal?.items || []).find((i) => String(i.id) === String(row.external_item_id));
  return Object.fromEntries(Object.entries(dealDetails(deal, item)).filter(([key, value]) => value && !row[key]));
}

module.exports = { dealDetails, missingDetails };
