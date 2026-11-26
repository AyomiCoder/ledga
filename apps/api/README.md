# Ledjah API

Go backend for Ledjah: login, backup/sync, and buying days of use. The phone is
the source of truth; this server stores what it's sent and hands it back.

## Run

```sh
make run               # starts Postgres (docker compose, :5433) and the API on :8080
make test              # unit tests, no DB needed
make test-integration  # starts Postgres, runs everything against a throwaway database
make build             # -> bin/api
make vet               # go vet + gofmt check
```

Migrations in `internal/db/migrations/*.sql` are applied on startup. In dev,
OTP codes are printed in the server log.

## Environment

| Var | Default | Notes |
| --- | --- | --- |
| `DATABASE_URL` | — (Makefile: local compose DB) | required |
| `PORT` | `8080` | |
| `APP_ENV` | `dev` | `dev` or `prod` |
| `PAYMENT_WEBHOOK_SECRET` | `dev-webhook-secret` in dev | required in prod |
| `OTP_PEPPER` | `dev-otp-pepper` in dev | required in prod; mixed into OTP hashes |
| `CORS_ORIGIN` | `http://localhost:5180` | |
| `TEST_DATABASE_URL` | unset | integration tests skip unless set |

## Endpoints

Money is integer kobo. JSON is snake_case. Errors are
`{"error": {"code": "...", "message": "..."}}`. `/v1` routes need
`Authorization: Bearer <token>` except auth and webhooks.

| Method | Path | |
| --- | --- | --- |
| GET | `/healthz` | `{"ok":true}`, pings DB |
| POST | `/v1/auth/otp` | `{phone}` → sends 6-digit code; 5/phone/hour |
| POST | `/v1/auth/verify` | `{phone, code}` → `{token, user, business}` |
| POST | `/v1/auth/logout` | ends the session |
| GET | `/v1/me` | `{user, business, outlet, days}` |
| POST | `/v1/business` | `{name, provider, provider_other?, language}`; 409 if one exists |
| POST | `/v1/sync/push` | `{days, entries, rate_cards}` → `{accepted, rejected, cursor}` (5 MB max) |
| GET | `/v1/sync/pull?since=N` | rows with `server_seq > N`; ≤1000 per type, `more` when capped |
| GET | `/v1/billing` | days, trial, grace, pay-in account, bundles |
| POST | `/v1/webhooks/payments` | `X-Signature: hex(HMAC-SHA256(secret, body))`; idempotent on `provider_ref` |

Push rejection codes: `invalid_day`, `invalid_entry`, `invalid_rate_card`,
`unknown_day`, `day_closed`, `day_conflict`, `id_conflict`, `limited_mode`.
