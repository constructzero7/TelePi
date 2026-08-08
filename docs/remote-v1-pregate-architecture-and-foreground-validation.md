# Synchronized Remote Control v1 — pre-gate architecture and foreground validation

**Status:** documentation and offline evidence only (2026-08-08). This record
does not authorize a live run, installation, a service, provider use, or any
credential access.

The merged offline attachment spike is at `2efc0b5`. It proves that an
attachment-only Telegram process can attach to the terminal-owned Pi process
without creating another Pi session owner or session-file writer. It does not
yet prove usable Remote Control. This document fixes the next decision gate
and the smallest safe path if that gate passes.

## Verified Pi API audit

The prior attachment handoff separately records explicit TypeScript typechecks
against TelePi's pinned Pi 0.82.1 and the host Pi 0.84.1, plus actual nested
extension loader discovery under both versions. The committed extension test is
the loader-discovery test; it is not itself a dual-version typecheck. The
source/type audit for those versions establishes the following facts:

| Surface | 0.82.1 / 0.84.1 finding | Consequence |
| --- | --- | --- |
| `ExtensionAPI.sendUserMessage()` | Returns `void`; it accepts only content and `deliverAs: "steer" | "followUp"`. | It supplies no accepted request, turn, or completion identity. |
| Lifecycle events | `message_start`, `agent_start`, and `agent_settled` are observable, but do not carry the dispatch identity returned from `sendUserMessage()`, because none is returned. | The next event or next settlement cannot truthfully be attributed to a particular remote prompt. |
| Input interception | The extension `input` hook can block/continue prompt input. | It can contain ordinary text, but it is not a complete command-ownership boundary. |
| Registered/core commands | Pi resolves registered/core commands before the extension `input` hook. | Session/model/handoff command paths can bypass the spike's input latch. |
| Abort | The underlying session exposes broad `abort()` behavior, not a remote-request-scoped extension handle. | A remote `/abort` cannot safely target only its own turn. |
| Approval UI | Extensions can use terminal `ctx.ui` interaction, but no remote-safe, correlated approval lifecycle is exposed for this bridge. | This gate stays terminal-only and has no remote approval observer or control. |

The current marker-plus-latch design is therefore correctly fail-closed but is
not reliable request completion correlation. It must not be extended with
timers, ordering guesses, marker variants, or a second session writer.

## Ranked decision

1. **Required for Remote v1: add or adopt a minimal Pi public dispatch / ownership-lease seam.** It is the only option that can correlate dispatch, settlement, cancellation, and all competing input before command execution.
2. **Foreground gate the existing spike before investing in that seam.** The gate establishes whether the terminal-owned attachment topology is acceptable in ordinary use and records the actual behavior of the supported Pi build.
3. **Do not expand the marker containment.** It remains a valid safety fallback for the spike, but cannot become a reliable v1 substrate.
4. **Do not make TelePi a competing Pi runtime.** Direct Pi SDK ownership, session resume/switch, or session-file writes would violate the product boundary.

## Smallest required Pi seam

Remote v1 needs one public, versioned extension-facing operation that owns an
input lease before command dispatch, rather than a collection of special
hooks. The precise API name is for Pi maintainers, but its minimum contract is
not optional:

```ts
type DispatchAdmission =
  | { requestId: string; state: "queued" | "admitted" }
  | { requestId: string; state: "rejected"; reason: string };

// Atomically admits the request through the same arbitration point used by
// terminal prompts, registered commands, and extension-originated input.
dispatchWithLease(input, { requestId, origin: "telepi-remote", deliverAs })
  => Promise<DispatchAdmission>;

// A later turn_started record supplies Pi's stable turnId for this requestId.
// Abort accepts a queued requestId, or that requestId plus its started turnId.
abortLease({ requestId, turnId? }) => Promise<void>;

// Correlated turn_started and settlement records include requestId and turnId.
```

