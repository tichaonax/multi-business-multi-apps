-- MBM-386: lowering a payment's amount (e.g. $300 -> $100) already raises the
-- expense account balance by the difference (balance = deposits - payments), but
-- the edit ALSO recorded a PAYMENT_ADJUSTMENT deposit for the difference and, for
-- a business-linked account, credited the business account too. Each edit counted
-- the difference two (or three) times. The code no longer does this; this
-- migration removes what earlier edits left behind. Data only, no schema change.

-- 1. The duplicate deposits
CREATE TEMP TABLE mbm386_deposits AS
SELECT id, "expenseAccountId", "sourcePaymentId", amount
FROM expense_account_deposits
WHERE "sourceType" = 'PAYMENT_ADJUSTMENT';

-- Audit trail on the payment that was lowered
UPDATE expense_account_payments p
SET notes = concat_ws(E'\n', NULLIF(p.notes, ''),
      '[MBM-386 balance fix: removed a duplicate $' || to_char(d.amount, 'FM999999990.00') || ' adjustment deposit]')
FROM mbm386_deposits d
WHERE p.id = d."sourcePaymentId";

-- Cash-allocation lines pointing at those deposits (they would block the delete)
DELETE FROM cash_allocation_line_items WHERE "depositId" IN (SELECT id FROM mbm386_deposits);

DELETE FROM expense_account_deposits WHERE id IN (SELECT id FROM mbm386_deposits);

-- The stored balance drops by exactly what was removed
UPDATE expense_accounts a
SET balance = a.balance - s.total, "updatedAt" = now()
FROM (SELECT "expenseAccountId", SUM(amount) AS total FROM mbm386_deposits GROUP BY "expenseAccountId") s
WHERE a.id = s."expenseAccountId";

-- 2. The business-account credits: reversed with a matching DEBIT (ledger kept)
CREATE TEMP TABLE mbm386_credits AS
SELECT t.id, t."businessId", ABS(t.amount) AS amount, t."referenceId", t."createdBy"
FROM business_transactions t
WHERE t."referenceType" = 'PAYMENT_ADJUSTMENT' AND t.type = 'CREDIT';

INSERT INTO business_transactions (id, "businessId", amount, type, description, "referenceId", "referenceType", "balanceAfter", "createdAt", "createdBy", notes)
SELECT gen_random_uuid()::text, c."businessId", -c.amount, 'DEBIT',
       'Reversal of payment adjustment refund — the money never left the expense account (MBM-386)',
       c."referenceId", 'PAYMENT_ADJUSTMENT_REVERSAL',
       COALESCE(b.balance, 0) - SUM(c.amount) OVER (PARTITION BY c."businessId" ORDER BY c.id),
       now(), c."createdBy", 'Reverses business transaction ' || c.id
FROM mbm386_credits c
LEFT JOIN business_accounts b ON b."businessId" = c."businessId";

UPDATE business_accounts b
SET balance = b.balance - s.total, "updatedAt" = now()
FROM (SELECT "businessId", SUM(amount) AS total FROM mbm386_credits GROUP BY "businessId") s
WHERE b."businessId" = s."businessId";

DROP TABLE mbm386_deposits;
DROP TABLE mbm386_credits;
