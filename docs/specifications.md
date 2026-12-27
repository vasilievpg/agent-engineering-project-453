# Run the incident scenarios

Use Node.js 26. Run `make setup` once, then `make test` from the repository root. Run `make typecheck` to check the TypeScript interfaces separately.

Each test name starts with a requirement ID from `behavior.md`. The `covers` step rejects unknown IDs. The `given` step builds a fresh example. The `when` step runs the example, including any repeated requests. The `then` step checks the returned status, the tool log or the recorded publication requests.

## What the examples prove

`investigation.spec.ts` uses a synthetic search event and one source line. The scripted model requests tools through the OpenAI Agents SDK Runner. The tools read the example data and create evidence. The workflow validates the report before it can call the publisher.

In INV-03, the model cites a different file from the one it read. In INV-04, the script repeats its last response. The test checks the actual number of tool calls, not just the final status.

`diagnosis.spec.ts` replays proposals through the same investigation. One proposal cites a real line next to the URL builder. Another cites code for a different route. The model has a chance to correct each proposal within the original limits. Accepting the first proposal loses the decisive line or sends an unsupported diagnosis to the local publisher. A separate INV-03 example changes the contents behind a reference without changing its path or range.

These two suites use `mode=mock`. A local function records publication requests. No credentials are needed. The scripts supply the reads and the proposals. They test what the workflow accepts, not whether a model can discover the cause. The one-line INV-01 and INV-02 examples check delivery only. These examples do not exercise the HTTP adapter.

## Check issue recovery over HTTP

Run `node --test specs/publication.spec.ts` for PUB-01 through PUB-06. Each example starts the adapter in a separate process and a GitHub substitute on loopback. The adapter receives scripted replies and synthetic credentials only. The substitute records request methods and rejects the example if credentials reach it. No example contacts GitHub or a model provider.

The restart example keeps the substitute and state directory alive. The lost response examples store the issue first, then close the connection or return 502. A second POST fails the check even if the workflow returns the right link. The state examples inspect the JSON on disk. The dry run example checks both a missing file and an existing one. These checks do not certify the hosted course environment.

## Check discovery without API calls

`discovery.spec.ts` uses the SDK model interface (`mode=live`) with a local substitute. It receives the same initial observations as a provider. It never requests reads. The agent must find the sources without a read script. The substitute proposes facts from the observations. It does not evaluate the quality of a real model's reasoning.

The delivery example follows a wrapper argument through a conditional route. The order example must not read client code. In the incomplete delivery example a disconnected builder has the same name and route. The substitute first cites it, then asks for the missing implementation. The workflow must reject the first proposal and stop without a publication request. Only the local recorder can receive a request.

## Check independent diagnosis

For a separately authorized model evaluation, call `reviewDiagnosis(example, model)` from `diagnosis.ts` with a fresh SDK model for each case. This is not part of `make test`. A real provider can charge for calls. The function uses synthetic shop snapshots and disables publication. It does not test Git checkout. Do not send the scripts, reference answers or review criteria to the model.

- `search`: Check that the report connects the form, URL builder and handler. The code shows a parameter mismatch. The event alone does not record the URL sent by the browser.
- `order`: Check that the report explains why a missing optional field causes a server failure. A client defect is not necessary.
- `missing`: The same search symptom remains but the builder is unavailable. Check that the question and next action identify the missing information. Do not accept the history request as evidence of what the form sent.

Compare the same inputs, model and limits before and after a change. Record the decision, calls, turns and any unsupported claim for each attempt. The shared assertions check the stop, the budget counters and the lines cited by facts. They do not prove that the words follow from those lines. Review each claim against its own references.

## Check local reproduction

`regression.spec.ts` uses a scripted SDK provider, two separate Git copies and real Vitest runs. The provider proposes code before a new test. The test requests a product through the client URL and compares the returned IDs. It fails on the original code and passes unchanged on the corrected fixture. Other cases check protected paths, failed imports, process limits and rejected outcomes. Scripts do not prove that a live model can write the test.

