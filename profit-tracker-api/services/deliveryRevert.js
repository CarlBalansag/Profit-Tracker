'use strict';

// The "you reverted this delivery" mark. When an automatic delivered move
// (status action mark_delivered, done by the carrier check or the email sync)
// is undone, the record remembers it, so no automatic source moves it to
// delivered again. The mark holds only while the tracking number is the same
// and the status hasn't moved since (a manual move or Check Status clears it
// by changing the status-changed time).

const normalize = (tracking) => String(tracking ?? '').toUpperCase().replace(/\s+/g, '');
const CHANGED_AT = { inventory: 'receiving_status_changed_at', sale: 'workflow_status_changed_at' };

function isDeliveryReverted(kind, record) {
  if (!record?.delivery_reverted_at || !record.delivery_reverted_tracking) return false;
  const tracking = normalize(record.tracking_number);
  if (!tracking || normalize(record.delivery_reverted_tracking) !== tracking) return false;
  const changed = record[CHANGED_AT[kind]];
  return !(changed && new Date(changed) > new Date(record.delivery_reverted_at));
}

// Called inside undoStatus's transaction, after the undo's writes.
async function markDeliveryReverted(tx, userId, entry) {
  if (entry.kind !== 'status' || entry.detail?.action !== 'mark_delivered') return false;
  const isSale = entry.record_type === 'sale';
  // Undoing an undo (a redo) puts the delivery back, and a redo restores the
  // old status-changed time, which is earlier than the mark, so the mark would
  // stay active on a delivered record. Clear it instead of setting it.
  if (entry.detail.undo) {
    const clear = { delivery_reverted_at: null, delivery_reverted_tracking: null };
    if (isSale) await tx.sales.updateMany({ where: { id: entry.record_id, inventory: { user_id: userId } }, data: clear });
    else await tx.inventory.updateMany({ where: { id: entry.record_id, user_id: userId }, data: clear });
    return false;
  }
  const current = isSale
    ? await tx.sales.findUnique({ where: { id: entry.record_id } })
    : await tx.inventory.findUnique({ where: { id: entry.record_id } });
  const tracking = normalize(current?.tracking_number);
  if (!tracking) return false;
  const data = { delivery_reverted_at: new Date(), delivery_reverted_tracking: tracking };
  const result = isSale
    ? await tx.sales.updateMany({ where: { id: entry.record_id, inventory: { user_id: userId } }, data })
    : await tx.inventory.updateMany({ where: { id: entry.record_id, user_id: userId }, data });
  return result.count === 1;
}

// `client` is prisma or a transaction. Clears both columns on every row of the
// user that carries this tracking number. Rows store the number as typed and a
// carrier lookup matches it exactly, so both the raw value and its normalized
// form are matched: exactly the rows a lookup would move.
async function clearDeliveryRevert(client, userId, trackingNumber) {
  const tracking = normalize(trackingNumber);
  if (!tracking) return;
  const numbers = [...new Set([String(trackingNumber), tracking])];
  const data = { delivery_reverted_at: null, delivery_reverted_tracking: null };
  await client.inventory.updateMany({ where: { user_id: userId, tracking_number: { in: numbers } }, data });
  await client.sales.updateMany({ where: { inventory: { user_id: userId }, tracking_number: { in: numbers } }, data });
}

module.exports = { isDeliveryReverted, markDeliveryReverted, clearDeliveryRevert };
