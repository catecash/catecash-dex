# Developer best practices: catecash-dex

Read [Catecash developer best practices](https://github.com/catecash/.github/blob/main/docs/DEVELOPER_BEST_PRACTICES.md) first. Ask the coding agent for the full task list, review and split vague tasks into atomic leaves, and execute the approved dependency tree. For any build or test, instruct the agent to start it without active monitoring. The developer will prompt a result check; that check reports only passed, failed, or still running and triggers no follow-up action.

## Project checks

Review examples and invariants in `SPEC.md`; run the related parser/reducer tests in `../catecash-token` when changing shared rules.

## Review and release

Record activation assumptions and adversarial cases. DEX activation requires an explicit network height and independent indexer agreement.

## Naming

Use descriptive `kebab-case.md` names for new design files, matching `docs/`. Define a term once and use the same term and units throughout. Give each proposed rule an example and a failure case. Record unresolved decisions and activation assumptions next to the proposal.

Use the shared [repository naming conventions](https://github.com/catecash/.github/blob/main/docs/REPOSITORY_NAMING.md). The shared naming document will be expanded as new conventions are defined. Read local `AGENTS.md` and `CONTRIBUTING.md` when present before editing.
