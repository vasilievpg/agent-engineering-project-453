# Incident agent

An on-call engineer needs to know why a shop request failed. A reviewer needs to know whether a proposed change fixes that failure. The incident agent should give both people evidence they can check.

## What failed?

A shopper searches for a product and gets an error. The event says a parameter is missing. It does not tell us whether the client sent the wrong name or the server read the wrong field.

The agent investigates the event against the shop version that handled the request. The report should separate facts from possible causes. It should point to the evidence and name any open question. The engineer can stop after the investigation without requesting a repair.

## What would prove a fix?

The reviewer needs to see the same search fail on the original version and work after the change. The workflow checks the proposed change before it opens a pull request. The reviewer can then compare the evidence with the exact commit under review.

## Who decides?

The agent proposes an explanation or a change. The workflow controls access to the shop and checks the result. A person decides whether to merge. The agent does not deploy the change.

Hexlet defines the required interface in `docs/contracts.md`. Sample reports illustrate the format. They do not prove that the agent works.
