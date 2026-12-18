# Write for the person who must act

Use English for new project text. Write for the engineer who must decide what to do next. Start with the result, the risk, or the action.

Follow Andrej Karpathy’s advice: aim for “80% of the way to ASD-STE100”. This standard defines Simplified Technical English for aircraft maintenance documentation. The 80% describes the writing style, not a vocabulary quota. Use short, direct sentences. Keep precise project terms even if they are outside the approved dictionary.

## Make each sentence useful

- Use short sentences. Give each sentence one job.
- Name the actor. Say what the agent proposes and what the workflow checks.
- Put a condition before the action if the reader needs it first.
- Start each instruction with a verb. Give one action per step. Say how to check the result.
- Use one term for each concept. A Sentry event records one occurrence. An incident can group several events. A GitHub issue is a separate record.
- Keep exact names for commands, fields, and status codes. Explain a new term once. Never simplify away a limit, a negative condition, or an unknown result.

## Show the evidence

Before: “Following successful execution, the remediation was validated.”

After: “The search test failed on the original commit. It passed on the proposed change. GitHub has not finished its checks.”

The second version tells the reviewer which result is still missing. Use this style in reports, scenario names, and pull requests.

## Keep one source for each fact

Use a heading that names the task or decision. Keep interface details in the contract. Do not repeat field lists in guides. Preserve original input, code, and quotations.

Before you finish, read the text without the chat history. Can the reader tell what happened, what remains unknown, and who acts next?
