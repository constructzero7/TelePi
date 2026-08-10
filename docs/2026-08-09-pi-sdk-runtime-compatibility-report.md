# TelePi Pi SDK runtime compatibility report — 2026-08-09

**Status:** headless, offline, credential-free compatibility evidence only.
This record grants no install, launchd/service, Telegram, provider, or live
authority. It is the deliverable named by the accepted
[TelePi SDK/runtime closure plan](../../Pi-Master-Planning/docs/decisions/2026-08-09-telepi-sdk-runtime-closure.md),
offline closure sequence steps 1–4.

**Scope boundary:** every check below was static/offline — source review,
`tsc` typechecking, the committed offline test suite, and file-level catalog
diffing. Nothing here installed a package, started a service, contacted
Telegram, called a model provider, or read/printed credential values. The one
touch of `~/.config/telepi/config.env` was a single existence check for the
`PI_MODEL` key (see below); no other line, and no secret, was read or printed.

## Repository and lock identity

| Field | Value |
|---|---|
| Repository | `TelePi-Remote-Control` |
| Branch | `feature/pi-sdk-upstream-reconcile` |
| HEAD | `0a4f6ce` (clean working tree at time of this report) |
| Package | `@futurelab-studio/telepi` `0.4.2` |
| Pinned SDK family (locked) | `@earendil-works/pi-agent-core` `0.82.1`, `@earendil-works/pi-ai` `0.82.1`, `@earendil-works/pi-coding-agent` `0.82.1` — declared `^0.82.1`, resolved and locked to exactly `0.82.1`, one copy each |
| Host/interactive Pi CLI | `/opt/homebrew/bin/pi` → `@earendil-works/pi-coding-agent` `0.84.1`, depending on `pi-agent-core`/`pi-ai`/`pi-tui` `^0.84.1` plus two packages not present as direct dependencies of 0.82.1: `pi-client` and `pi-protocol` (both `^0.84.1`) |
| Node (local) | `v22.22.3` |
| Node (required) | `>=22.19.0` (`package.json` `engines.node`) — satisfied |
| Configured model resolution | `PI_MODEL` is not set in the operator's local config (checked only for that key's presence; no other config content was read). The committed `.env.example` documents `PI_MODEL` as optional/commented. With no override, TelePi calls Pi's own model resolution unmodified rather than applying a TelePi-side default. |

## Compatibility matrix executed today (2026-08-09)

| Check | Pi 0.82.1 (pinned) | Pi 0.84.1 (host) | Method |
|---|---|---|---|
| Extension source typecheck (`extensions/telepi-remote/{index,protocol}.ts`) | **PASS**, 0 diagnostics | **PASS**, 0 diagnostics | `tsc --noEmit` against each package family's `node_modules`; the 0.84.1 run was confirmed via `--traceResolution` to resolve `@earendil-works/pi-coding-agent` to `/opt/homebrew/.../dist/index.d.ts` Package ID `@earendil-works/pi-coding-agent/dist/index.d.ts@0.84.1` |
| Full application source typecheck (`src/**/*.ts`, repo `tsconfig.json`) | **PASS** (`npm run build`) | **PASS**, 0 diagnostics | Same `tsconfig.json`, `node_modules` re-pointed at the host 0.84.1 family via symlinks in an isolated scratch directory; nothing in the repo checkout was modified |
| Nested extension loader discovery | **PASS** | **PASS** | `test/remote/attachment-extension.test.ts` — *"is discovered as one nested Pi extension entrypoint by Pi 0.82.1 and 0.84.1"*; this committed test directly imports both `@earendil-works/pi-coding-agent`'s loader (pinned) and `/opt/homebrew/lib/node_modules/@earendil-works/pi-coding-agent/dist/core/extensions/loader.js` (host) and calls `discoverAndLoadExtensions` against the same nested extension directory under each |
| External-extension loader discovery (`DefaultResourceLoader`) | **PASS** | not exercised by this test (pinned-family only) | `test/pi-sdk-compatibility.test.ts` |
| Full offline Vitest suite (excl. the 4 host-mutating systemd tests) | **483/483 PASS**, 38 files | n/a — suite runs against the pinned dependency tree only | `vitest run --exclude test/install/systemd.test.ts` |
| Coverage gate | Statements 85.5%, Branches 80.49%, Functions 88.81%, Lines 85.5% — all above the enforced 85%/75%/85%/75% thresholds | n/a | `npm run test:coverage` |
| Duplicate/stale-namespace scan | Clean: exactly one resolved version each of `pi-agent-core`/`pi-ai`/`pi-coding-agent`/`pi-tui` (`0.82.1`); no `@mariozechner/pi-*` package anywhere in `package-lock.json` (the only `@mariozechner/*` entries are the unrelated native `clipboard` binding, an optional dependency of `pi-coding-agent` itself) | n/a | `package-lock.json` inspection + `npm ls --all` |
| Model catalog — `gpt-5.6-sol` (the model that caused the July 30 incident) | present | present, **byte-identical entry** | Static diff of each family's `providers/data/openai-codex.json` |
| Model catalog — `gpt-5.5` (documented fallback candidate) | present | present, **byte-identical entry** | same |
| Model catalog — provider file surface | baseline | **+2 provider files** not referenced anywhere in TelePi's source: `baseten.json`, `qwen-token-plan-individual.json` | `ls` diff of `providers/data/` |
| Model catalog — pricing metadata for sibling models `gpt-5.6-luna` / `gpt-5.6-terra` | baseline pricing | **changed** cost fields (input/output/cache pricing shifted); model IDs, capabilities, context windows, and `thinkingLevelMap` are otherwise unchanged | same diff |

