// More boxes on a sale: blanks, repeats and the first box's own number left
// out. Shared by the sale's own edit and the transaction window, so both give
// the same boxes for the same input.
function cleanExtraTracking(list, main) {
  const seen = new Set([String(main || '').trim().toUpperCase()]);
  const out = [];
  for (const raw of list || []) {
    const n = String(raw || '').trim();
    if (!n || seen.has(n.toUpperCase())) continue;
    seen.add(n.toUpperCase());
    out.push(n);
  }
  return out;
}

module.exports = { cleanExtraTracking };
