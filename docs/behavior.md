# Investigation requirements

These rules apply to `phase=investigate`. See `contracts.md`, sections `Общие форматы`, `Коды` and `tools и investigate`. The diagnosis rules below describe the quality of the investigation. They do not change the wire format or the order of report validation errors.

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
