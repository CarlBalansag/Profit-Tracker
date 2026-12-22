// A box that changes carrier on the way (FedEx, then USPS) has two tracking
// numbers. handoff_tracking_numbers holds the second ones in box order: slot 0
// is the sale's tracking_number, slot n is extra_tracking_numbers[n - 1].
import { detectCarrier } from './carrier';
import { trackingResultText } from './trackingStatus';

export const handoffNumber = (sale, slot = 0) => sale?.handoff_tracking_numbers?.[slot] || null;

const nameOf = (number, info, fallback) => {
  const chip = detectCarrier(number);
  return info?.carrier || (chip && chip.label !== 'Track' ? chip.label : fallback);
};
const MOVING = (info) => Boolean(info?.trackable) && !['Pre-Transit', 'Unknown'].includes(info.status);

// The box's two steps, and which one it is on. Null for an ordinary box.
export function handoffSteps(sale, slot = 0) {
  const second = handoffNumber(sale, slot);
  if (!second) return null;
  const first = slot === 0 ? sale.tracking_number : sale.extra_tracking_numbers?.[slot - 1];
  const results = sale.extra_tracking_info || {};
  const firstInfo = (slot === 0 ? sale.tracking_info : results[first]) || null;
  const secondInfo = results[second] || null;
  const handed = MOVING(secondInfo);
  const from = nameOf(first, firstInfo, 'First carrier');
  const to = nameOf(second, secondInfo, 'Second carrier');
  const arrived = firstInfo?.trackable && firstInfo.status === 'Delivered';
  return {
    from, to, handed,
    firstText: handed ? `Handed to ${to}` : trackingResultText(firstInfo),
    // The first carrier can report the delivery when the second won't answer.
    secondText: secondInfo ? trackingResultText(secondInfo) : (arrived ? 'Delivered' : `Starts when ${from} hands it over`),
    second,
    // What the package as a whole is doing: number and result of the carrier
    // that has it now.
    current: handed && !(arrived && secondInfo.status !== 'Delivered')
      ? { number: second, info: secondInfo }
      : { number: first, info: firstInfo },
  };
}

// The second numbers for a save, lined up with the boxes that have a number:
// [{ number, handoff }] in, what the API takes out.
export function boxesForSave(boxes) {
  const filled = boxes.map((b) => ({ number: String(b.number || '').trim(), handoff: String(b.handoff || '').trim() })).filter((b) => b.number);
  const handoff_tracking_numbers = filled.map((b) => b.handoff);
  while (handoff_tracking_numbers.length && !handoff_tracking_numbers.at(-1)) handoff_tracking_numbers.pop();
  return { tracking_number: filled[0]?.number || '', extra_tracking_numbers: filled.slice(1).map((b) => b.number), handoff_tracking_numbers };
}
