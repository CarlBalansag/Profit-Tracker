-- Cashout platforms use the cash-out steps (Delivered to Provider, Scanned In).
UPDATE "Platform" SET "workflow_preset" = 'CASHOUT' WHERE "type" = 'Cashout';

-- Their new and unpaid sales move to the cash-out workflow, keeping their
-- step: only steps the cash-out path shares by name, and never a sale that is
-- paid or in an exception (cancelled, returned, disputed...). Everything else
-- is left as it is.
DO $$
DECLARE
  moved integer;
  left_alone integer;
BEGIN
  UPDATE "Sales" s
  SET "workflow_type" = 'CASHOUT'
  FROM "Platform" p
  WHERE s."platform_id" = p."id"
    AND p."type" = 'Cashout'
    AND s."workflow_type" IS DISTINCT FROM 'CASHOUT'
    AND s."paid_at" IS NULL
    AND s."workflow_status" IN ('AWAITING_SHIPMENT', 'OUTBOUND', 'WAITING_FOR_PAYMENT', 'PAID')
    AND UPPER(COALESCE(s."status", '')) NOT IN ('CANCELLED', 'RETURN_IN_PROGRESS', 'RETURNED', 'DISPUTED', 'AUTHENTICATION_FAILED')
    AND UPPER(COALESCE(s."workflow_status", '')) NOT IN ('CANCELLED', 'RETURN_IN_PROGRESS', 'RETURNED', 'DISPUTED', 'AUTHENTICATION_FAILED');
  GET DIAGNOSTICS moved = ROW_COUNT;

  SELECT COUNT(*) INTO left_alone
  FROM "Sales" s JOIN "Platform" p ON p."id" = s."platform_id"
  WHERE p."type" = 'Cashout' AND s."workflow_type" IS DISTINCT FROM 'CASHOUT';

  RAISE NOTICE 'cashout_workflow_preset: % sales moved to CASHOUT, % cashout sales left as they were', moved, left_alone;
END $$;
