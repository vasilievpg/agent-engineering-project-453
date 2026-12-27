# Incident agent requirements

INV and PUB rules apply to `phase=investigate`. See `contracts.md`, sections `Общие форматы`, `Коды` and `tools и investigate`. The diagnosis rules below describe the quality of the investigation. They do not change the wire format or the order of report validation errors.

## INV-01

Given a failed request and a GitHub repository without a matching issue, a successful investigation opens one issue with the incident key and evidence from the event and source. It returns `ISSUE_OPENED`. It does not repair the shop or open a pull request.

## INV-02

Without a GitHub destination, a successful investigation returns the validated report and `INVESTIGATED`. It makes no publication request.

## INV-03

If a report cites evidence the investigation did not obtain, the workflow rejects it with `UNKNOWN_EVIDENCE`. It must not publish that report. The model may correct it within the remaining budget.

## INV-04

If a model keeps requesting tools, the workflow stops at the configured limit. It records the reason and the calls it made. It must not publish an incomplete investigation.

## INV-05

Given a failed request and the corresponding shop revision, the agent selects the evidence without a supplied diagnosis. Within the configured read and time limits, it explains how the code produces the reported failure. If the cause depends on a caller, the agent traces the input from the caller to the failing operation. If the server alone explains the failure, the agent does not read client code to complete the diagnosis.

The report cites the event and the source ranges that support each step as facts. It distinguishes what the event recorded from what the code would do. Only successful reads from this investigation count. A file name, an unrelated range or a matching error message alone cannot establish the cause. A request to the same route from an unrelated function cannot replace a missing link.

## INV-06

If a proposed diagnosis lacks a necessary link, the investigation must not accept it as grounds for repair or publication. The agent can obtain the missing evidence within the remaining budget. If the gap remains and the agent can still report, it returns `decision=needs_context` and the workflow stops with `NEEDS_CONTEXT` without publishing. The report names the gap and the next action. Each unconfirmed explanation stays a hypothesis with a way to check it. Budget stops still apply.

## PUB-01

For INV-01 with `input.statePath`, the workflow saves the confirmed issue number and URL with the incident identity and investigation stage. It replaces the JSON file atomically. It saves neither credentials nor raw service responses. See `contracts.md`, section `Этапы workflow и состояние`.

## PUB-02

When the engineer repeats the same investigation, the workflow checks GitHub by incident key. It returns the same issue number and URL without another write, even after a process restart. See `contracts.md`, section `publish_issue`.

## PUB-03

If GitHub creates the issue but the response is lost, the workflow checks GitHub again. It returns and saves the confirmed link without a second creation request. See `contracts.md`, sections `Подставной GitHub` and `publish_issue`.

## PUB-04

If the saved repository, incident key or shop revision differs, the workflow stops with `STATE_INPUT_MISMATCH` before investigation. It leaves the file and GitHub unchanged. See `contracts.md`, section `Этапы workflow и состояние`.

## PUB-05

With `dryRun: true`, a successful investigation saves the validated report locally and returns `DRY_RUN`. It makes no GitHub writes and neither creates nor replaces publication state. See `contracts.md`, sections `Результат запуска` and `Этапы workflow и состояние`.

## PUB-06

If the local state file is missing but GitHub still has the issue, the workflow restores the number and URL from GitHub without creating another issue. See `contracts.md`, sections `publish_issue` and `Этапы workflow и состояние`.

## REG-01

For local reproduction, the workflow uses a separate Git copy at the event revision. For a file bundle it records the new base commit separately. It stops before model changes if the original tests fail. See `contracts.md`, sections `Общие форматы` and `run`.

## REG-02

Only the editing stage can write application files. Accept complete files up to 128000 UTF-8 bytes under `src`, `public` and new tests under `tests`. Reject protected paths, invalid links and arbitrary commands. The check tool runs tests before lint and stops at the first failure. See `contracts.md`, section `tools и investigate`.

## REG-03

