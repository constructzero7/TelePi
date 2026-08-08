# Offline synchronized attachment spike

This is a deliberately narrow, local-only implementation of synchronized Remote Control. The terminal Pi process remains the session owner; a separately started attachment-only Telegram bot can attach to that existing process through an owner-only Unix socket.

## Explicit mode boundary

Start the Telegram side only with `TELEPI_REMOTE_ATTACHMENT_ONLY=true`. In that mode TelePi does **not** construct a `PiSessionRegistry`, a Pi session, prompt inbox, extension-dialog adapter, media/voice handler, callback surface, or normal session-management bot. It exposes only `/attach <secret>`, `/detach`, `/status`, and ordinary text prompts.

The terminal Pi extension is `extensions/telepi-remote.ts`. It exposes `/remote start|stop|status`; `/remote start` creates a `0700` runtime directory, a `0600` Unix socket, and a memory-only one-use pairing secret that expires after ten minutes. Both processes use the same optional absolute `TELEPI_REMOTE_RUNTIME_DIR`; otherwise they use the host temporary-directory default.

## Attachment v0 limits

- One authorized Telegram chat and one terminal session at a time.
- Remote text is serialized. While the terminal session is busy, exactly one remote follow-up may be queued; remote steering is unavailable.
- The bridge mirrors sanitized assistant text, tool names/lifecycle, settled state, and attachment status. It does not send tool arguments, tool results, paths, secrets, or stacks.
- Slash commands, session/model/tree changes, handoff, files, media, voice, callbacks, extension dialogs, approvals, and `pdr_run` are unavailable remotely. While a remote chat is attached, terminal `pdr_run` input is also blocked because Pi's extension input source cannot safely distinguish it from remote input.
- Detach, socket loss, and attachment-bot shutdown only close the bridge. They never create, switch, reopen, or persist a Pi session.

## Authority

This is offline implementation and test coverage only. It does not authorize installing the extension, starting a Telegram bot, contacting Telegram, using provider credentials, or running a live attachment validation. Those remain separately approved steps.
