// Every row a purchase delete takes with it: the purchase, its sales, their
// refunds and any cashout commitment linked to a sale. Snapshotted before the
// delete so the Activity log can put all of it back.
async function deletedPurchaseRefs(tx, inventoryId) {
  const sales = (await tx.sales.findMany({ where: { inventory_id: inventoryId }, select: { id: true } })).map((s) => s.id);
  const refunds = await tx.refund.findMany({
    where: { OR: [{ inventory_id: inventoryId }, ...(sales.length ? [{ sale_id: { in: sales } }] : [])] },
    select: { id: true },
  });
  const commitments = sales.length
    ? await tx.cashoutCommitment.findMany({ where: { sale_id: { in: sales } }, select: { id: true } })
    : [];
  return {
    inventory: [inventoryId],
    sales,
    refund: refunds.map((r) => r.id),
    cashoutCommitment: commitments.map((c) => c.id),
  };
}

module.exports = { deletedPurchaseRefs };
