# Review evidence template

Not a run report. Complete `reports/final.md` only from a real, authorized incident run. Remove placeholders and redact credentials, raw event data and personal details.

## Reproduction

- Agent revision, shop repository, base SHA, platform, Node, package manager, SDK, model and provider:
- Setup, lab, traffic, workflow and independent repeat commands:
- Event ID, release, run ID and matching request ID:
- Model and tool limits, actual usage and elapsed time:

## Investigation and repair

- Issue link, verified cause and source references:
- First proposal, later corrections and action log with timestamps:
- New test, base assertion, runtime errors and candidate result:
- Full suite, lint, three affected requests and three controls on fresh data:
- Local commit, verification release, published commit and matching tree IDs:

## Publication and review

- Branch, PR into main, closing reference and CI link for the published SHA:
- Separate local and CI results; state recovery and repeat outcome:
- One actual failure: observation, cause, correction and recheck:
- Risks, limits and rollback, including any data recovery needed:
- Scripted checks run separately and remaining unknowns:

A PR is not a deployment. Do not claim a merge or production validation.