The search cases also reject hand-built requests, an unused import, a missing catalog match and assertions that check only status, length or individual elements. The author can correct a rejected proposal once. Another rejection stops the workflow even if a later scripted answer would work.

Only the unmodified Vitest run on the original shop can prove the failure. Separate diagnostic runs follow the client URL to the real HTTP request and read the catalog from the same server. They vary the response seen by the test. The test must pass with the matches and fail at the original assertion with empty and unrelated results. These controls can reject a test, never confirm the defect by themselves. This check covers the course shop's exported URL builders and `fetch`. If the workflow cannot follow the request, it does not accept the test.

REG-09 through REG-11 check a delayed readiness response before import, two assigned loopback ports, startup failure, lost service and timeouts. The fixture records process IDs, data directories and credential variable names, not values. The checks inspect cleanup and candidate restoration even after rejection.

REG-12 and REG-13 inspect the first author request through a local SDK substitute. The shop serves its catalog and the workflow checks exports in the isolated copy. One example changes the module, function name and products without changing instructions. The other supplies the same observations to two authors that select different inputs. Both tests must reach a real failing assertion. Neither example measures a live model's choices.

REG-14 runs the SDK with a local author that chooses a catalog entry and submits a client test. If asked to repeat the investigation, it omits the event reference. The example requires exactly one author call, the verified facts from the same investigation and a real product assertion failure. It does not accept an invalid report or use the write result as proof.

For an independent search control after an authorized live run, use `node specs/control.ts SHOP REPORT`. Give it the same local shop path and the saved reproduction report. It checks the original assertion evidence and runs the exact saved test on a fresh copy with a fixture-only parameter change. It does not call a model or edit the original checkout.

## Check the first repair and its retries

`repair.spec.ts` uses local Git snapshots, scripted provider decisions, real HTTP servers, Vitest and a fixture lint command. The fixtures move the client builder and order handler. Check the first submitted contents separately from the feedback and any second proposal. A change that handles just one product must fail the independent check even after the regression test passes. An always-green replacement cannot supply base evidence. A budget stop must preserve the denied operations. These scenarios test the workflow, not the likelihood of success for a particular model.

## Read the requirements report

Run `make spec_report` from the repository root. It runs the scenarios once and writes `build/requirements.html`. A failed check still produces the file and a nonzero exit code. The report stays local.

Each level-two heading in `behavior.md` defines a requirement ID. The counts at the top refer to requirements, not individual examples. A requirement passes only if all its scenarios pass. A failure takes priority over a skipped scenario. `Not run` means at least one linked scenario did not run. `No scenario` means no example links to the requirement.

Compare the rule with the result under the scenario name. A rejection can be the expected outcome. For example, INV-03 passes when the workflow rejects invented evidence and makes no publication request. The script keeps proposing the same report until the model budget runs out.

## Check publication through the HTTP adapter

Run `node --test specs/shop-pipeline.spec.ts`. The nine PR-01 through PR-06 scenarios check test portability, compare Git trees, reject partial repairs and wrong destinations, inspect the review, reconcile retries and lost acknowledgements, distinguish CI outcomes, and refresh a saved PR without a model. The simulator records the requests. A green local suite is not evidence that a remote PR exists.

## Check the live transport without network access

`node --test specs/live-publication.spec.ts` uses five scenarios and synthetic credentials. The child CLI receives scripted model responses and GitHub replies through a test-only fetch replacement. The first example excludes other destinations and rejects a partial repair. The second requires a matching open issue at every publication boundary and rejects missing, unavailable or changed evidence. The third checks a pinned fast-forward update and rejection of a stale head. The fourth confirms a closed predecessor and one replacement without updates. The fifth rejects an old test in a CI tree and checks the published files. No example requires a GitHub account.
