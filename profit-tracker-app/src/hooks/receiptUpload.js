import { requireSuccessfulResponse } from './apiResponse';

export const MAX_RECEIPT_BYTES = 5 * 1024 * 1024;
export const RECEIPT_ACCEPT = 'image/jpeg,image/png,image/webp,image/gif,application/pdf,.jpg,.jpeg,.png,.webp,.gif,.pdf';
const ALLOWED_RECEIPT_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
  'application/pdf',
]);

export function validateReceiptFile(file) {
  if (!file) throw new Error('Select a receipt to upload.');
  if (!ALLOWED_RECEIPT_TYPES.has(file.type)) {
    throw new Error('Use a JPEG, PNG, WebP, GIF, or PDF receipt.');
  }
  if (file.size > MAX_RECEIPT_BYTES) {
    throw new Error('Receipt exceeds the 5 MB size limit.');
  }
}

export function readReceiptFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('Could not read the receipt file.'));
    reader.readAsDataURL(file);
  });
}

export async function attachInventoryReceipt(apiFetch, inventoryId, fileData, fileName) {
  const response = await apiFetch('/api/receipts/attach', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify({ itemType: 'inventory', itemId: inventoryId, fileData, fileName }),
  });
  await requireSuccessfulResponse(response, 'Could not attach receipt');
  return response.json();
}

export async function saveInventoryWithReceipt({ apiFetch, formData, existingInventoryId = null, receipt = null }) {
  const fileData = receipt ? await readReceiptFile(receipt) : null;
  let inventoryId = existingInventoryId;
  let activityId = null;

  if (!inventoryId) {
    const response = await apiFetch('/api/inventory', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify(formData),
    });
    await requireSuccessfulResponse(response, 'Could not save transaction');
    const inventory = await response.json();
    inventoryId = inventory.id;
    activityId = inventory.activity_id ?? null;
    if (!inventoryId) throw new Error('Transaction was saved without an inventory ID.');
  }

  if (!receipt) {
    if (existingInventoryId) throw new Error('Select a receipt to finish attaching it to the saved transaction.');
    return { inventoryId, activityId, attachedReceipt: false };
  }

  try {
    await attachInventoryReceipt(apiFetch, inventoryId, fileData, receipt.name);
  } catch (error) {
    error.inventoryId = inventoryId;
    error.transactionSaved = true;
    throw error;
  }

  return { inventoryId, activityId, attachedReceipt: true };
}

// Several purchases from one receipt: saved together in one call (one Undo
// removes them all), then the receipt is attached to each. If attaching fails
// part way, the error carries the purchases still without it, so a retry
// (pendingIds) only attaches the receipt and does not save the items again.
export async function saveInventoryBatchWithReceipt({ apiFetch, items, pendingIds = null, receipt = null, requestId }) {
  const fileData = receipt ? await readReceiptFile(receipt) : null;
  let ids = pendingIds;
  let activityId = null;

  if (!ids) {
    const response = await apiFetch('/api/inventory/batch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ items, request_id: requestId }),
    });
    await requireSuccessfulResponse(response, 'Could not save transaction');
    const saved = await response.json();
    ids = (saved.items || []).map((item) => item.id);
    activityId = saved.activity_id ?? null;
    if (ids.length === 0) throw new Error('Transaction was saved without inventory IDs.');
  }

  if (!receipt) {
    if (pendingIds) throw new Error('Select a receipt to finish attaching it to the saved items.');
    return { inventoryIds: ids, activityId, attachedReceipt: false };
  }

  for (let i = 0; i < ids.length; i += 1) {
    try {
      await attachInventoryReceipt(apiFetch, ids[i], fileData, receipt.name);
    } catch (error) {
      error.pendingIds = ids.slice(i);
      error.transactionSaved = true;
      throw error;
    }
  }
  return { inventoryIds: ids, activityId, attachedReceipt: true };
}
