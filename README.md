# Incident agent

[![hexlet-check](https://github.com/vasilievpg/agent-engineering-project-453/actions/workflows/hexlet-check.yml/badge.svg)](https://github.com/vasilievpg/agent-engineering-project-453/actions)

This Hexlet project aims to help an on-call engineer trace a shop error to its cause. A reviewer should be able to check the proposed repair before merging it.

**Status:** Investigate one shop event with OpenRouter or run the scripted scenarios offline. Live publication and repair are not available.

## Run the executable specifications

Use Node.js 26 and npm. No API key is required.

```sh
make setup
make typecheck
make test
```

Run `make spec_report` instead of `make test` to generate `build/requirements.html`. Open the file offline to compare each rule with the observed result. See `specifications.md` for the limits of these checks.

## Investigate a local shop event

Run `make setup`. Set `OPENROUTER_API_KEY` in the local `.env` file. Set `MODEL_ID` to change the default `openai/gpt-4.1-mini`. The model must support tool calls and structured output. Node uses the environment proxy settings if present. Shell variables take precedence over `.env`.

Use a trusted local shop checkout. Select an event ID from its `var/events.jsonl`. The event release must identify a commit in that checkout.

```sh
npm run investigate -- ../incident-lab EVENT_ID
```

This command spends API credits. It sends a filtered event and requested shop source lines to the model provider. Use only data approved for external processing. The workflow can make up to nine model calls and twelve tool calls in 90 seconds.

Inspect the JSON file in `reports/`. Check the claims against the recorded revision. `INVESTIGATED` means the report passed validation, not that every conclusion is correct. The command cannot publish to GitHub.

## Explore the project

Use Node.js 26. Run these commands from the repository root. You do not need an API key or a package install.

```sh
node docs/tools/tree.ts
node docs/tools/outline.ts docs/contracts.md
node docs/tools/section.ts docs/contracts.md ingest
```

The last command shows how Hexlet expects the workflow to group error events. Hexlet supplied the contract, SDK guide, and examples. The original documents are in Russian.

---

<details>
<summary>Автоматические тесты Хекслета</summary>

Тесты запускаются на каждый коммит. За запуск отвечает файл `.github/workflows/hexlet-check.yml` — не удаляйте и не переименовывайте ни его, ни репозиторий.

</details>

## О Хекслете

[Хекслет](https://ru.hexlet.io/) — школа программирования: авторские программы обучения с практикой, поддержкой наставников и реальными проектами, которые остаются в резюме. Этот репозиторий — один из таких проектов.
