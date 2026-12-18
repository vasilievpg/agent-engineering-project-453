# Run the investigation scenarios

Use Node.js 26. Run `make setup` once, then `make test` from the repository root. Run `make typecheck` to check the TypeScript interfaces separately.

Each test name starts with a requirement ID from `behavior.md`. The `covers` step rejects unknown IDs. The `given` step builds a fresh example. The `when` step runs the investigation once. The `then` step checks the returned status, the tool log or the recorded publication requests.

## What the examples prove

`investigation.spec.ts` uses a synthetic search event and one source line. The scripted model requests tools through the OpenAI Agents SDK Runner. The tools read the example data and create evidence. The workflow validates the report before it can call the publisher.

In INV-03, the model cites a different file from the one it read. In INV-04, the script repeats its last response. The test checks the actual number of tool calls, not just the final status.

## What a passing run cannot prove

These runs use `mode=mock`. A local function records publication requests. No credentials are needed. A passing run does not show that a live model will choose useful tools, that GitHub accepted an issue, or that the HTTP adapter passes the course checks.

## Read the requirements report

Run `make spec_report` from the repository root. It runs the scenarios once and writes `build/requirements.html`. A failed check still produces the file and a nonzero exit code. The report stays local.

Each level-two heading in `behavior.md` defines a requirement ID. The counts at the top refer to requirements, not individual examples. A requirement passes only if all its scenarios pass. A failure takes priority over a skipped scenario. `Not run` means at least one linked scenario did not run. `No scenario` means no example links to the requirement.

Compare the rule with the result under the scenario name. A rejection can be the expected outcome. For example, INV-03 passes when the workflow rejects invented evidence and makes no publication request. The script keeps proposing the same report until the model budget runs out.