The agent chooses a new regression test from the incident and source evidence. For search, the workflow confirms that the request uses the actual client URL builder. Importing it or sending a hand-built URL does not count. The search must match at least one catalog item. The test must distinguish the expected products from missing or incorrect results, not just check the status or iterate over an empty list. The same test must pass on a corrected control fixture. See `contracts.md`, section `Проверка поведения`.

## REG-04

The workflow runs only the new tests on the base. It records a completed failed assertion, exit failure, counts and output from the Vitest JSON file. For search, only an assertion about the returned products can confirm the defect. See `contracts.md`, section `Регрессионный тест на исходной версии`.

## REG-05

A passing test, failed import, runtime suite error, missing report or interrupted process cannot confirm reproduction. Without a new test the workflow stops before running the regression check. If the test is missing or fails the search evidence checks, the author receives the reason and one opportunity to correct it within the original limits. A second failure stops the workflow without confirming reproduction. See `contracts.md`, section `Коды`.

## REG-06

Even if the agent proposed code first, the workflow checks the new test against the original `src` and `public`. It restores the candidate after success or failure. See `contracts.md`, section `Регрессионный тест на исходной версии`.

## REG-07

The workflow runs shop commands without provider or GitHub credentials. It stops the process group on cancellation or timeout within the stage budget. See `contracts.md`, sections `Общие форматы` and `Зависимости приложения`.

## REG-08

The workflow leaves the original checkout and running shop alone. It preserves existing tests, Git service files, CI and `src/telemetry.ts`. Local reproduction neither publishes nor claims a verified repair. See `contracts.md`, sections `tools и investigate` and `run`.

## REG-09

Before Vitest imports a new test, the workflow starts the original shop in the isolated copy with empty data and waits for readiness. The test receives the actual loopback origin. The same test must work on different ports without starting a server itself. See `contracts.md`, sections `Проверка поведения` and `Регрессионный тест на исходной версии`.

## REG-10

If the shop cannot start, misses the readiness deadline or stops responding, the workflow reports infrastructure failure instead of confirming the incident or blaming the client. Only the original behavior assertion counts under REG-04. See `contracts.md`, section `Коды`.

## REG-11

On success, rejection, timeout or interruption the workflow stops the temporary server and its children, removes its data and restores the candidate. The server inherits the limits and isolation of REG-07 and REG-08. See `contracts.md`, sections `Общие форматы` and `Зависимости приложения`.

## REG-12

Before the author writes a search test, the workflow confirms the available HTTP transport, installed dependencies, client exports and catalog against the isolated base revision. It identifies how to reach the temporary server during the test. Renaming a builder or changing the catalog changes the observed facts, not the instructions. See `contracts.md`, sections `Проверка поведения` and `Зависимости приложения`.

## REG-13

The author receives capabilities, not a chosen product, query, expected result or test. The model selects the input and expectation and writes the new test. The workflow checks the actual request and assertion under REG-03 and REG-04. See `contracts.md`, section `Регрессионный тест на исходной версии`.

## REG-14

After a validated investigation, the author can submit a new test without restating the diagnosis. The workflow retains only facts verified for this event, incident and exact base revision. It never accepts a conflicting report or treats a successful write as proof. It runs the submitted test against the original shop and requires the product assertion in REG-04. See `contracts.md`, sections `tools и investigate` and `Регрессионный тест на исходной версии`.

## FIX-01

Before the first repair proposal the workflow supplies the validated facts and relevant reads for the same event, release and base commit. It shows the executed test, expected and observed behavior, base failure and working control behavior. Renaming a caller or moving a handler must not require a new instruction. The model chooses where to intervene and writes the complete changed files. No incident-specific patch is supplied. See `contracts.md`, sections `Общие форматы` and `run`.

## FIX-02

Record each submitted change before feedback. For every candidate run the current regression test against the original application again. Require the original assertion failure and then a pass with the same test bytes on the candidate. A weakened test, missing test, import failure or unavailable service cannot prove a repair. Run all shop tests and lint in order. See `contracts.md`, sections `Регрессионный тест на исходной версии` and `Проверки кандидата`.

