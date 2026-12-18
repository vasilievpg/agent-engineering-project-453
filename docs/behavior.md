# Investigation requirements

These rules apply to `phase=investigate`. The report and evidence formats come from `contracts.md`, sections `Общие форматы` and `Коды`.

## INV-01

Given a failed request and a GitHub repository without a matching issue, a successful investigation opens one issue with the incident key and evidence from the event and source. It returns `ISSUE_OPENED`. It does not repair the shop or open a pull request.

## INV-02

Without a GitHub destination, a successful investigation returns the validated report and `INVESTIGATED`. It makes no publication request.

## INV-03

If a report cites evidence the investigation did not obtain, the workflow rejects it with `UNKNOWN_EVIDENCE`. It must not publish that report. The model may correct it within the remaining budget.

## INV-04

If a model keeps requesting tools, the workflow stops at the configured limit. It records the reason and the calls it made. It must not publish an incomplete investigation.
