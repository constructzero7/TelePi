# Synchronized Remote Control v1 — pre-gate architecture and foreground validation

**Status:** documentation and offline evidence only (2026-08-08).  This record
does not authorize a live run, installation, a service, provider use, or any
credential access.

The merged offline attachment spike is at `2efc0b5`.  It proves that an
attachment-only Telegram process can attach to the terminal-owned Pi process
without creating another Pi session owner or session-file writer.  It does not
yet prove usable Remote Control.  This document fixes the next decision gate
and the smallest safe path if that gate passes.

## Verified Pi API audit

The original attachment implementation explicitly typechecked and discovered
its nested extension under TelePi's pinned Pi 0.82.1 and the host Pi 0.84.1.
The source/type audit for those versions establishes the following facts:

| Surface | 0.82.1 / 0.84.1 finding | Consequence |
| --- | --- | --- |
| `ExtensionAPI.sendUserMessage()` | Returns `void`; it accepts only content and `deliverAs: "steer" | "followUp"`. | It supplies no accepted request, turn, or completion identity. |
| Lifecycle events | `message_start`, `agent_start`, and `agent_settled` are observable, but do not carry the dispatch identity returned from `sendUserMessage()`, because none is returned. | The next event or next settlement cannot truthfully be attributed to a particular remote prompt. |
| Input interception | The extension `input` hook can block/continue prompt input. | It can contain ordinary text, but it is not a complete command-ownership boundary. |
| Registered/core commands | Pi resolves registered/core commands before the extension `input` hook. | Session/model/handoff command paths can bypass the spike's input latch. |
| Abort | The underlying session exposes broad `abort()` behavior, not a remote-request-scoped extension handle. | A remote `/abort` cannot safely target only its own turn. |
| Approval UI | Extensions can use terminal `ctx.ui` interaction, but no remote-safe, correlated approval lifecycle is exposed for this bridge. | Remote approval controls are not safe or in scope. |

The current marker-plus-latch design is therefore correctly fail-closed but is
not reliable request completion correlation.  It must not be extended with
timers, ordering guesses, marker variants, or a second session writer.

## Ranked decision

1. **Required for Remote v1: add or adopt a minimal Pi public dispatch / ownership-lease seam.** It is the only option that can correlate dispatch, settlement, cancellation, and all competing input before command execution.
2. **Foreground gate the existing spike before investing in that seam.** The gate establishes whether the terminal-owned attachment topology is acceptable in ordinary use and records the actual behavior of the supported Pi build.
3. **Do not expand the marker containment.** It remains a valid safety fallback for the spike, but cannot become a reliable v1 substrate.
4. **Do not make TelePi a competing Pi runtime.** Direct Pi SDK ownership, session resume/switch, or session-file writes would violate the product boundary.

## Smallest required Pi seam

Remote v1 needs one public, versioned extension-facing operation that owns an
input lease before command dispatch, rather than a collection of special
hooks.  The precise API name is for Pi maintainers, but its minimum contract
is not optional:

```ts
type DispatchLease = {
  requestId: string;       // caller-provided opaque ID, unique in this session
  turnId: string;          // Pi-assigned stable identity for the actual turn
  abort(): Promise<void>;  // affects only this still-active turn
};

// Atomically admits the request through the same arbitration point used by
// terminal prompts, registered commands, and extension-originated input.
dispatchWithLease(input, { requestId, origin: "telepi-remote", deliverAs })
  => Promise<DispatchLease>;

// Correlated lifecycle records include requestId and turnId.
// Settlement includes a terminal reason; approval-needed/resolved events are
// observable but remain terminal-authoritative by default.
```

Required invariants:

- admission is atomic with respect to every input and command path;
- a lease is not released by an unrelated terminal turn or event;
- `abort()` cannot cancel a different terminal or extension turn;
- terminal input and terminal approval remain authoritative;
- a rejected, expired, aborted, or settled lease is terminally observable;
- the API offers no implicit queueing or hidden retry semantics.

The smallest TelePi follow-on is then a pure remote-turn state reducer plus a
thin adapter to this seam.  It serializes one remote request, represents a
terminal approval as a redacted notice only, and supports a bounded reconnect
snapshot.  TelePi must forward orchestration's compact status as an opaque,
read-only payload (or use an orchestration-owned remote-safe adapter); it must
not build another model/mission/health dashboard.

