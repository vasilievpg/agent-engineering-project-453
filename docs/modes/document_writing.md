# Write for the person who must act

Use English for new project text. Write for the engineer who must decide what to do next. Start with the result, the risk, or the action.

## Decide what to document

In guides and code comments, explain what an experienced engineer might miss. For example, the event’s `release` identifies the shop commit, not the agent commit. Skip the Git tutorial.

Keep one source for each fact. Assume the reader can search the repository. Name the command or function instead of describing its implementation. Keep field lists in the contract.

When you edit a guide or comment, check it against the current project. Correct outdated claims. Remove obsolete instructions and obvious details. Preserve original input, code, and quotations.

## Make documents easy to find

- Choose filenames that tell readers what each file covers in the directory tree. Use headings that name the task or decision.
- If a filename is unique in the tree, use its name in backticks, such as `contracts.md`. Otherwise, use a path from the repository root, such as `docs/modes/document_writing.md`. Omit the leading slash. Do not use Markdown links or parent directory paths for these references.
- Make agent instructions self-contained. State the rule without external links. Use project examples, not private notes or conversations.
- Keep each Markdown paragraph on one line. Let the editor wrap the text.
- Use tables only when requested.

## Make each sentence useful

Follow Andrej Karpathy’s advice: aim for “80% of the way to ASD-STE100”. This standard defines Simplified Technical English for aircraft maintenance documentation. The 80% describes the writing style, not a vocabulary quota. Keep precise project terms even if they are outside the approved dictionary.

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

Before you finish, read the text without the chat history. Can the reader tell what happened, what remains unknown, and who acts next?
