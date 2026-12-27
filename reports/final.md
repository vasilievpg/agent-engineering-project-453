# Live search incident, 27 December 2026

The agent opened [PR #6](https://github.com/vasilievpg/incident-lab/pull/6) into the personal shop's `main` with `Closes #4`. It reused [issue #4](https://github.com/vasilievpg/incident-lab/issues/4). This run did not merge or deploy anything. Shop CI is not a grade for the agent.

## Reproduction

The live agent ran from local snapshot `21af42da25175d10b18f5993ca4dda5c9968e8a0`, not a GitHub revision of this submission. The submission also includes adapter and Docker changes. The run used Linux, Node 26.13.0, npm 11.20.0, pnpm 12.11.2, OpenAI Agents SDK 0.24.0 and `openai/gpt-4.1-mini` via OpenRouter.

1. In the solution, run `make setup` and `make lint`. Run `make test` for the separate scripted checks. All 75 passed on the snapshot. To exercise the publication path alone, run `node --test specs/shop-pipeline.spec.ts`. The simulator is not GitHub.
2. In your own shop at the [base revision](https://github.com/vasilievpg/incident-lab/commit/ce68ae599749cb98e35a3b5744245d793aae25a2), run `RELEASE=$(git rev-parse HEAD) RUN_ID=review-01 make up`, `RUN_ID=review-01 make traffic`, `make events`, then `make down`. Match the event and request by release, run and request ID. A new run has new IDs.
3. For an authorized live run only, follow the README instructions for a private input, offline tool directory and publication credentials. The historical command was `npm run investigate -- --input var/fresh.json --publish vasilievpg/incident-lab`. It used `phase=repair`, `existingIssueOnly`, issue 4, a dedicated state path and `github.afterClosed` for closed PR #5 at `ec40b3ac512e75f7aa52d7b0ae9c486287a6b25c`. The reviewed infrastructure tree `c1530b880541ce8adb0e7ea1cd34d85fc7946ba5` supplied only two workflows and the lockfile. No prior fix or test was imported. Do not replay a publication to poll CI.
4. With the original state, set `phase=ci`, omit the model and run `npm run investigate -- --input var/fresh-ci.json`. The private inputs and state are not part of this checkout. Without them, inspect the linked commit and check results below.

## Action log, 15:29:44 to 15:32:21 UTC

- Input: `first-run`, `/api/search`, event `a26c9ccf08d442ffaa057dc317ae998f`, request `a35da031-1448-4a07-9820-1cba03f1f248`. The base produced three HTTP 500 responses. Control requests passed.
- Investigation: 3 model calls and 8 tool calls. The workflow read the event, listed files and read `src/search.ts`, `src/server.ts`, `public/api.js` and `public/app.js`. After `INVALID_REPORT` the agent corrected its findings. The client sent `query`. The handler read `q`.
- Repair: 4 model calls and 7 tool calls. The agent inspected the shop and wrote `tests/search.test.ts`. On the base, the new assertion at line 86 compared an empty list with `[1]`. One test failed, with no runtime errors. The agent changed `src/search.ts` to support the client and retain `q`. It submitted one candidate. Total: 7 of 14 model calls, 15 tool calls with a limit of 32 per stage. The configured timeout was 180 seconds.
- Local verification: the same test, the full shop suite, lint and a clean `mise run check` passed. Three target and three control requests passed on fresh data at `e326710d50827efd9d151cdd07fb787187b6bc75`, the verified local commit.
- Publication: the workflow created `repair/82dc3941b36199114e9ff18a` at [bd2815f2b853584026e795705df1f8f459bdb135](https://github.com/vasilievpg/incident-lab/commit/bd2815f2b853584026e795705df1f8f459bdb135). Both commits have tree `fa85b1286d88787c74179c87bde8cb6dfcb58874`.
- GitHub: [check](https://github.com/vasilievpg/incident-lab/actions/runs/52130602365/job/161196310112) and [lint](https://github.com/vasilievpg/incident-lab/actions/runs/52130602333/job/161196309746) passed on that published commit. The CI refresh returned `PR_OPENED` with zero model calls. The PR head did not change. The scripted suite separately exercised retries and lost responses.

## Why a previous attempt failed

An earlier test used the real client after a correction but still checked HTTP status first. On HTTP 500 it never compared the products. The validator stopped it with `PRODUCT_ASSERTION_REQUIRED`. We gave the author both requirements together: use the client and compare product IDs even when the response has no products. The live test reached that comparison on the original release and passed on the repair.

One run does not establish model reliability or compatibility with every caller. Review how other clients use these parameters before merging. Revert the change if it breaks them. A revert does not restore data.
