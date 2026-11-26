-- Things an owner did that aren't transactions, kept for an admin view later. Agents never see this.
-- First use: "balance_update", when an agent corrects cash at hand or a POS balance by hand
-- (account = 'cash' or the POS id; before/after are what the app showed and what they typed).
CREATE TABLE audit_log (
    id           bigserial PRIMARY KEY,
    business_id  uuid NOT NULL REFERENCES businesses(id),
    outlet_id    uuid NOT NULL REFERENCES outlets(id),
    user_id      uuid NOT NULL REFERENCES users(id),
    action       text NOT NULL,
    day_id       uuid REFERENCES business_days(id),
    entry_id     uuid,
    account      text,
    before_kobo  bigint,
    after_kobo   bigint,
    created_at   timestamptz NOT NULL, -- on the phone
    received_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_log_business ON audit_log (business_id, created_at DESC);
