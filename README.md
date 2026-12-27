# Incident agent

[![hexlet-check](https://github.com/vasilievpg/agent-engineering-project-453/actions/workflows/hexlet-check.yml/badge.svg)](https://github.com/vasilievpg/agent-engineering-project-453/actions)

This Hexlet project aims to help an on-call engineer trace a shop error to its cause. A reviewer should be able to check the proposed repair before merging it.

**Status:** Investigate one shop event with OpenRouter and publish a GitHub issue. You can also run the scripted scenarios offline. Local repair verifies a model-written change without publishing it.

## Run the executable specifications

Use Node.js 26, npm, Git, make and pnpm 12.11.2 on Linux. No API key is required. The first shop install populates `var/pnpm-store` and `var/pnpm-cache`. For offline runs, use the prefilled image or set `APP_PNPM_STORE` and `APP_PNPM_CACHE` to the prepared store and cache directories.

```sh
make setup
make lint
make test
```

Run `make spec_report` instead of `make test` to generate `build/requirements.html`. Open the file offline to compare each rule with the observed result. See `specifications.md` for the limits of these checks.

`make lint` checks TypeScript types and runs Oxlint. The `agent.yml` workflow builds the image and runs lint and tests without network access. The separate Hexlet workflow runs the course checks.

## Run the HTTP adapter

Use Node.js 26, Git and GNU Make. Run `make setup` first. The server has no authentication. Bind it to localhost for manual checks.

```sh
HOST=127.0.0.1 PORT=8080 make start
```

In another terminal, check readiness and send a JSON request:

```sh
node -e "fetch('http://127.0.0.1:8080/health').then(r => r.json()).then(console.log)"
node --input-type=module <<'JS'
import { readFileSync } from 'node:fs';
const events = readFileSync('examples/events.jsonl', 'utf8');
const response = await fetch('http://127.0.0.1:8080/check', {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ operation: 'ingest', events }),
});
const { incidents, rejected } = await response.json();
console.log(incidents.length, 'incidents,', rejected.length, 'rejected lines');
JS
```

Expect three incidents and no rejected lines. The default address is `0.0.0.0:8080`. `POST /check` accepts up to 4 MiB. See `contracts.md` for the request formats.

The adapter supports `ingest`, `tools`, `investigate`, `publish_issue` and `run`. Only the separate editing copy permits writes and checks. `input.phase=investigate` stays read-only for shop files. It uses `model.provider=scripted`. Use the CLI below for a live model or real GitHub. The repair workflow does not open a PR or check hosted CI.

- Send `repository.files` for an isolated Git snapshot. For a clone, set `SHOP_URL` before you start the server. Use the same absolute path or URL in `repository.url` and the event release in `repository.ref`.
- To simulate publication, set `github.apiBase` to the local Hexlet simulator, for example `http://127.0.0.1:8090`. For another simulator address, set `MOCK_GITHUB_URL` on the server to that exact base URL. Never supply a token to the simulator.
- To resume an investigation, set `input.statePath` to `var/incident-state.json`. The adapter accepts JSON files under `var/` or the system temporary directory. The path belongs to the server, not the HTTP client. Keep the directory across restarts. Use a separate file for each repository, incident and shop revision.
- To check the report without publishing, set `input.dryRun` to `true`. A successful run returns `DRY_RUN` and `reportPath` under `reports/`. It leaves publication state untouched.

## Run in Docker

The build needs network access. The image includes Git, Make, Node.js 26, pnpm and the shop dependency store. When the shop dependencies change, refresh `shop-deps/package.json` and `shop-deps/pnpm-lock.yaml` from the same shop revision. Rebuild the image.

```sh
docker build -t incident-agent .
docker run --rm --network none incident-agent make lint test
docker run --rm -p 127.0.0.1:8080:8080 incident-agent
```

## Investigate a local shop event

Run `make setup`. Set `OPENROUTER_API_KEY` in the local `.env` file. Set `MODEL_ID` to change the default `openai/gpt-4.1-mini`. The model must support tool calls and structured output. Node uses the environment proxy settings if present. Shell variables take precedence over `.env`.

Use a trusted local shop checkout. Select an event ID from its `var/events.jsonl`. The event release must identify a commit in that checkout.

```sh
npm run investigate -- ../incident-lab EVENT_ID
```

This command spends API credits. It sends a filtered event, readable paths and selected shop source lines to the model provider. Use only data approved for external processing. The workflow can make up to nine model calls and twelve tool calls in 90 seconds.

Inspect the JSON file in `reports/`. In the trace, `discovery` marks reads the workflow selected before the first model call. It reads the application frames and looks for client scripts when a query guard fails. This initial pass uses at most eight calls from the same tool budget. The model can ask for more evidence. Those reads have `origin=model`. The report uses full evidence IDs, not the short references shown to the model.

The source check recognizes common JavaScript and TypeScript patterns such as named imports, a wrapper forwarding an argument to `fetch`, and route branches that pass search parameters to a handler. It does not execute shop code or prove which client sent a request. Check the claims against the recorded revision. `INVESTIGATED` means the report passed validation, not that every conclusion is correct. Without `--publish`, the command does not contact GitHub.

## Publish an investigation

Use your own shop on GitHub.com. The destination must match the checkout's `origin` and belong to the signed-in GitHub CLI user. Use `gh auth login` or supply `GH_TOKEN` to the publisher. Prefer a token limited to this shop with read access to Contents and write access to Issues.

Replace `OWNER/NAME` with your shop and `REPORT.json` with the saved filename. Preview the issue first. Check the destination and remove sensitive data at the source before you publish.

```sh
npm run issue -- ../incident-lab OWNER/NAME reports/REPORT.json
npm run issue -- ../incident-lab OWNER/NAME reports/REPORT.json --publish
```

Both commands check the saved references against the local event and the recorded shop commit. Neither calls the model. Use only trusted local reports. The publisher checks open and closed issues for the incident key. `ISSUE_OPENED` includes the new or existing issue URL. If the result is uncertain, check GitHub before you retry.

For approved public data, you can investigate and publish in one command. This spends API credits and publishes the validated report **without a preview**.

```sh
npm run investigate -- ../incident-lab EVENT_ID --publish OWNER/NAME
```

## Investigate from a JSON file

Copy `examples/run-input.json` to `var/run-input.json`. Keep the input private. Use `phase: "investigate"` and replace the sample event with one real shop event. Set `repository.url` to your checkout path or public GitHub HTTPS URL. Set `repository.ref` to the full commit SHA in `event.release`. Set `github.repository` to your own shop.

For OpenAI, set `model.provider` to `openai`, set `model.id` and supply `OPENAI_API_KEY`. For OpenRouter, supply `OPENROUTER_API_KEY` and use this `model` object:

```json
{ "provider": "compatible", "baseUrl": "https://openrouter.ai/api/v1", "id": "openai/gpt-4.1-mini" }
```

Run **one** of these commands. Both call the live model. The first saves a report only. The second also finds or creates an issue. Replace `OWNER/NAME` with the exact repository name in the file. The file alone cannot authorize publication.

```sh
npm run investigate -- --input var/run-input.json
npm run investigate -- --input var/run-input.json --publish OWNER/NAME
```

For a dry run, set `dryRun` to `true` and omit `--publish`. The CLI still calls the configured model and saves a local report.

After GitHub confirms the issue, the CLI saves its number and URL in `statePath` if set. Use a separate file such as `var/incident-state.json` for each incident and release. A different repository, incident key or release returns `STATE_INPUT_MISMATCH` before the model runs.

## Check a repair locally

Use the JSON input above with `phase: "repair"`, a local Git path and the exact event SHA. Omit `github`, `statePath` and `--publish`. Run `npm run investigate -- --input var/run-input.json`. This calls the live model. The adapter uses the same workflow with scripted replies for `run` with `phase: "repair"` or no phase.

Before test authoring, the workflow checks which declared packages resolve, verifies HTTP access to the catalog and probes exported client builders in an isolated shop process. `capabilities` records the base SHA, available tools and catalog data. It names the origin variable rather than a temporary port. The model chooses the input, expectation and test code.

The workflow starts the base shop with empty data on an assigned loopback port. It checks the release and run ID at `/health` before importing the test. The test receives the origin through `process.env.SHOP_BASE_URL` and does not own the server. `APPLICATION_UNAVAILABLE` means the workflow could not confirm service readiness or availability. This is not a regression result. The workflow stops the server and removes its data after the check.

Only `VERIFIED_LOCAL` confirms the local repair. Inspect `preparation` for the facts supplied before the first edit. Compare `attempts[0].submitted` with `changedFiles` to distinguish the initial submission from formatted files and later attempts. The workflow formats only changed shop files. Each candidate must reproduce the original failure, pass that test and the full suite, pass lint and satisfy independent checks on fresh data. `verification.release` identifies the checked content locally, not a published Git commit.

The `submit_candidate` SDK tool accepts `files` with `path` and complete `content`. The model can also stage files with `write_file` and submit them with `run_checks`. A failure returns a bounded diagnostic. The original model budget includes investigation, test authoring and all repair attempts. `REGRESSION_REPRODUCED` alone is not a verified repair.

Use only the trusted course shop. The workflow checks out a temporary copy and leaves the running shop alone. Investigation is read-only. The editing tool rejects changes outside application sources and new test files. It protects telemetry, Git, CI and original tests. Shop commands receive a small environment without model or GitHub credentials. They run in separate process groups with deadlines. This is not a sandbox: shop code runs with the local user's file and network access. The workflow removes the copy after the run.

## Explore the project

Use Node.js 26. Run these commands from the repository root. You do not need an API key or a package install.

```sh
node docs/tools/tree.ts
node docs/tools/outline.ts docs/contracts.md
node docs/tools/section.ts docs/contracts.md ingest
```

The last command shows how Hexlet expects the workflow to group error events. Hexlet supplied the contract, SDK guide, and examples. The original documents are in Russian.

---

<details>
<summary>Автоматические тесты Хекслета</summary>

Тесты запускаются на каждый коммит. За запуск отвечает файл `.github/workflows/hexlet-check.yml` — не удаляйте и не переименовывайте ни его, ни репозиторий.

</details>

## О Хекслете

[Хекслет](https://ru.hexlet.io/) — школа программирования: авторские программы обучения с практикой, поддержкой наставников и реальными проектами, которые остаются в резюме. Этот репозиторий — один из таких проектов.
