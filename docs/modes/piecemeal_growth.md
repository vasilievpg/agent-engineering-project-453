# Piecemeal growth

In *The Oregon Experiment*, Christopher Alexander and his coauthors describe how small changes can improve the whole. We apply this principle to the incident workflow.

Choose the smallest change that lets an engineer complete a real task. Check the whole workflow, not just the part you changed.

## Choose the next change

1. Review a real case with the person who uses the result. Find where they lose evidence or have to guess.
2. Name what works today. Preserve it. Identify one connection that needs repair.
3. Make the smallest complete change that repairs that connection. Change several parts together if a partial fix would mislead the user.
4. Repeat the case. Check the effect on the next person in the workflow. Let the result guide the next change.

## Example: a test that misses the failure

A shop client sends `query`. The server expects `q`. A test that sends `q` directly can pass while customers still cannot search.

Use the client function to build the search URL. Send it to the server. Check which products the customer gets. This checks both sides of the request.

## Decide when to stop

Stop when the engineer can complete the task and the surrounding workflow still works. Keep a shared mechanism only if you can name the cases it serves. For example, the outline and section commands must agree on where a heading ends. They need one reader. They do not need a general Markdown editor.

Protect credentials and external repositories from the first change. Do not wait for a leak or a wrong publication to justify that work.
