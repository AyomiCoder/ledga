-- How the customer gave the agent the money for a transfer: cash in hand, or by transfer/card into the POS.
-- NULL on older rows means cash.
ALTER TABLE entries ADD COLUMN paid_with TEXT CHECK (paid_with IN ('cash', 'swipe'));
