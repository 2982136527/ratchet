SHELL := /bin/bash

.PHONY: help install build test lint ledger-lint check clean release-dry-run

help: ## Show available targets
	@grep -E '^[a-zA-Z_-]+:.*?## ' $(MAKEFILE_LIST) | awk 'BEGIN {FS = ":.*?## "}; {printf "  %-18s %s\n", $$1, $$2}'

install: ## Install dependencies from the lockfile
	bun install --frozen-lockfile

build: ## Compile the standalone binary to dist/ratchet
	bun run build

test: ## Run the test suite
	bun test

lint: ## Typecheck plus repository invariants
	bun run lint

ledger-lint: ## Validate the ledger schema and budgets; exit 4 on overrun
	bun run ledger:lint

check: lint ledger-lint build test ## What CI runs

clean: ## Remove build output
	rm -rf dist

release-dry-run: ## Verify a release without tagging: make release-dry-run SHA=<40-hex> TAG=vX.Y.Z
	@test -n "$(SHA)" || (echo "SHA is required" && exit 2)
	@test -n "$(TAG)" || (echo "TAG is required" && exit 2)
	gh workflow run release-gate.yml -f sha=$(SHA) -f tag=$(TAG) -f dry_run=true