### Required Pi and TelePi tests

Pi's seam must test:

- two concurrent submission attempts, including terminal text, a registered
  command, and extension input, admit exactly one lease at a time;
- correlation survives busy follow-up and does not confuse an unrelated
  `agent_start` or `agent_settled` with the leased turn;
- request-scoped abort cannot affect an adjacent terminal turn;
- terminal approval is observable without delegating approval authority; and
- command dispatch is covered before it can mutate session/model/handoff
  state.

TelePi's offline tests must then prove:

- strict versioned protocol records carry `requestId` and `turnId` from
  accepted dispatch through terminal settlement;
- detach/socket loss retains an active correlated lease but never creates a
  session; explicit detach suppresses reconnect;
- a bounded in-memory resume credential returns one current-state snapshot,
  never event replay; stale/foreign resume fails closed;
- remote abort reaches only the matching lease and is reported as
  `abort_requested` until Pi confirms it;
- approvals only notify Telegram to resolve at the terminal; no callback or
  response payload authorizes remote approval; and
- compact orchestration status is forwarded without TelePi field parsing or
  recomputation.

## One-off foreground validation envelope

This envelope is a separately approved test plan, not an instruction to run
now.  It uses only the disposable workspace
`/Users/constructzero/Scratch/Pi-Remote-Control-Scratch`, the already-existing
external config path `/Users/constructzero/.config/telepi/config.env`, and the
ephemeral runtime directory `/private/tmp/telepi-remote-foreground-20260808`.
Only paths and modes are recorded here; configuration values, pairing code,
Telegram identifiers, transcript content, and provider material must never be
put in a command history, Git record, or evidence artifact.

### Preconditions and guardrails

- Explicit approval names this exact workspace, config path, bot identity and
  allowlisted owner, timing, and the acceptance of the documented non-DLP
  assistant-text limitation.
- The working tree is at an identified commit containing `2efc0b5` or a
  reviewed descendant; no extension is copied, linked, installed, or added to
  Pi settings.
- The config file is used by path only and remains owner-readable (`0600`);
  it is never printed, sourced, copied, or edited.
- No launchd/systemd unit, installer, package install, provider/PDR command,
  or normal TelePi mode is started.
- Create the runtime directory only immediately before the approved run with
  owner-only mode `0700`; the bridge itself creates its owner-only socket.

### Root-verified transient terminal invocation

From the disposable workspace, the terminal owner starts Pi with the public
explicit-extension flag and no executable Pi tools:

```bash
cd /Users/constructzero/Scratch/Pi-Remote-Control-Scratch
TELEPI_REMOTE_RUNTIME_DIR=/private/tmp/telepi-remote-foreground-20260808 \
  /opt/homebrew/bin/pi \
  --no-extensions \
  --extension /Users/constructzero/Code/personal-repos/TelePi-Remote-Control/extensions/telepi-remote/index.ts \
  --no-tools
```

Pi's public `--no-extensions` disables discovery only; its explicit
`--extension` path still loads the named source extension.  This is the
preferred first gate because it limits the run to the reviewed attachment
extension and avoids undisclosed globally/project-discovered input transformers.
`--no-tools` disables built-in and extension/custom agent tools, so the prompt
matrix is deliberately limited to harmless correlation and ownership behavior.
Together, these flags mean other discovered extensions, including any
orchestration or PDR extensions, are absent and no agent tool execution is
available in this Pi process.  This gate therefore does **not** test
orchestration/PDR capability integration.  Do **not** remove
`--no-extensions` in the same gate: that would be a separate, approved
compatibility test with an explicit inventory of the additional trusted
extensions and changed risks.  Likewise, do not remove `--no-tools` without a
separate test scope and execution authority.

The local public-help inspection confirms that explicit `--extension` remains
active with `--no-extensions`.  An attempted `pi --help` also encountered an
`EPERM` settings-lock write under the sandbox, so this record does not claim a
completely side-effect-free Pi loader execution or a completed live session.

