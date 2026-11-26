# Ledjah

Your POS book, always balanced. An offline-first web app for Nigerian POS agents: log each
transaction in seconds, close the day, and see your profit and where any shortage came from.

## Layout

| Path | What it is |
| --- | --- |
| `apps/web` | React + Vite + TypeScript PWA. The phone is the source of truth: everything is stored in IndexedDB and works offline. |
| `apps/api` | Go API (standard library + pgx, Postgres): SMS-code login, sync, buying days, payment webhooks. See [apps/api/README.md](apps/api/README.md). |
| `packages/ledger` | The bookkeeping rules in pure TypeScript: balance rules, charge tables, closing hints. Fully unit-tested. |

Money is always stored as integer kobo. Entries are append-only: undo, corrections and settling
pending items are new entries that point at older ones.

## Run it

Needs Node 22+, pnpm 10, Go 1.26 and Docker.

```sh
pnpm install
pnpm dev                     # API :8080 + web app :5180 + landing page :5181, all at once
pnpm dev:web                 # web app on http://localhost:5180
cd apps/api && make run      # Postgres in Docker + API on :8080 (dev SMS codes print in the log)
```

Signing up needs the API: the app asks for a phone number and an SMS code. In dev the code is printed
in the API log (`dev otp code`). The Vite dev and preview servers proxy `/v1` to `localhost:8080`;
in production set `VITE_API_URL` to the API's address.

To add days in dev without a payment provider, post a signed webhook (secret `dev-webhook-secret`):

```sh
BODY='{"provider_ref":"dev-1","business_id":"<id from /v1/me>","amount_kobo":150000,"paid_at":"2026-11-26T12:00:00Z"}'
curl -X POST localhost:8080/v1/webhooks/payments -H "X-Signature: $(printf %s "$BODY" | openssl dgst -sha256 -hmac dev-webhook-secret | cut -d' ' -f2)" -d "$BODY"
```

## Test it

```sh
pnpm test                          # ledger rules + web storage layer
pnpm typecheck
cd apps/api && make test-integration   # Go unit + integration tests against Postgres
```
