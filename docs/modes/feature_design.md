# Decide what should change

Start with a decision the engineer cannot make today. Compare the product goal with the relevant part of the interface contract.

- If the request changes who uses the product or who can publish a change, agree on the new scope first.
- If an existing rule already describes the result, look for a missing scenario or a defect. Do not add a second rule.
- If the result is new, describe one concrete case and its nearest alternative. Ask the owner to confirm the difference before implementation.

For example, an investigation can succeed without GitHub. An engineer can read a report in that case. The workflow cannot claim that it opened an issue. Ask what the engineer can observe in each case.

Describe the result the engineer can observe before you choose a class or a library. If the result conflicts with the contract, show the conflict and stop.
