-- An agent can sign off a page and start another on the same date (closing early, then more
-- customers come). Pages are told apart by id and page number, not by date.
ALTER TABLE business_days DROP CONSTRAINT IF EXISTS business_days_outlet_id_date_key;
CREATE INDEX IF NOT EXISTS business_days_outlet_date_idx ON business_days (outlet_id, date);