Admission deliberately does **not** promise a `turnId`: an admitted or queued
request can become a turn only later. Queueing is permitted only when the
admission result explicitly says `queued`; hidden queueing, retrying, or
conversion of a rejected request is forbidden.

Required invariants:

- admission is atomic with respect to every input and command path;
- a request/lease is not released by an unrelated terminal turn or event;
- aborting a queued request or started turn cannot affect a different terminal
  or extension turn;
- terminal input remains authoritative;
- a rejected, expired, aborted, or settled request is terminally observable;
- queueing is explicit in admission state and no retry semantics are hidden.

The smallest TelePi follow-on is then a pure remote-turn state reducer plus a
thin adapter to this seam. It serializes one remote request and supports a
bounded reconnect snapshot. This gate has no remote approval representation:
terminal-only interaction remains outside the bridge. A future opaque
`terminal_waiting` state, with no dialog payload or response path, is a
separate design decision. TelePi must forward orchestration's compact status as an opaque,
read-only payload (or use an orchestration-owned remote-safe adapter); it must
not build another model/mission/health dashboard.

### Required Pi and TelePi tests

Pi's seam must test:

- two concurrent submission attempts, including terminal text, a registered
  command, and extension input, admit exactly one lease at a time;
- correlation survives busy follow-up and does not confuse an unrelated
  `agent_start` or `agent_settled` with the leased turn;
- queued-request and started-turn abort cannot affect an adjacent terminal
  turn; and
- command dispatch is covered before it can mutate session/model/handoff
  state.

TelePi's offline tests must then prove:

- strict versioned protocol records carry `requestId` from admission and add
  `turnId` only at correlated `turn_started`, through terminal settlement;
- detach/socket loss retains an active correlated lease but never creates a
  session; explicit detach suppresses reconnect;
- a bounded in-memory resume credential returns one current-state snapshot,
  never event replay; stale/foreign resume fails closed;
- remote abort reaches only the matching queued request or started lease and is reported as
  `abort_requested` until Pi confirms it;
- no approval event, dialog payload, callback, or response route is added to
  the attachment bridge; and
- compact orchestration status is forwarded without TelePi field parsing or
  recomputation.

## One-off foreground validation envelope

This envelope is a separately approved test plan, not an instruction to run
now. It uses only the disposable workspace
`/Users/constructzero/Scratch/Pi-Remote-Control-Scratch`, the already-existing
external config path `/Users/constructzero/.config/telepi/config.env`, and the
ephemeral runtime directory `/private/tmp/telepi-remote-foreground-20260808`.
Only paths and modes are recorded here; configuration values, pairing code,
Telegram identifiers, transcript content, and provider material must never be
put in a command history, Git record, or evidence artifact.

### Preconditions and guardrails

- Explicit approval names this exact workspace, config path, bot identity and
  allowlisted owner, timing, and the acceptance of the documented non-DLP
  assistant-text limitation. This gate has at most two intentional model turns:
  one idle remote prompt and one post-settlement terminal prompt. Those prompts
  necessarily invoke the configured model provider even with `--no-tools`, so
  approval must also name the exact provider/model and a conservative total
  provider-attempt and/or spend ceiling inclusive of any automatic retries.
  Automatic retry behavior is not proven disabled. This is an operator gate,
  not a technically enforced budget: any retry or transport error is an
  immediate stop, not an in-gate retry.
- The working tree is at an identified commit containing `2efc0b5` or a
  reviewed descendant; no extension is copied, linked, installed, or added to
  Pi settings.
- The config file is used by path only and remains owner-readable (`0600`);
  it is never printed, sourced, copied, or edited.
- No launchd/systemd unit, installer, package install, PDR command, or normal
  TelePi mode is started. The only provider use is the separately approved,
  bounded harmless-prompt cap above.
- Create the runtime directory only immediately before the approved run with
  owner-only mode `0700`; the bridge itself creates its owner-only socket.