In the Pi terminal, use `/remote start`; read the pairing secret privately
from the terminal and enter it only in the authorized Telegram private chat.
Do not paste it into a shell command, screenshot, log, or report.

### Secret-safe attachment-only Telegram foreground command

In a second terminal from the reviewed TelePi checkout (with its already
present dependencies; do not install anything), run:

```bash
cd /Users/constructzero/Code/personal-repos/TelePi-Remote-Control
TELEPI_CONFIG=/Users/constructzero/.config/telepi/config.env \
TELEPI_REMOTE_ATTACHMENT_ONLY=true \
TELEPI_REMOTE_RUNTIME_DIR=/private/tmp/telepi-remote-foreground-20260808 \
  npm run dev
```

`TELEPI_CONFIG` lets TelePi parse the specified config itself; it avoids shell
sourcing and keeps every secret out of command arguments and terminal output.
Attachment-only mode must reject a config with anything other than exactly one
allowed numeric user before contacting Telegram.  This command is foreground
only: it neither installs nor enables a service.

### Ordered test matrix

| Step | Test | Required observation |
| --- | --- | --- |
| 1 | Start the terminal bridge; attach the authorized private chat once. | Terminal remains the only Pi session owner; one attachment reports idle. |
| 2 | Send one harmless remote prompt while Pi is idle. | It is accepted as a follow-up and terminal/Telegram reflect the same turn without a new session. |
| 3 | While busy, send one remote follow-up and attempt one terminal text input. | Remote admission is serialized; terminal behavior is visible and no hidden second dispatch occurs. |
| 4 | At a terminal approval/question boundary, observe from Telegram. | Terminal remains the sole resolver; remote controls do not approve or disclose sensitive content. |
| 5 | Detach, then attach again with a new terminal-issued pairing code. | Bridge lifecycle changes only; Pi session identity and terminal usability persist. |
| 6 | Exercise the documented marker-correlated settlement and deliberately inspect the fail-closed recovery path. | Record whether normal use is acceptable; do not attempt to bypass a closed latch. |
| 7 | Stop the Telegram foreground process and run `/remote stop`; exit Pi. | Socket/runtime resources are removed; no service or session cleanup beyond normal Pi exit. |

Do not issue session/model/handoff commands while a remote dispatch is pending;
the spike documents that those command paths precede its input hook.  Do not
test PDR, files/media/voice, callbacks, remote dialogs, remote approvals,
remote abort, reconnect persistence, or any provider-spend workflow in this
gate.

### Evidence, redaction, and cleanup

The evidence record may contain only: date/time, reviewed commit, Pi version,
pass/fail per matrix row, redacted lifecycle observations, and whether any
failure was fail-closed.  It must omit config values, pairing secrets, Telegram
identifiers, session file paths/IDs, workspace content, assistant text, tool
arguments/results, credentials, and raw logs.  Prefer a short manually
redacted Markdown result saved in the planning repository after review.

Stop in this order: Telegram foreground process with `Ctrl-C`; terminal
`/remote stop`; normal Pi exit; then remove only the exact ephemeral runtime
directory `/private/tmp/telepi-remote-foreground-20260808` after confirming it
contains only this gate's owner-created socket/runtime remnants.  Do not alter
any global Pi or TelePi configuration during cleanup.

## Go / no-go

**GO** requires every matrix row to preserve terminal ownership, avoid a
second session writer, keep PDR unavailable remotely, and demonstrate that the
marker containment is usable enough to justify a real Pi lease API.  It does
not itself authorize Remote v1 implementation; the Pi seam still needs an
accepted API design and offline tests.

**NO-GO** applies if correlation is ambiguous, a command path bypasses the
containment, terminal control degrades materially, an approval is exposed or
actionable remotely, any extra session writer appears, or any secret could
enter evidence.  Stop, preserve only redacted observations, and do not expand
the attachment feature.  A NO-GO does not license a workaround heuristic.

## Authority boundary

This file is a durable technical and operational record only.  It grants no
authority to run the commands above; connect to Telegram; read, print, change,
or copy the config; use provider credentials; create a service; install/link
the extension; spend funds; invoke PDR; push a branch; or deploy anything.
Each live action remains separately owner-approved at execution time.
