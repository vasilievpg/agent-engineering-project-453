.PHONY: setup test typecheck

setup:
	npm ci

test:
	npm test

typecheck:
	npm run typecheck
