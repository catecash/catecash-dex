# Developer onboarding: catecash-dex

## Start here

This repository contains the cate-20 dex protocol draft. Start with [README](README.md) for the current behavior and operating instructions. Read any local `AGENTS.md`, `CONTRIBUTING.md`, `CODEX.md`, and security guidance before changing code. This workspace contains independent Git repositories; run Git commands inside this repository.

Read [SPEC.md](SPEC.md) and the token indexer’s DEX reference implementation. Capture proposed wire or arithmetic changes as examples in the specification.

## Shared development workflow

Follow the [Catecash development workflow](https://github.com/catecash/.github/blob/main/docs/DEVELOPMENT_WORKFLOW.md) for project item selection, solution and step planning, parallel work, verification, pushes, and status updates. Apply the repository-specific checks and release instructions below.

## Local verification

Review examples and invariants in `SPEC.md`; run the related parser/reducer tests in `../catecash-token` when changing shared rules.

## Naming conventions

Use descriptive `kebab-case.md` names for new design files, matching `docs/`. Define a term once and use the same term and units throughout. Give each proposed rule an example and a failure case. Record unresolved decisions and activation assumptions next to the proposal.

## Review and release

Record activation assumptions and adversarial cases. DEX activation requires an explicit network height and independent indexer agreement.
