# Pi SDK Model-Version Mismatch

**Observed:** July 30, 2026 (operator report)

## Scope and current state

The original mismatch applied to this local fork at `e96a052` (TelePi 0.4.2),
based on stale upstream ref `e169644`. It embedded
`@mariozechner/pi-coding-agent` 0.70.2. Public upstream `main` is now
`60b5742`: merged PR #16 migrated to the `@earendil-works` namespace and PR
#21 completed the current ModelRuntime/extension-loading work. This branch
ports that work while retaining the fork's private-chat authorization, `/status`,
and lifecycle hardening.

The old 0.70.2 built-in `openai-codex` catalog contained `gpt-5.5` but not
`gpt-5.6-sol`; the upstream 0.82.1 catalog includes `gpt-5.6-sol`. “Built-in” is
intentional: `ModelRegistry` can also be extended by agent-directory custom
models, so an “installed catalog” is not a complete description.

## What was observed and what was reproduced

The reported Telegram failure was:

```text
Failed to create session: Could not resolve PI_MODEL: openai-codex/gpt-5.6-sol
```

It was an operator observation from an effective `PI_MODEL` override in the
old checkout; it was not re-run here against Telegram or a provider. Static,
credential-free source review corroborated the old code path: session creation
resolved `PI_MODEL` through the embedded registry and failed before a provider
request on a model miss. A model appearing in a newer built-in catalog does not
establish provider entitlement, authentication validity, or live success.

The interactive Pi version/model was likewise an environment observation, not
a durable end-to-end TelePi validation. Record foreground versus installed mode,
effective environment source, command that first requests a session, and exact
checkout/lockfile before treating a recurrence as equivalent.

## Migration prerequisites and no-live validation

- Use the canonical `@earendil-works` Pi packages in lockstep; do **not** use
  npm aliases. TelePi and extensions import coding-agent, pi-agent-core, and
  pi-ai APIs directly, so aliases risk mixed namespace resolution.
- Use Node `>=22.19`, install from the committed lockfile, and verify no stale
  or duplicate Mariozechner/Earendil Pi packages remain in the dependency tree.
- Run build, full tests, coverage when practical, package-release checks, and
  explicit registry checks for both the 5.5 fallback candidate and 5.6 model.
- Exercise mocked/no-live compatibility for extension loading, auth hot reload
  without printing credentials, new and resumed sessions, `/model`, `/status`,
  handback/handoff, custom `models.json`, thinking/model-scope behavior, and
  ModelRuntime/auth/session restoration APIs.

Important risks remain: ModelRegistry and AuthStorage-to-ModelRuntime API
changes, extension namespace loading, model/thinking-level changes (including
newer `max`), custom providers, lock reproducibility, launchd environment
precedence, and catalog presence versus provider availability.

## Fallback, rollback, and live-spike boundary

For the old fork only, remove `PI_MODEL` from the *effective* process or
launchd environment before assuming a fallback; process/launchd variables can
shadow configuration. `gpt-5.5` was a candidate fallback only after confirming
authentication and availability. Removing an override may instead select a
settings/session fallback and does not guarantee 5.5.

Retain the pre-migration ref. Roll back by restoring `package.json`, lockfile,
and built artifacts from that ref, reinstalling the old lock only in an
approved implementation session, restoring the prior effective `PI_MODEL`, and
validating the rollback in an approved foreground run before changing any
service.

No `telepi setup`, service, bot, or provider run is part of this migration. Only
after explicit approval may a dedicated bot/auth context and disposable
workspace be used for a foreground 5.6 Telegram spike. That spike must confirm
session creation, `/status`, `/model`, a resumed session, extension loading,
and handback; it must not be the first migration gate.

## Reconciliation record

`feature/pi-sdk-upstream-reconcile` merged `upstream/main` at `60b5742` onto
`e96a052`. Conflicts occurred in `src/bot.ts`, `src/bot/commands/basic.ts`,
`src/bot/commands/sessions.ts`, `src/bot/prompt-handler.ts`,
`src/bot/slash-command.ts`, and `test/bot.test.ts`. The resolution took the
upstream Earendil imports and ModelRuntime-compatible structure, then retained
the fork's `/status`, private-chat allowlist (silent rejection), safe prompt-flow
and detached diagnostics, and session-switch lifecycle guards (taken before the
first await, including callback acknowledgement). The bot tests were
updated so formerly forum-shaped fixtures represent the supported private-chat
policy, and unauthorized updates assert silent rejection.
