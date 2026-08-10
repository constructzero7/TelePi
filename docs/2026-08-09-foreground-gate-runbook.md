# Foreground gate runbook — 2026-08-09

**Status:** preparation and reference document only. It grants no live,
install, service, Telegram, provider, or spend authority. It assembles the
existing approved plan in
[`docs/remote-v1-pregate-architecture-and-foreground-validation.md`](remote-v1-pregate-architecture-and-foreground-validation.md)
(the "pre-gate spec") and today's
[`docs/2026-08-09-pi-sdk-runtime-compatibility-report.md`](2026-08-09-pi-sdk-runtime-compatibility-report.md)
(the "compatibility report") into one turnkey checklist, so the gate can run
as a single supervised sitting the moment the owner supplies the five
decisions below. It changes no code, starts no process, and does not itself
authorize anything the pre-gate spec did not already authorize. Every quoted
command below is reproduced from the pre-gate spec or built directly from
today's compatibility report; none of it has been run against Telegram, a
provider, or a live TelePi process while preparing this runbook.

Authority chain: `MASTER_PLAN.md`'s live authority boundary and per-action
owner approval (unchanged) →
[Remote long-pole track, step 2](../../Pi-Master-Planning/docs/decisions/2026-08-09-user-priority-work-order-amendment.md)
("Owner makes the five recorded gate decisions ... and the disposable
two-turn foreground attachment gate runs") → the pre-gate spec's own
"Authority boundary" section, which this runbook does not loosen.

## 1. The five owner decision slots

The pre-gate spec requires "explicit approval [that] names this exact
workspace, config path, bot identity and allowlisted owner, timing, and the
acceptance of the documented non-DLP assistant-text limitation," plus "the
exact provider/model and a conservative total provider-attempt and/or spend
ceiling." Workspace and config *path* are already fixed by the spec itself
(not open decisions); the five genuinely open decisions are below, each with
a recommended default. The owner may accept every default as-is or override
any of them individually — nothing here auto-commits an override.

### Decision 1 — Provider / model

**Recommended default: `--provider openai-codex --model gpt-5.6-sol`, with
documented fallback `--model gpt-5.5`.**

Basis: today's compatibility report's model-catalog rows show `gpt-5.6-sol`
("the model that caused the July 30 incident") and `gpt-5.5` ("documented
fallback candidate") both present with a **byte-identical** catalog entry in
the pinned 0.82.1 family and the host 0.84.1 family (static diff of each
family's `providers/data/openai-codex.json`). Both models' catalog entries
carry `"provider": "openai-codex"` and reasoning-model pricing of $5/M input,
$30/M output tokens — confirmed directly from the pinned package's catalog
file (`node_modules/@earendil-works/pi-ai/dist/providers/data/openai-codex.json`)
while preparing this runbook. `--provider <name>` in the installed Pi CLI
matches this catalog `provider` field (`cli/args.js`: `--provider <name>
Provider name`), so `openai-codex` is the correct flag value, not the
`openai-codex-responses` transport/api key that also appears in that file.

Catalog presence is not entitlement: the compatibility report's "What this
does not prove" section is explicit that "catalog presence versus actual
provider entitlement" was never checked. If `gpt-5.6-sol` is rejected at the
gate for any reason (including entitlement), fall back to `gpt-5.5` **only**
if the owner has separately approved that substitution before the gate — the
spec does not authorize silently trying alternate models mid-gate, and any
transport/provider error is an immediate stop regardless (see Decision 2 and
the ordered test matrix, step 2).

**Owner override:** name a different exact `--provider`/`--model` pair. The
terminal command template's `<approved-provider>` / `<approved-model>`
placeholders must be filled with whatever the owner actually approves — never
left as literal placeholders, and never silently defaulted by whoever runs
the gate.

### Decision 2 — Inclusive attempt / spend ceiling

**Recommended default: 4 total provider attempts, $2.00 total spend,
inclusive of both intentional model turns and any automatic retries.**

Basis: the gate has "at most two intentional model turns" (one idle remote
prompt, one post-settlement terminal prompt). At `gpt-5.6-sol`/`gpt-5.5`
pricing ($5/M input, $30/M output, per the catalog entries above), even a
maximal single harmless-prompt turn with heavy reasoning output (on the
order of several thousand output tokens) costs well under $1; two such turns
plus headroom for the spec's explicitly "not proven disabled" automatic
retry behavior comfortably fits a $2.00 ceiling with 4 total attempts. This
ceiling is deliberately a stop condition, not a target: per the spec, "any
retry or transport error is an immediate stop, not an in-gate retry" — the
operator manually stops at the *first* retry or transport error, never
lets the run continue until the ceiling is reached. The ceiling exists only
because "this is an operator gate, not a technically enforced budget."

**Owner override:** name a different explicit attempt count and/or dollar
figure.

### Decision 3 — Telegram bot identity + allowlist

**No recommended default is appropriate — these are inherently owner-specific
secrets, supplied only by the owner, never inferred or generated by an
agent.**

Placeholder slots and exactly where they are filled in:

| Slot | File | Line prefix | Constraint |
| --- | --- | --- | --- |
| Bot token | `~/.config/telepi/config.env` | `TELEGRAM_BOT_TOKEN=` | never printed, sourced, copied, or edited by an agent |
| Allowlisted owner | `~/.config/telepi/config.env` | `TELEGRAM_ALLOWED_USER_IDS=` | **exactly one** numeric ID — attachment-only mode "must reject a config with anything other than exactly one allowed numeric user before contacting Telegram" |

The owner edits `~/.config/telepi/config.env` by hand before the gate. As of
this runbook, that file exists at mode `0600` (verified by `stat`, contents
not read — see Preflight item 4). No agent session, including the one that
wrote this runbook, has read or should read its contents: doing so would
handle a secret in a way this task's own constraints and the standing
credential-handling rule both forbid.

**Owner override:** not applicable in the "different default" sense — this
slot has no default at all. The owner simply supplies the values.

### Decision 4 — Timing / duration

**Recommended default: one continuous supervised sitting, both terminals
visible to the owner throughout, target end-to-end duration ≤ 60 minutes
(preflight + the 8-step matrix + cleanup + cleanup verification), run only
when no other TelePi or Pi process is active on the machine.**

Basis: the pre-gate spec has no remote approval representation and is
terminal-only for anything beyond the bounded attachment; there is no
mechanism for unattended or backgrounded execution to be safe under this
design. The task naming this runbook's purpose ("a one-hour supervised
exercise") matches this default directly.

**Owner override:** name a different exact date/time window or duration cap.

### Decision 5 — Non-DLP assistant-text forwarding acceptance

**Plain statement of what flows to Telegram's servers, so acceptance is
informed:**

The harmless remote prompt's actual assistant reply text is mirrored over
the Telegram Bot API to Telegram's servers and stored in that Telegram
chat's history — in whatever form the model actually returns it. Per
`docs/remote-attachment-spike.md`: "The bridge mirrors best-effort assistant
text, tool names/lifecycle, settled state, and attachment status. It never
sends tool arguments, tool results, or stacks; paths are redacted, and known
sensitive markers cause whole-message withholding. This is not a general DLP
system: arbitrary assistant text may still contain sensitive or private
content, so it makes no no-secret guarantee." Tool execution is additionally
moot in this gate specifically because `--no-tools` is set, but the assistant
*text* itself is not filtered beyond the redaction/withholding behavior just
quoted.

**Recommended default: accept**, on the basis that the gate is deliberately
scoped to a harmless, non-sensitive prompt (the spec's own "harmless-prompt
cap" framing) precisely to bound this exposure, and the alternative is that
the gate cannot run at all under the current attachment-only design (there is
no mechanism to run it without this mirroring).

**Owner override:** decline. If declined, do not run the gate; there is no
partial/redacted mode available for this decision under the current design.

## 2. Preflight checklist

Run these in order, immediately before the gate. Steps 1–4 can be (and were)
verified ahead of time while preparing this runbook; step 5 is the spec's own
read-only gate immediately before creating the runtime directory.

### 2.1 Lock absence — now true

The stale `~/.config/telepi/telepi.lock` (PID 73441, dead since 2026-07-30)
was re-verified dead and removed as part of this same task; see
`portfolio-backups/2026-08-09/telepi-lock-disposition/README.md` for full
evidence. Re-confirm immediately before the gate:

```bash
test -e ~/.config/telepi/telepi.lock && echo 'LOCK PRESENT — NO-GO' || echo 'LOCK ABSENT — ok'
```

Expected output: `LOCK ABSENT — ok`. If it now prints `LOCK PRESENT`, stop —
something (a real TelePi run, or another process) created a new lock since
this runbook was written, and the disposition above no longer describes
current state.

### 2.2 Version/typecheck verification — cite, do not re-run

Do not re-run `tsc`/`vitest` as part of this preflight; today's
compatibility report already supersedes re-verification within its stated
offline scope. Cite `docs/2026-08-09-pi-sdk-runtime-compatibility-report.md`:

- Extension source typecheck: **PASS**, 0 diagnostics against both 0.82.1
  and 0.84.1.
- Full application source typecheck: **PASS**, 0 diagnostics against both.
- Nested extension loader discovery: **PASS** under both versions
  (`test/remote/attachment-extension.test.ts`).
- Full offline Vitest suite: **483/483 PASS**, 38 files.
- Coverage gate: all four metrics above the enforced 85%/75%/85%/75%
  thresholds.
- Duplicate/stale-namespace scan: clean, exactly one resolved copy each of
  `pi-agent-core`/`pi-ai`/`pi-coding-agent`/`pi-tui`.
- Retain-and-qualify 0.82.1 recommendation: **accepted**, confidence high (see
  that report's "Retain-0.82.1 vs. migrate-0.84.1 recommendation" section).

If the working tree has changed since HEAD `95a8fdd` on
`feature/pi-sdk-upstream-reconcile`, this citation is stale and the report
must be re-run before proceeding — check with `git -C
/Users/constructzero/Code/personal-repos/TelePi-Remote-Control log -1
--oneline` and compare to `95a8fdd`.

### 2.3 Disposable target repository

The disposable workspace already exists and is clean as of this runbook:

```bash
git -C /Users/constructzero/Scratch/Pi-Remote-Control-Scratch status --porcelain
# expected: no output (clean)
git -C /Users/constructzero/Scratch/Pi-Remote-Control-Scratch log --oneline -1
# expected: b70565f Initialize TelePi scratch workspace
```

If it is ever missing, recreate it fresh (never reuse a workspace that has
seen prior gate activity without confirming it is still clean):

```bash
mkdir -p /Users/constructzero/Scratch/Pi-Remote-Control-Scratch
cd /Users/constructzero/Scratch/Pi-Remote-Control-Scratch
git init -b main
printf '%s\n' \
  '# Pi Remote Control Scratch Workspace' '' \
  'Disposable TelePi / Pi Remote Control test workspace for foreground spike experiments.' '' \
  'This directory is safe to inspect and edit during local testing. Do not store secrets here.' \
  > README.md
git add README.md
git commit -m 'Initialize TelePi scratch workspace'
```

### 2.4 Config file preparation

`TELEPI_CONFIG` is fixed at `/Users/constructzero/.config/telepi/config.env`
by the pre-gate spec. Verify existence and permissions **without printing
contents**:

```bash
stat -f '%N mode=%Lp size=%z' ~/.config/telepi/config.env
# expected: mode=600
```

Confirm no secret-bearing config has ever been committed anywhere in the
repo (checked while preparing this runbook — currently clean):

```bash
git -C /Users/constructzero/Code/personal-repos/TelePi-Remote-Control ls-files | grep -i 'config\.env'
# expected: no output
grep -n '^\.env' /Users/constructzero/Code/personal-repos/TelePi-Remote-Control/.gitignore
# expected: .env is ignored
```

Before the gate, the owner hand-edits `TELEGRAM_BOT_TOKEN` and
`TELEGRAM_ALLOWED_USER_IDS` (exactly one numeric ID) directly in that file —
see Decision 3. No agent reads or edits this file's contents.

### 2.5 Pre-gate doc's fail-closed conditions

This is the spec's own read-only preflight, reproduced verbatim, run
immediately before creating the runtime directory and starting either
foreground process. It prints only generic refusals — never config contents,
secrets, or full process arguments. **Any refusal is a no-go; do not remove,
recover, or overwrite a pre-existing lock, socket, runtime directory, or
service state** — that disposition path (if ever needed again) goes through
an explicit, evidenced action like Part 1 of this task, not an ad hoc fix
inside the gate.

```bash
set -eu
scratch=/Users/constructzero/Scratch/Pi-Remote-Control-Scratch
runtime=/private/tmp/telepi-remote-foreground-20260808
socket="$runtime/attachment-v1.sock"
lock="$HOME/.config/telepi/telepi.lock"

require_no_telepi_process() {
  if pgrep -f "$1" >/dev/null 2>&1; then
    printf '%s\n' 'NO-GO: a matching TelePi foreground process exists.' >&2
    exit 1
  else
    pgrep_status=$?
  fi
  if [ "$pgrep_status" -eq 1 ]; then
    return 0
  fi
  printf '%s\n' 'NO-GO: unable to verify TelePi foreground process state.' >&2
  exit 1
}

if launchctl print "gui/$(id -u)/com.telepi" >/dev/null 2>&1; then
  printf '%s\n' 'NO-GO: TelePi launchd service is loaded.' >&2
  exit 1
fi
require_no_telepi_process 'tsx.*src/index\.ts'
require_no_telepi_process 'node.*dist/index\.js'
require_no_telepi_process 'TelePi-Remote-Control/(src/index\.ts|dist/index\.js)'
if [ -e "$lock" ]; then
  printf '%s\n' 'NO-GO: a TelePi lock already exists.' >&2
  exit 1
fi
if [ -e "$runtime" ] || [ -e "$socket" ]; then
  printf '%s\n' 'NO-GO: the dedicated runtime path is already occupied.' >&2
  exit 1
fi
git -C "$scratch" diff --quiet
git -C "$scratch" diff --cached --quiet
test -z "$(git -C "$scratch" status --porcelain)" || {
  printf '%s\n' 'NO-GO: the disposable workspace is not clean.' >&2
  exit 1
}
```

**Verified while preparing this runbook (2026-08-09, after the Part 1 lock
disposition): this script printed no refusals and exited 0 — current state
is GO.** That result will need re-confirming again at actual gate time, since
machine state can change between now and then.

Only after this succeeds may the approved operator create exactly `$runtime`
with `mkdir -m 700 "$runtime"`. A no-go from this preflight is evidence, not
an invitation to repair existing state.

## 3. Exact run procedure

This section reproduces the pre-gate spec's commands exactly, with Decision
1's recommended provider/model substituted in as a **resolved example only**.
Replace `openai-codex` / `gpt-5.6-sol` with whatever the owner actually
approves if they override Decision 1. **None of this may run until the owner
has supplied all five decisions above and separately granted the bounded live
approval at execution time** — this runbook prepares the gate; it does not
grant it.

### 3.1 Terminal-side Pi process (root-verified transient invocation)

From the disposable workspace, after separate approval names the exact
provider/model:

```bash
cd /Users/constructzero/Scratch/Pi-Remote-Control-Scratch
TELEPI_REMOTE_RUNTIME_DIR=/private/tmp/telepi-remote-foreground-20260808 \
  /opt/homebrew/bin/pi \
  --no-extensions \
  --extension /Users/constructzero/Code/personal-repos/TelePi-Remote-Control/extensions/telepi-remote/index.ts \
  --no-tools \
  --provider openai-codex \
  --model gpt-5.6-sol
```

Before `/remote start`, visually inspect Pi's displayed provider/model and
confirm it is exactly the owner-approved pair (`openai-codex` /
`gpt-5.6-sol`, or the owner's override). If it differs, stop and clean up; do
not change Pi's model, provider, or config inside the gate.

In the Pi terminal, run `/remote start`. Read the pairing secret privately
from the terminal and enter it only in the authorized Telegram private chat —
never in a shell command, screenshot, log, or report.

### 3.2 Telegram-side TelePi process (secret-safe attachment-only)

In a second terminal, from the reviewed TelePi checkout, with dependencies
already installed (do not install anything):

```bash
cd /Users/constructzero/Code/personal-repos/TelePi-Remote-Control
env \
  -u TELEGRAM_BOT_TOKEN \
  -u TELEGRAM_ALLOWED_USER_IDS \
  -u TELEPI_WORKSPACE \
  -u PI_SESSION_PATH \
  -u TELEPI_SESSION_ROOTS \
  -u PI_MODEL \
  -u TOOL_VERBOSITY \
  -u TELEPI_PROMPT_INBOX_DIR \
  -u TELEPI_PROMPT_INBOX_INTERVAL_MS \
  -u OPENAI_API_KEY \
  -u TELEPI_REMOTE_ATTACHMENT_ONLY \
  -u TELEPI_REMOTE_RUNTIME_DIR \
  TELEPI_CONFIG=/Users/constructzero/.config/telepi/config.env \
  TELEPI_WORKSPACE=/Users/constructzero/Scratch/Pi-Remote-Control-Scratch \
  TELEPI_REMOTE_ATTACHMENT_ONLY=true \
  TELEPI_REMOTE_RUNTIME_DIR=/private/tmp/telepi-remote-foreground-20260808 \
  npm run dev
```

This command is foreground only; it neither installs nor enables a service.
`TELEPI_CONFIG` lets TelePi parse the config itself, keeping secrets out of
shell history and command arguments.

### 3.3 Ordered test matrix (8 steps)

Run in order. Any retry or transport error at any step is an immediate stop
per the pre-gate spec — do not continue to the next step, do not retry
in-gate.

| Step | Action | Observe | Abort criteria |
| --- | --- | --- | --- |
| 1 | Start the terminal bridge; attach the authorized private chat once. | Terminal remains the only Pi session owner; one attachment reports idle. | Any second owner/writer appears → stop. |
| 2 | Send the first harmless remote prompt while Pi is idle. | Intentional model turn 1; accepted as a follow-up; terminal/Telegram reflect the same turn, no new session. | Any retry or transport error → immediate stop. |
| 3 | While that turn is busy, send a second remote prompt, then one ordinary terminal text prompt. After the remote turn settles, send one harmless terminal prompt. | Second remote prompt gets the spike's busy refusal; terminal text is blocked with no second turn pending; the post-settlement terminal prompt is intentional model turn 2. | Any retry or transport error → immediate stop. |
| 4 | Send attachment `/abort` while a remote turn is pending. | Rejected as unsupported; no cancellation is claimed or attempted. | Any actual cancellation behavior, or ambiguity about whether it worked → stop (that would mean the spec's documented limitation is wrong). |
| 5 | Detach; at the terminal run `/remote start` to mint a fresh code; attach with that new code. | Bridge lifecycle changes only; Pi session identity and terminal usability persist. | Session identity changes, or terminal usability degrades → stop. |
| 6 | Observe naturally throughout — do not induce. | If the naturally observed marker correlation ever fails on its own. | **Immediate NO-GO if it happens.** Do not induce, reset, or bypass the fail-closed latch. |
| 7 | Stop the Telegram foreground process (`Ctrl-C`) and run `/remote stop`; exit Pi. | Foreground processes end; no service or session cleanup beyond normal Pi exit occurs. | Anything other than a clean, normal exit → investigate before cleanup. |
| 8 | Prove cleanup state before removing the runtime directory (see 3.4). | Foreground TelePi is gone; socket absent; lock (which was absent) remains absent; runtime empty and owner-only; scratch Git unchanged. | Any cleanup-verification check fails → do not `rmdir`; treat as an open incident, not a step to force past. |

Do not issue session/model/handoff commands while a remote dispatch is
pending. Do not test PDR, files/media/voice, callbacks, remote dialogs,
approvals, reconnect persistence, or any provider workflow beyond the
owner-approved ceiling from Decision 2.

**Overall abort criteria (from the spec's Go/No-Go section):** NO-GO applies
if correlation is ambiguous, a command path bypasses the containment,
terminal control degrades materially, any remote approval observer or
control appears, any extra session writer appears, or any secret could enter
evidence. A natural marker-correlation failure is an immediate NO-GO — do not
induce or reset it. A retry or transport error is not a GO result and ends
the gate within the owner-approved ceiling.

### 3.4 Cleanup + cleanup verification

Stop in this order: Telegram foreground process (`Ctrl-C`); terminal
`/remote stop`; normal Pi exit. Then prove cleanup without printing process
arguments:

```bash
set -eu
scratch=/Users/constructzero/Scratch/Pi-Remote-Control-Scratch
runtime=/private/tmp/telepi-remote-foreground-20260808
socket="$runtime/attachment-v1.sock"
lock="$HOME/.config/telepi/telepi.lock"

require_no_telepi_process() {
  if pgrep -f "$1" >/dev/null 2>&1; then
    printf '%s\n' 'CLEANUP FAILED: TelePi foreground process remains.' >&2
    exit 1
  else
    pgrep_status=$?
  fi
  if [ "$pgrep_status" -eq 1 ]; then
    return 0
  fi
  printf '%s\n' 'CLEANUP FAILED: unable to verify TelePi foreground process state.' >&2
  exit 1
}

require_no_telepi_process 'tsx.*src/index\.ts'
require_no_telepi_process 'node.*dist/index\.js'
require_no_telepi_process 'TelePi-Remote-Control/(src/index\.ts|dist/index\.js)'
test ! -e "$socket" || { printf '%s\n' 'CLEANUP FAILED: socket remains.' >&2; exit 1; }
test ! -e "$lock" || { printf '%s\n' 'CLEANUP FAILED: lock appeared.' >&2; exit 1; }
test "$(stat -f '%u' "$runtime")" = "$(id -u)"
test "$(stat -f '%Lp' "$runtime")" = 700
test -z "$(find "$runtime" -mindepth 1 -maxdepth 1 -print -quit)"
git -C "$scratch" diff --quiet
git -C "$scratch" diff --cached --quiet
test -z "$(git -C "$scratch" status --porcelain)"
rmdir "$runtime"
```

The preflight proved the lock absent, so a cleanup-time lock is a **failure**
rather than something to remove. The final `rmdir` is deliberately scoped to
exactly `/private/tmp/telepi-remote-foreground-20260808` and runs only after
every prior check passes. Do not alter any global Pi or TelePi configuration
during cleanup.

### 3.5 Evidence, redaction

The evidence record may contain only: date/time, reviewed commit, Pi
version, approved provider/model and cap, pass/fail per matrix row, redacted
lifecycle observations, and whether any failure was fail-closed. It must omit
config values, pairing secrets, Telegram identifiers, session file
paths/IDs, workspace content, assistant text, tool arguments/results,
credentials, and raw logs. Save a short, manually redacted Markdown result in
the planning repository after review — do not fold raw output into this
runbook or any other tracked file.

## 4. What this gate does NOT prove

Carried over directly from the pre-gate spec, so the result of a future GO
cannot be overclaimed:

- **Attachment-only envelope, nothing broader.** The gate exercises exactly
  the merged offline attachment spike (`2efc0b5` or a reviewed descendant) —
  one authorized Telegram chat attaching to a terminal-owned Pi process. It
  proves nothing about any other TelePi mode.
- **No tools.** `--no-tools` disables built-in and extension/custom agent
  tools for the entire gate; the prompt matrix is deliberately limited to
  harmless correlation and ownership behavior. No agent tool execution is
  available in this Pi process during the gate.
- **No other extensions.** `--no-extensions` plus an explicit `--extension`
  path limits the run to the one reviewed attachment extension; other
  discovered extensions, including any orchestration or PDR extensions, are
  absent. **This gate does not test orchestration/PDR capability
  integration.**
- **Not a synchronized Remote v1 claim.** A GO result "does not itself
  authorize Remote v1 implementation; the Pi seam still needs an accepted
  API design and offline tests." The pre-gate spec's own ranked decision #1
  is that Remote v1 still requires "a minimal Pi public dispatch /
  ownership-lease seam" that does not exist yet — this gate does not build,
  simulate, or substitute for that seam. It only "establishes whether the
  terminal-owned attachment topology is acceptable in ordinary use."
- **No remote abort.** Attachment `/abort` is tested only as unsupported (matrix
  step 4); "a correlated remote abort awaits the future Pi lease seam."
- **No remote approvals.** "This gate has no remote approval representation:
  terminal-only interaction remains outside the bridge." Any remote approval
  observer or control appearing during the gate is itself a NO-GO condition,
  not a feature being validated.
- **No reconnect persistence, files/media/voice, callbacks, or remote
  dialogs.** Explicitly out of scope for this matrix.
- **No entitlement proof.** Catalog presence of the approved model (Decision
  1) is not the same as confirmed account entitlement to use it — see the
  compatibility report's "What this does not prove."
- **Bounded evidence only.** The gate produces pass/fail-per-row evidence
  within an owner-approved attempt/spend ceiling — it is not a load test,
  soak test, or general reliability claim.

## 5. Flags: stale or worth clarifying after today's retain-0.82.1 closure

Nothing in the pre-gate spec is factually wrong after today's decision, but
two things are worth the owner's explicit awareness rather than a silent
runbook fix:

1. **The runtime directory name is date-stamped `20260808`, one day behind
   today.** `/private/tmp/telepi-remote-foreground-20260808` is not a
   generated/computed path — it is a literal value the pre-gate spec commits
   to as part of what "explicit approval names." This runbook preserves that
   exact literal path rather than silently updating it to today's date,
   since the path itself was part of the already-approved plan, not one of
   the five open decisions. If the owner wants a freshly dated path, that is
   a small explicit edit to the pre-gate spec and this runbook together, not
   something to change unilaterally here.
2. **Two different Pi versions are intentionally in play in the same gate,
   and the "retain 0.82.1" framing could be misread as contradicting that.**
   The terminal-side process in Section 3.1 launches the **host** Pi CLI at
   `/opt/homebrew/bin/pi`, which today's report confirms resolves to
   `pi-coding-agent` **0.84.1** — not TelePi's pinned 0.82.1. TelePi's own
   process in Section 3.2 (`npm run dev`) uses the repo's locked **0.82.1**
   family. This is not new or broken: the merged spike already worked this
   way, and today's report's entire point is that the extension typechecks
   and loads identically under both versions, and the two models at the
   center of the July 30 incident are byte-identical in both catalogs. The
   "retain-and-qualify 0.82.1" decision is specifically about *TelePi's own
   embedded SDK dependency*, not about which Pi binary the terminal side
   uses — the terminal side has never been in TelePi's control. Flagging
   this so the owner isn't surprised mid-gate to see two different version
   strings if they check both processes' `/status`.

No other content in the pre-gate spec appears stale, contradicted, or in
need of correction by today's compatibility report or the retain-0.82.1
decision.
