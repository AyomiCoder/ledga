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
pnpm dev:web                 # web app on http://localhost:5173
cd apps/api && make run      # Postgres in Docker + API on :8080 (dev SMS codes print in the log)
```

## Test it

```sh
pnpm test                          # ledger rules + web storage layer
pnpm typecheck
cd apps/api && make test-integration   # Go unit + integration tests against Postgres
```
