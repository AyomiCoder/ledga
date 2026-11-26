-- Several POS per stand: each page lists its POS with opening/closing balances,
-- and each entry says which POS it was on. Older rows keep NULL (one POS).
ALTER TABLE business_days ADD COLUMN pos JSONB;
ALTER TABLE entries ADD COLUMN pos_id TEXT;
