# Settings come from .env (copy .env.example). The API also reads .env itself on startup.
ifneq (,$(wildcard .env))
include .env
export $(shell sed -n 's/^\([A-Za-z_][A-Za-z0-9_]*\)=.*/\1/p' .env)
endif

DATABASE_URL ?= postgres://ledjah:ledjah@localhost:5433/ledjah?sslmode=disable
TEST_DATABASE_URL ?= $(DATABASE_URL)
COMPOSE := docker compose -f ../../docker-compose.yml

.PHONY: run test test-integration build db vet fmt

db:
	$(COMPOSE) up -d --wait db

run: db
	go run ./cmd/api

test:
	go test ./...

# Creates (and drops) a throwaway database per run on the dev Postgres.
test-integration: db
	TEST_DATABASE_URL='$(TEST_DATABASE_URL)' go test -count=1 ./...

build:
	go build -o bin/api ./cmd/api

vet:
	go vet ./...
	@test -z "$$(gofmt -l .)" || (gofmt -l . && exit 1)

fmt:
	gofmt -w .
