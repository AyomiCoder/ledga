-- Initial schema. Money is always integer kobo (bigint).

-- One global sequence stamps server_seq on every insert/update of synced rows
-- so clients can pull "everything after cursor N".
CREATE SEQUENCE sync_seq;

CREATE TABLE businesses (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name            text NOT NULL,
    provider        text NOT NULL CHECK (provider IN ('moniepoint', 'opay', 'palmpay', 'other')),
    provider_other  text,
    language        text NOT NULL CHECK (language IN ('en', 'pcm', 'yo', 'ha', 'ig')),
    trial_ends_at   timestamptz NOT NULL,
    days_remaining  int NOT NULL DEFAULT 0 CHECK (days_remaining >= 0),
    grace_used      int NOT NULL DEFAULT 0 CHECK (grace_used >= 0),
    created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE outlets (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id  uuid NOT NULL REFERENCES businesses(id),
    name         text NOT NULL,
    created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX outlets_business_id_idx ON outlets (business_id);

CREATE TABLE users (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    phone        text NOT NULL UNIQUE,
    role         text NOT NULL CHECK (role IN ('owner', 'attendant')),
    business_id  uuid REFERENCES businesses(id),
    outlet_id    uuid REFERENCES outlets(id),
    created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE otp_codes (
    id           bigserial PRIMARY KEY,
    phone        text NOT NULL,
    code_hash    text NOT NULL,
    expires_at   timestamptz NOT NULL,
    attempts     int NOT NULL DEFAULT 0,
    consumed_at  timestamptz,
    created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX otp_codes_phone_created_idx ON otp_codes (phone, created_at DESC);

CREATE TABLE sessions (
    token_hash    text PRIMARY KEY,
    user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at    timestamptz NOT NULL DEFAULT now(),
    last_seen_at  timestamptz NOT NULL DEFAULT now(),
    expires_at    timestamptz NOT NULL
);
CREATE INDEX sessions_user_id_idx ON sessions (user_id);

CREATE TABLE business_days (
    id                  uuid PRIMARY KEY, -- client-generated
    outlet_id           uuid NOT NULL REFERENCES outlets(id),
    page_no             int NOT NULL,
    date                date NOT NULL,
    opening_cash_kobo   bigint NOT NULL CHECK (opening_cash_kobo >= 0),
    opening_float_kobo  bigint NOT NULL CHECK (opening_float_kobo >= 0),
    closing_cash_kobo   bigint CHECK (closing_cash_kobo >= 0),
    closing_float_kobo  bigint CHECK (closing_float_kobo >= 0),
    closed_at           timestamptz,
    client_updated_at   timestamptz NOT NULL,
    server_seq          bigint NOT NULL DEFAULT nextval('sync_seq'),
    UNIQUE (outlet_id, date)
);
CREATE INDEX business_days_outlet_seq_idx ON business_days (outlet_id, server_seq);

-- Entries are append-only: the server never updates a row after insert.
CREATE TABLE entries (
    id                 uuid PRIMARY KEY, -- client-generated
    outlet_id          uuid NOT NULL REFERENCES outlets(id),
    day_id             uuid NOT NULL REFERENCES business_days(id),
    user_id            uuid NOT NULL REFERENCES users(id),
    type               text NOT NULL CHECK (type IN ('withdrawal', 'transfer', 'deposit', 'bill', 'move_to_float', 'move_to_cash', 'expense', 'adjustment', 'reversal')),
    amount_kobo        bigint NOT NULL CHECK (amount_kobo >= 0),
    charge_kobo        bigint NOT NULL CHECK (charge_kobo >= 0),
    fee_kobo           bigint NOT NULL CHECK (fee_kobo >= 0),
    charge_method      text CHECK (charge_method IN ('cash', 'swipe')),
    charge_custom      boolean NOT NULL DEFAULT false,
    status             text NOT NULL CHECK (status IN ('done', 'pending')),
    link_kind          text CHECK (link_kind IN ('settles', 'reverses', 'voids', 'corrects')),
    link_id            uuid,
    adjustment_reason  text,
    cash_delta_kobo    bigint,
    float_delta_kobo   bigint,
    customer_phone     text,
    reference          text,
    note               text,
    created_at         timestamptz NOT NULL,
    server_seq         bigint NOT NULL DEFAULT nextval('sync_seq'),
    received_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX entries_outlet_seq_idx ON entries (outlet_id, server_seq);
CREATE INDEX entries_day_id_idx ON entries (day_id);

CREATE TABLE rate_cards (
    outlet_id              uuid NOT NULL REFERENCES outlets(id),
    kind                   text NOT NULL CHECK (kind IN ('withdrawal', 'transfer')),
    bands                  jsonb NOT NULL,
    default_charge_method  text NOT NULL CHECK (default_charge_method IN ('cash', 'swipe')),
    updated_at             timestamptz NOT NULL,
    server_seq             bigint NOT NULL DEFAULT nextval('sync_seq'),
    PRIMARY KEY (outlet_id, kind)
);
CREATE INDEX rate_cards_outlet_seq_idx ON rate_cards (outlet_id, server_seq);

CREATE TABLE day_purchases (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    business_id   uuid NOT NULL REFERENCES businesses(id),
    provider_ref  text NOT NULL UNIQUE,
    amount_kobo   bigint NOT NULL CHECK (amount_kobo >= 0),
    days_added    int NOT NULL,
    created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE day_usage (
    business_id  uuid NOT NULL REFERENCES businesses(id),
    date         date NOT NULL,
    created_at   timestamptz NOT NULL DEFAULT now(),
    UNIQUE (business_id, date)
);