## FIX-03

On clean data independently check all three cases for the affected route and the catalog, cart and coupon controls. Check the actual client request and product identities for search, saved cart contents for cart and totals and order IDs without a coupon for orders. Even a green suite cannot substitute for these checks. Only the exact checked candidate can be accepted locally. See `contracts.md`, section `Проверка поведения`.

## FIX-04

Return the failed stage and bounded observations to the author via SDK tools. A revision uses only the remaining budget. Distinguish the first proposal from subsequent attempts and preserve the reason and log on failure. Only approved application writes and the new test are editable. Original tests, telemetry, Git, CI and independent checks stay protected. Commands belong to the workflow. No publication is permitted. See `contracts.md`, sections `tools и investigate`, `Коды` and `Результат запуска`.

## PR-01

After the regression, suite and lint checks, the workflow commits only the proposed changes and new tests on the event base in its disposable shop. Independent checks run on a clean export of that commit. `verification.release` identifies `localCommitSha`. Before publication, run `mise run check` on a fresh checkout of the exact candidate without an agent server or `SHOP_BASE_URL`. On failure, record the command and cause. Do not write to GitHub. The local and published trees must match. The first publication starts at the event revision. See `contracts.md`, `Опубликованный коммит`.

## PR-02

An explicitly configured simulator stands in for the owner's shop. After investigation the workflow confirms the issue. If verification fails it keeps the issue but creates no branch or PR. Reject a different source, tree, repository or base branch. Only workflow code can publish. FIX-04 still forbids publication by the repair stage. See `run` and `Подставной GitHub`.

## PR-03

The reviewer gets one PR from a separate branch into main. It links the issue with `Closes #N` and describes the cause, behavior change, base failure, checks, risks, limits and rollback. Reverting code does not restore data. No merge or deployment. See `Результат запуска`.

## PR-04

Before creating an issue, branch or PR, check for the same incident and revision. After a lost response, confirm the remote result before any further write. Repeating the request after a restart or loss of local state must not duplicate these objects. For a different verified candidate, confirm the source, issue, PR and expected head before writing. Retain unrelated changes. Advance the same branch from that head only by fast-forward and refresh the same PR body with the new tree. Reject drift without writing. A dry run neither writes to the simulator nor replaces publication state. See `Этапы workflow и состояние`.

## PR-05

Wait only for check and lint on the published commit. Distinguish success, failure, timeout and inability to fetch the checks. Preserve the PR, commit and available links, keeping CI separate from local evidence. See `Результат запуска`.

## PR-06

With matching saved identity and published PR, `phase=ci` refreshes the exact commit's checks without the model or any external write. Missing publication and mismatched identity are distinct stops. See `Этапы workflow и состояние`.

## LIVE-01

Only the operator can enable live repair publication. Permit the owner's incident-lab origin and main branch only. Reject other repositories, API hosts or remotes. A model cannot select Git operations. Publish only after independent verification of the committed tree. Check the published commit, parent, branch and PR before reporting success. See `contracts.md`, `Опубликованный коммит`.

## LIVE-02

Live repair requires an explicit existing issue. Verify the open issue, owner, repository, incident key, source revision and current main before spending model calls, before writing and again before publishing the branch and PR. If evidence disappears, changes or cannot be read, stop without creating an issue or proceeding with publication. Refreshing CI never creates or modifies GitHub resources. See `contracts.md`, `Этапы workflow и состояние`.

## LIVE-03

When the operator explicitly names a closed, unmerged predecessor for this issue and pins its head, confirm the retained branch and use one different, stable branch for the replacement. Do not update the predecessor. Reject drift and duplicate publication. See `contracts.md`, section `Этапы workflow и состояние`.

## LIVE-04

For this replacement, keep the event release as the original test base and commit parent. Accept only a reviewed tree differing by the two shop check workflows and the dependency lockfile. Exclude old application and test changes. Include those three files before independent verification and the clean shop check. Publish the exact checked tree or stop. See `contracts.md`, section `Опубликованный коммит`.
