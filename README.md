# Incident agent

[![hexlet-check](https://github.com/vasilievpg/agent-engineering-project-453/actions/workflows/hexlet-check.yml/badge.svg)](https://github.com/vasilievpg/agent-engineering-project-453/actions)

This Hexlet project aims to help an on-call engineer trace a shop error to its cause. A reviewer should be able to check the proposed repair before merging it.

**Status:** The investigation runs locally with a scripted model and a recording publisher. Live publication and repair are not available.

## Run the executable specifications

Use Node.js 26 and npm. No API key is required.

```sh
make setup
make typecheck
make test
```

Run `make spec_report` instead of `make test` to generate `build/requirements.html`. Open the file offline to compare each rule with the observed result. See `specifications.md` for the limits of these checks.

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