### Read-only preflight and no-go

Run this check before creating the runtime directory or starting either
foreground process. It prints only a generic refusal and never prints config
contents, secrets, or full process arguments. Any refusal is a no-go; do not
remove, recover, or overwrite a pre-existing lock, socket, runtime directory,
or service state.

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

Only after this succeeds may the approved operator create exactly `$runtime`
with `mkdir -m 700 "$runtime"`. A no-go from this preflight is evidence, not
an invitation to repair existing state.

### Root-verified transient terminal invocation

From the disposable workspace, the terminal owner uses this **non-executable
template only** after separate approval names the exact provider/model. Do not
run it with the angle-bracket placeholders still present:

```bash
cd /Users/constructzero/Scratch/Pi-Remote-Control-Scratch
TELEPI_REMOTE_RUNTIME_DIR=/private/tmp/telepi-remote-foreground-20260808 \
  /opt/homebrew/bin/pi \
  --no-extensions \
  --extension /Users/constructzero/Code/personal-repos/TelePi-Remote-Control/extensions/telepi-remote/index.ts \
  --no-tools \
  --provider <approved-provider> \
  --model <approved-model>
```

Pi's public `--no-extensions` disables discovery only; its explicit
`--extension` path still loads the named source extension. This is the
preferred first gate because it limits the run to the reviewed attachment
extension and avoids undisclosed globally/project-discovered input transformers.
`--no-tools` disables built-in and extension/custom agent tools, so the prompt
matrix is deliberately limited to harmless correlation and ownership behavior.
Together, these flags mean other discovered extensions, including any
orchestration or PDR extensions, are absent and no agent tool execution is
available in this Pi process. This gate therefore does **not** test
orchestration/PDR capability integration. Do **not** remove
`--no-extensions` in the same gate: that would be a separate, approved
compatibility test with an explicit inventory of the additional trusted
extensions and changed risks. Likewise, do not remove `--no-tools` without a
separate test scope and execution authority.

The local public-help inspection confirms that explicit `--extension` remains
active with `--no-extensions`. An attempted `pi --help` also encountered an
`EPERM` settings-lock write under the sandbox, so this record does not claim a
completely side-effect-free Pi loader execution or a completed live session.

In the Pi terminal, use `/remote start`; read the pairing secret privately
from the terminal and enter it only in the authorized Telegram private chat.
Do not paste it into a shell command, screenshot, log, or report.

Before `/remote start`, visually inspect Pi's displayed provider/model (or its
read-only model/status UI) and confirm it is exactly the owner-approved pair.
If it differs, stop and clean up; do not change Pi's model, provider, or config
inside this gate. The template and all live commands remain non-authoritative
until the owner supplies those exact values and grants the bounded live
approval.

### Secret-safe attachment-only Telegram foreground command

In a second terminal from the reviewed TelePi checkout (with its already
present dependencies; do not install anything), run:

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

The `env -u` envelope prevents inherited TelePi variables from selecting an
old session, workspace, prompt inbox, model, token, or normal mode before the
explicit attachment-only values are set. It intentionally does not clear
generic provider-authentication variables beyond `OPENAI_API_KEY`; the
separately approved exact provider/model may need its normal authenticated
route. `TELEPI_CONFIG` lets TelePi parse the specified config itself; it avoids
shell sourcing and keeps every secret out of command arguments and terminal
output. Attachment-only mode must reject a config with anything other than
exactly one allowed numeric user before contacting Telegram. This command is
foreground only: it neither installs nor enables a service.

### Ordered test matrix

