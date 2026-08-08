# Offline synchronized attachment spike

This is a deliberately narrow, local-only implementation of synchronized Remote Control. The terminal Pi process remains the session owner; a separately started attachment-only Telegram bot can attach to that existing process through an owner-only Unix socket.

The next proposed v1 gate, verified Pi API limitation, and one-off foreground-validation envelope are recorded in [Synchronized Remote Control v1 — pre-gate architecture and foreground validation](remote-v1-pregate-architecture-and-foreground-validation.md). That record is documentation only; this spike remains offline until separate live approval.

## Explicit mode boundary

Start the Telegram side only with `TELEPI_REMOTE_ATTACHMENT_ONLY=true`. That mode requires exactly one `TELEGRAM_ALLOWED_USER_IDS` value. TelePi does **not** construct a `PiSessionRegistry`, a Pi session, prompt inbox, extension-dialog adapter, media/voice handler, callback surface, or normal session-management bot. It exposes only `/attach <secret>`, `/detach`, `/status`, and ordinary text prompts.

The terminal Pi extension is the nested `extensions/telepi-remote/` directory (`index.ts` plus its private `protocol.ts`). Pi's one-level extension discovery loads its `index.ts` entrypoint rather than attempting to load the helper as a second extension. A source-based Pi extension load therefore links/copies the directory intact; no installer changes or live setup are included here. It exposes `/remote start|stop|status`; `/remote start` creates a `0700` runtime directory, a `0600` Unix socket, and a memory-only one-use pairing secret that expires after ten minutes. It fails closed if the socket path already exists and does not unlink a socket it cannot prove it owns. Both processes use the same optional absolute `TELEPI_REMOTE_RUNTIME_DIR`; otherwise they use the host temporary-directory default.

## Attachment v1 limits

- One authorized Telegram chat and one terminal session at a time.
- Remote text uses one explicit admission latch and is always sent as Pi `followUp`; an `accepted` response means only that Pi accepted the dispatch call, not that a turn started or completed. Remote steering is unavailable.
- Pi 0.82/0.84 exposes no reliable request-completion correlation. Each remote prompt includes a non-secret origin marker and the bridge releases its admission/PDR gate only when a matching user `message_start` is observed and a later `agent_settled` arrives. If the marker is transformed/removed or dispatch preflight fails, the bridge remains intentionally fail-closed until terminal session shutdown/reload; `/remote stop` and `/remote start` do not reset this condition. While pending, normal prompts and extension-originated user input are blocked to avoid ambiguity. Core/registered command dispatch happens before Pi's input hook and is outside this enforcement boundary, so the terminal owner must not issue session, model, or handoff commands while remote dispatch is pending.
- The bridge mirrors best-effort assistant text, tool names/lifecycle, settled state, and attachment status. It never sends tool arguments, tool results, or stacks; paths are redacted, and known sensitive markers cause whole-message withholding. This is not a general DLP system: arbitrary assistant text may still contain sensitive or private content, so it makes no no-secret guarantee.
- Slash commands, session/model/tree changes, handoff, files, media, voice, callbacks, extension dialogs, approvals, and `pdr_run` are unavailable remotely. While attached, both textual `pdr_run` input and Pi's global `tool_call` for `pdr_run` are blocked.
- The JSONL protocol is closed and versioned. Invalid, oversized, control-character-containing (including escaped tabs, newlines, and carriage returns), unknown-field, or wrong-version records are rejected. There is no event replay: after authentication the client receives current attachment state and future events only. Telegram notices are serialized to preserve received event order under delivery latency.
- Detach, socket loss, and attachment-bot shutdown only close the bridge. They never create, switch, reopen, or persist a Pi session.

## Authority

This is offline implementation and test coverage only. It does not authorize installing the extension, starting a Telegram bot, contacting Telegram, using provider credentials, or running a live attachment validation. Telegram access remains separately gated by the configured allowlist; no claim here authorizes live Telegram use. Those remain separately approved steps. The separate documentation-only gate record does not change that authority boundary.
