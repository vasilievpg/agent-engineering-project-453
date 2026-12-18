.PHONY: setup start lint typecheck test specs spec_report

setup:
	npm ci --no-audit --no-fund

start:
	node src/server.ts

lint:
	npm run lint

typecheck:
	npm run typecheck

test:
	npm test

specs: test

spec_report:
	node spec/report.ts
