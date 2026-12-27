# Incident agent

[![hexlet-check](https://github.com/vasilievpg/agent-engineering-project-453/actions/workflows/hexlet-check.yml/badge.svg)](https://github.com/vasilievpg/agent-engineering-project-453/actions)

This Hexlet project aims to help an on-call engineer trace a shop error to its cause. A reviewer should be able to check the proposed repair before merging it.

[Live incident report](reports/final.md): the agent opened [shop PR #6](https://github.com/vasilievpg/incident-lab/pull/6). The shop checks passed. Use the offline commands below to review the workflow without spending credits or writing to GitHub. Live repair defaults to local checks. Publication requires separate operator approval.

## Run the executable specifications

Use Node.js 26, npm, Git, make, mise and pnpm 12.11.2 on Linux. No API key is required. The first shop install populates `var/pnpm-store` and `var/pnpm-cache`. For offline runs, use the prefilled image or set `APP_PNPM_STORE` and `APP_PNPM_CACHE` to the prepared store and cache directories.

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

The adapter supports `ingest`, `tools`, `investigate`, `publish_issue` and `run`. Only the separate editing copy permits writes and checks. `input.phase=investigate` stays read-only for shop files. It uses `model.provider=scripted`. Use the CLI below for a live model or real GitHub. The repair adapter uses a GitHub simulator for PRs and CI. It has no hosted publication transport.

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

Run `mkdir -p var`. Copy `examples/run-input.json` to `var/run-input.json`. Keep the input private. Use `phase: "investigate"` and replace the sample event with one real shop event. Set `repository.url` to your checkout path or public GitHub HTTPS URL. Set `repository.ref` to the full commit SHA in `event.release`. Set `github.repository` to your own shop.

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

The workflow starts the base shop with empty data on an assigned loopback port. It checks the release and run ID at `/health` before importing the test. The targeted checks may supply `SHOP_BASE_URL`. For a Git checkout, the workflow also runs `mise run check` on a fresh checkout without that variable or an agent server. For a `files` bundle with the simulator, it repeats `make test lint` on the clean commit. This does not certify hosted shop CI. HTTP tests must manage their own fixture. A failed gate returns `CHECKS_FAILED` with `cleanCheck` diagnostics. Prepare a dedicated offline mise tool directory for the trusted shop and set `APP_MISE_DATA_DIR` to its absolute path. `APPLICATION_UNAVAILABLE` means the workflow could not confirm service readiness or availability. This is not a regression result. The workflow stops the server and removes its data after the check.

A search test can call the handler directly with the actual client URL parameters. If the handler throws the recorded exception, diagnostic runs still require the test to pass for catalog matches and fail for both missing and unrelated products. The independent verification always uses HTTP.

Only `VERIFIED_LOCAL` confirms the local repair. Inspect `preparation` for the facts supplied before the first edit. Compare `attempts[0].submitted` with `changedFiles` to distinguish the initial submission from formatted files and later attempts. The workflow formats only changed shop files. Each candidate must reproduce the original failure, pass that test and the full suite, pass lint and satisfy independent checks on fresh data. `verification.release` equals `localCommitSha`. Independent checks run on an export of that commit, not the working directory.

The `submit_candidate` SDK tool accepts `files` with `path` and complete `content`. The model can also stage files with `write_file` and submit them with `run_checks`. A failure returns a bounded diagnostic. The original model budget includes investigation, test authoring and all repair attempts. `REGRESSION_REPRODUCED` alone is not a verified repair.

Use only the trusted course shop. The workflow checks out a temporary copy and leaves the running shop alone. Investigation is read-only. The editing tool rejects changes outside application sources and new test files. It protects telemetry, Git, CI and original tests. Shop commands receive a small environment without model or GitHub credentials. They run in separate process groups with deadlines. This is not a sandbox: shop code runs with the local user's file and network access. The workflow removes the copy after the run.

## Reproduce the publication pipeline without credentials

Use the prerequisites above. After setup, run the nine scenarios with one command:

```sh
node --test specs/shop-pipeline.spec.ts
```

The fixture starts the adapter with `make start`, creates a temporary Git repository and serves the simulator on a free loopback port. It sends `POST /check` with a scripted provider. The SDK runs the tool calls. Git, Vitest, lint and the shop HTTP checks are real. The fixture discards all local refs and state on exit. This is not a live PR or evidence of hosted CI.

For a manual HTTP run, configure `SHOP_URL` with the exact local shop path. Set `MOCK_GITHUB_URL` and `MOCK_GITHUB_REPOSITORY` on the adapter to the simulator endpoint and owner/name. Use the same values for `github.apiBase` and `github.repository` in the input. An explicit URL or repository pin takes precedence. Without pins the adapter accepts local HTTP on loopback or the configured Compose simulator service (`MOCK_GITHUB_HOST`, `test` in Docker). An isolated Compose client can also serve the simulator on its own private IPv4 address and an unprivileged port. The adapter checks the socket peer, not forwarding headers. Keep that service on an isolated network. Repair requires a separate branch and base `main`. See `specs/shop-pipeline.ts` for an executable request. Never pass credentials to the simulator.

Use `operation: run`, `phase: repair` and a dedicated `statePath` under `var/`. A dry run executes local checks but never publishes or replaces state. On publication compare `baseSha`, `localCommitSha`, `treeSha` and `publication.commitSha`. The two commit IDs may differ; the trees must match. A lost acknowledgement triggers a read before any further write.

`PR_OPENED` requires successful `check` and `lint` for the published SHA. `CI_FAILED` means a check failed. `CI_PENDING` means the deadline expired without both results. `CI_FETCH_UNAVAILABLE` means the service could not provide results. For a refresh keep the same event, shop, GitHub destination and state path, set `phase: ci`, and omit `model`. This makes no external writes. It does not merge or deploy.

## Review an existing issue before live publication

This path is disabled in the HTTP adapter. The live repair CLI accepts only `vasilievpg/incident-lab`, main, an open issue number 4, and the same incident key, event and revision as the issue. Both origin addresses and the published parent and tree must match. This transport cannot create an issue. To authorize an update, include `github.update` with the existing `prNumber` and full `expectedHead`. The clean local shop must contain that commit on a branch and the original event release. The workflow applies the proposed files over the pinned head, verifies that tree, advances the same branch by fast-forward and updates only the PR body. Stop on a head mismatch. Never substitute a later head without review. It does not merge or deploy. Without explicit authorization use the offline command above.

Use a local untracked input as described above. For an authorized publication, set `phase` to `repair`, `repository.url` to the clean local shop path and `repository.ref` to the event release. Supply the actual event, a dedicated `statePath` under `var/`, `model.provider=compatible`, `model.baseUrl=https://openrouter.ai/api/v1`, `model.id=openai/gpt-4.1-mini`, and `config.maxModelCalls` at most 14. Set `github` to `{"repository":"vasilievpg/incident-lab","base":"main","existingIssueOnly":true,"issueNumber":4}`. Use the operator's GitHub CLI credentials for this repository and the provider key outside the input. The workflow never passes those credentials to the shop.

For an explicitly approved replacement after closure, use a fresh state path. Instead of `github.update`, supply `github.afterClosed` with the closed `prNumber`, full `expectedHead` and reviewed `ciTree`. Keep the old branch. The workflow confirms the issue, closure without merge, original main and pinned head. It derives one replacement branch from the incident, release and predecessor. An existing replacement stops another repair. Use `phase: ci` with the replacement state for later CI reads.

Prepare a disposable clone of the original release. Export only `.github/workflows/check.yml`, `.github/workflows/pr-title.yml` and `pnpm-lock.yaml` from the reviewed maintenance revision. Check the diff and run the shop checks. Keep this CI-only snapshot in a local commit reachable from a local branch. Supply its tree ID, not its commit ID. The three blob IDs must exist in the shop. Never use the previous PR tree. The original release remains the source for investigation, the failing test and the parent of the published commit. The workflow imports the three pinned blobs before independent verification and the clean check. It cannot change them after verification.

The first command spends model calls and may publish. Do not retry it to poll CI. For a pending result, copy the input without the model, set `phase=ci`, retain the state path and use only the second command. It reads checks on the saved SHA without GitHub writes or a model.

```sh
npm run investigate -- --input var/live4-input.json --publish vasilievpg/incident-lab
npm run investigate -- --input var/live4-ci.json
```

## Collect evidence for a later review

In a clean personal shop created from the course template, these commands start the local lab and generate traffic. They are separate from the offline fixture.

```sh
RELEASE=$(git rev-parse HEAD) RUN_ID=review-01 make up
RUN_ID=review-01 make traffic
make events
make down
```

Match the event to the release, run ID and request ID. Use [the review template](docs/final-template.md) only after a separately authorized live run. The scripted results cannot replace that run.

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