| Step | Test | Required observation |
| --- | --- | --- |
| 1 | Start the terminal bridge; attach the authorized private chat once. | Terminal remains the only Pi session owner; one attachment reports idle. |
| 2 | Send the first harmless remote prompt while Pi is idle. | It is intentional model turn 1, is accepted as a follow-up, and terminal/Telegram reflect the same turn without a new session. Any retry or transport error is immediate stop. |
| 3 | While that turn is busy, send a second remote prompt, then one ordinary terminal text prompt. After the remote turn settles, send one harmless terminal prompt. | The second remote prompt receives the spike's busy refusal; terminal text is blocked with no second turn pending; the post-settlement terminal prompt is intentional model turn 2. Any retry or transport error is immediate stop. |
| 4 | Send attachment `/abort` while a remote turn is pending. | It is rejected as unsupported; no cancellation is claimed or attempted in this gate. |
| 5 | Detach; at the terminal run `/remote start` to mint a fresh code; then attach with that new code. | Bridge lifecycle changes only; Pi session identity and terminal usability persist. |
| 6 | If the naturally observed marker correlation fails, terminate the gate immediately. | Immediate NO-GO; do not induce, reset, or bypass the fail-closed latch. |
| 7 | Stop the Telegram foreground process and run `/remote stop`; exit Pi. | Foreground processes end and no service or session cleanup beyond normal Pi exit occurs. |
| 8 | Prove cleanup state before removing the runtime directory. | Foreground TelePi is gone; socket is absent; a lock that was absent remains absent; runtime is empty and owner-only; scratch Git remains unchanged. |

Do not issue session/model/handoff commands while a remote dispatch is pending;
the spike documents that those command paths precede its input hook. Do not
test PDR, files/media/voice, callbacks, remote dialogs, approvals (which are
deliberately terminal-only and unobserved), reconnect persistence, or any
provider workflow beyond the owner-approved total provider-attempt and/or
spend ceiling, which includes unproven automatic retries. The existing
attachment `/abort` is deliberately tested only as unsupported; a
correlated remote abort awaits the future Pi lease seam.

### Evidence, redaction, and cleanup

The evidence record may contain only: date/time, reviewed commit, Pi version,
approved provider/model and cap, pass/fail per matrix row, redacted lifecycle
observations, and whether any failure was fail-closed. It must omit config values, pairing secrets, Telegram
identifiers, session file paths/IDs, workspace content, assistant text, tool
arguments/results, credentials, and raw logs. Prefer a short manually
redacted Markdown result saved in the planning repository after review.

Stop in this order: Telegram foreground process with `Ctrl-C`; terminal
`/remote stop`; normal Pi exit; then prove cleanup without printing process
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

The preflight proved the lock absent, so a cleanup lock is a failure rather
than something to remove. The final `rmdir` is deliberately scoped to exactly
`/private/tmp/telepi-remote-foreground-20260808` and runs only after the
foreground process is gone, the socket is absent, the runtime is empty and
owner-only, and the scratch Git worktree is unchanged. Do not alter any global
Pi or TelePi configuration during cleanup.

## Go / no-go

**GO** requires every matrix row to preserve terminal ownership, avoid a
second session writer, keep PDR unavailable remotely, and demonstrate that the
marker containment is usable enough to justify a real Pi lease API. It does
not itself authorize Remote v1 implementation; the Pi seam still needs an
accepted API design and offline tests. A retry or transport error is not a GO
result and ends the gate within the owner-approved total-attempt/spend ceiling.

**NO-GO** applies if correlation is ambiguous, a command path bypasses the
containment, terminal control degrades materially, any remote approval observer
or control appears, any extra session writer appears, or any secret could
enter evidence. A natural marker-correlation failure is an immediate NO-GO;
do not induce or reset it. Stop, preserve only redacted observations, and do not expand
the attachment feature. A NO-GO does not license a workaround heuristic.

## Authority boundary

This file is a durable technical and operational record only. It grants no
authority to run the commands above; connect to Telegram; read, print, change,
or copy the config; make a provider call or spend; create a service;
install/link the extension; invoke PDR; push a branch; or deploy anything.
Each live action, including the exact provider/model and conservative cap,
remains separately owner-approved at execution time.
