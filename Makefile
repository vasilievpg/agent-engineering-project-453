.PHONY: setup test typecheck

setup:
	npm ci

test:
	npm test

typecheck:
	npm run typecheck

.PHONY: specs spec_report

specs: test

spec_report:
	node spec/report.ts
