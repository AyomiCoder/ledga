-- Sign in with a password as well as an SMS code.
ALTER TABLE users ADD COLUMN password_hash text;

-- Failed password sign-ins, for rate limiting per phone.
CREATE TABLE login_failures (
    id          bigserial PRIMARY KEY,
    phone       text NOT NULL,
    created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX login_failures_phone_time ON login_failures (phone, created_at);
