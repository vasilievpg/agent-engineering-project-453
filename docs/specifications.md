# Run the investigation scenarios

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

## Read the requirements report

Run `make spec_report` from the repository root. It runs the scenarios once and writes `build/requirements.html`. A failed check still produces the file and a nonzero exit code. The report stays local.

Each level-two heading in `behavior.md` defines a requirement ID. The counts at the top refer to requirements, not individual examples. A requirement passes only if all its scenarios pass. A failure takes priority over a skipped scenario. `Not run` means at least one linked scenario did not run. `No scenario` means no example links to the requirement.

Compare the rule with the result under the scenario name. A rejection can be the expected outcome. For example, INV-03 passes when the workflow rejects invented evidence and makes no publication request. The script keeps proposing the same report until the model budget runs out.
