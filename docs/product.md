# Incident agent

An on-call engineer needs to know why a shop request failed. A reviewer needs to know whether a proposed change fixes that failure. The incident agent should give both people evidence they can check.

## What failed?

A shopper searches for a product and gets an error. The event says a parameter is missing. It does not tell us whether the client sent the wrong name or the server read the wrong field.

The engineer supplies the event and the shop version, not a diagnosis or a list of files to inspect. The agent traces the failure to its cause. For example, it may need to compare a request builder with its handler. In another incident the server alone may explain the failure.

The report must let the engineer check why the code fails and distinguish that explanation from what the event actually recorded. If evidence is missing, the engineer needs to know what to check next instead of getting an unsupported diagnosis. The engineer can stop after the investigation without requesting a repair.

## What would prove a fix?

The reviewer needs to see the same search fail on the original version and work after the change. The workflow checks the proposed change before it opens a pull request. The reviewer can then compare the evidence with the exact commit under review.

## Who decides?

The agent proposes an explanation or a change. The workflow controls access to the shop and checks the result. A person decides whether to merge. The agent does not deploy the change.

Hexlet defines the required interface in `docs/contracts.md`. Sample reports illustrate the format. They do not prove that the agent works.
