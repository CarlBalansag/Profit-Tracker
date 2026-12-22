// A sale's boxes: the tracking numbers beyond its first one, and the second
// number of any box that changes carrier on the way (FedEx, then USPS). Shared
// by every route that writes them.
const { detectCarrier } = require('./carriers/detect');

const keyOf = (value) => String(value ?? '').replace(/\s+/g, '').toUpperCase();

// A number copied off a label with its spaces is saved without them. Text no
// carrier uses is only trimmed. Null when there is nothing.
function cleanTracking(value) {
  const text = String(value ?? '').trim();
  if (!text) return null;
  const joined = text.replace(/\s+/g, '');
  return joined !== text && detectCarrier(joined) ? joined : text;
}

// The boxes as they are stored. `handoffs` lines up with [main, ...extras] as
// sent. Blank boxes, repeats, and the first box's own number are left out,
// each taking its second number with it. A number given as some box's second
// number is that box, not another one.
function cleanBoxes(main, extras, handoffs) {
  const second = (i, own) => {
    const number = cleanTracking((handoffs || [])[i]);
    return number && keyOf(number) !== keyOf(own) ? number : '';
  };
  const first = cleanTracking(main);
  const all = [{ number: first, second: first ? second(0, first) : '' }];
  const seen = new Set([keyOf(first)]);
  (extras || []).forEach((raw, i) => {
    const number = cleanTracking(raw);
    if (!number || seen.has(keyOf(number))) return;
    seen.add(keyOf(number));
    all.push({ number, second: second(i + 1, number) });
  });
  // The number is already the first box: the boxes were typed in the wrong
  // order. Saved as is, the package would count twice and never be delivered.
  if (first && all.some((box, i) => i > 0 && keyOf(box.second) === keyOf(first))) {
    throw Object.assign(new Error(`${first} is already this sale's first tracking number. Put the first carrier's number there, and this one as its second carrier.`), { status: 400, toolError: true });
  }
  const seconds = new Set(all.map((box) => keyOf(box.second)).filter(Boolean));
  const boxes = all.filter((box, i) => i === 0 || !seconds.has(keyOf(box.number)));
  const handoff = boxes.map((box) => box.second);
  while (handoff.length && !handoff[handoff.length - 1]) handoff.pop();
  return { extra_tracking_numbers: boxes.slice(1).map((box) => box.number), handoff_tracking_numbers: handoff };
}

const cleanExtraTracking = (list, main) => cleanBoxes(main, list).extra_tracking_numbers;

// What an edit writes to the sale's boxes; {} when it touches none of them.
// A client that sends boxes without second numbers keeps each box's own: found
// by its number, or by its place when the number itself was corrected.
function boxesPatch(existing, { tracking_number, extra_tracking_numbers: extras, handoff_tracking_numbers: handoffs }) {
  if (tracking_number === undefined && extras === undefined && handoffs === undefined) return {};
  const main = tracking_number !== undefined ? tracking_number : existing.tracking_number;
  const oldExtras = existing.extra_tracking_numbers || [];
  const oldHandoffs = existing.handoff_tracking_numbers || [];
  const nextExtras = extras !== undefined ? extras : oldExtras;
  // A box moved to first place brings its own second number.
  const moved = oldExtras.findIndex((n) => keyOf(n) === keyOf(main));
  const kept = () => [oldHandoffs[moved + 1] || '', ...nextExtras.map((raw, i) => {
    const at = oldExtras.findIndex((n) => keyOf(n) === keyOf(raw));
    if (at >= 0) return oldHandoffs[at + 1] || '';
    const corrected = nextExtras.length === oldExtras.length
      && !nextExtras.some((n) => keyOf(n) === keyOf(oldExtras[i]));
    return corrected ? oldHandoffs[i + 1] || '' : '';
  })];
  const boxes = cleanBoxes(main, nextExtras, handoffs !== undefined ? handoffs : kept());
  // An edit of the first number alone leaves the other boxes as they are
  // (unless one of them is that number: then it is the first box now).
  if (extras === undefined && handoffs === undefined && boxes.extra_tracking_numbers.length === oldExtras.length) return { handoff_tracking_numbers: boxes.handoff_tracking_numbers };
  return boxes;
}

module.exports = { cleanTracking, cleanBoxes, cleanExtraTracking, boxesPatch };