All typecheck and loader-discovery evidence above was independently
reproduced today, not merely re-cited from the prior implementation handoff
(`Pi-Master-Planning/reviews/2026-08-08-synchronized-remote-attachment-implementation-session-handoff.md`),
whose "Verification" section recorded the same two typechecks and the same
483/483 suite result at merge time (`2efc0b5`). Today's numbers match that
record exactly, so nothing has regressed since.

## What this does not prove

Consistent with the closure plan's boundary, none of the following was
exercised, and none is claimed:

- live `ModelRuntime`/`AuthStorage`-backed registry instantiation (catalog
  presence was checked statically from each package's bundled data file, not
  through a running Pi process);
- real new/resumed session construction, `/model`, `/status`, or
  handoff/handback behavior;
- auth hot reload, custom `models.json`, or thinking-level/`max` behavior;
- extension install/link, launchd/service state, or any Telegram/provider
  call;
- catalog presence versus actual provider entitlement (a model existing in
  the built-in catalog does not mean the configured account can use it).

Those remain the separately owner-gated foreground validation described in
`docs/remote-v1-pregate-architecture-and-foreground-validation.md` and the
"Later owner-gated foreground check" section of the closure plan.

## Lock file disposition (offline, read-only investigation)

- **Path:** `~/.config/telepi/telepi.lock` (mode `0600`, 117 bytes).
- **Content shape:** a `singleton-lock.ts` v1 record — schema version, a PID,
  a random `ownerToken` UUID (a local mutex nonce, not a credential), and an
  ISO `createdAt` timestamp of `2026-07-30T20:50:37.801Z`.
- **Age:** roughly 10 days old at inspection time (created 2026-07-30 20:50
  UTC; inspected 2026-08-10 02:19 UTC).
- **Liveness:** the recorded PID does not exist (`ps -p <pid>` exits 1/ESRCH,
  matching `singleton-lock.ts`'s own `defaultCheckProcess` "dead" branch). No
  process holds the file open (`lsof` empty). No `tsx`/`node` process
  matching TelePi's entrypoints is running. No `com.telepi` launchd
  registration exists. No globally installed TelePi package was found.
- **Recommended disposition: stale and self-healing — no action required as
  part of this offline pass.** TelePi's own `acquireSingletonLock()` already
  performs exactly this liveness check before creating a new lock: on the
  next legitimate acquisition attempt it will detect the dead PID, verify the
  lock is unchanged, atomically remove it, and recreate it — recovery logic
  covered today by `test/singleton-lock.test.ts` (17/17 passing). No manual
  deletion was performed here, per the read-only mandate for this step.
- **One operationally relevant flag for later:** the separately owner-gated
  foreground validation's read-only preflight
  (`docs/remote-v1-pregate-architecture-and-foreground-validation.md`)
  treats *any* pre-existing lock file as an unconditional NO-GO and
  explicitly forbids removing or recovering it as part of that preflight.
  Since this lock is now confirmed stale, it should be cleared — either by
  letting a real TelePi start/stop cycle self-heal it, or by an owner/writer
  session manually removing it — *before* that later foreground gate is
  attempted, so its preflight does not spuriously refuse on a lock that is
  already known to be dead.

## Retain-0.82.1 vs. migrate-0.84.1 recommendation

**Recommendation: retain and qualify the pinned 0.82.1 runtime. Do not
migrate to 0.84.1 in this pass.**

**Confidence: high.** The evidence gathered today is one-sided within the
tested (offline, static) scope:

- TelePi's full application source and its extension both typecheck with
  **zero diagnostics** against 0.84.1's type surface with **no code changes**
  — so there is no known source-level incompatibility pulling toward
  migration, and no known source-level risk keeping 0.82.1 pinned.
- The nested-extension loader discovery path is proven identical under both
  versions by a committed, passing test.
- The exact two models at the center of the original July 30 incident —
  `gpt-5.6-sol` and the documented `gpt-5.5` fallback — have **byte-identical**
  catalog entries in both the pinned 0.82.1 and host 0.84.1 `openai-codex`
  data files. The thing that actually broke in July is equally present and
  equally shaped in both versions today.
- 0.82.1 is the already-locked, already-reviewed, already-tested baseline:
  483/483 offline tests, coverage above every enforced threshold, a clean
  duplicate/stale-namespace scan, and an adversarially reviewed merge record.
- 0.84.1's only observed differences from 0.82.1 are two new provider files
  TelePi's source never references (`baseten`, `qwen-token-plan-individual`),
  two new direct SDK dependencies (`pi-client`, `pi-protocol`), and pricing
  metadata drift on two sibling models (`gpt-5.6-luna`, `gpt-5.6-terra`) that
  are neither TelePi's configured model nor its documented fallback. None of
  this is a capability TelePi is missing today.

**Single strongest reason:** migrating would trade a fully qualified,
locked, 483/483-tested baseline for a same-behavior baseline that is not yet
locked or fully tested, in exchange for zero evidenced functional gain —
every surface this pass could check offline (extension API shape, full
application typecheck, loader discovery, and the specific model catalog
entries relevant to the original incident) is identical between the two
versions. The closure plan is explicit that version numbers should not be
bumped merely for parity; today's evidence gives no other reason to move.

This recommendation is scoped to what offline evidence can show. It does not
by itself prove the *deployed* behavior of either version — that remains the
separately owner-gated foreground check named in the closure plan.
