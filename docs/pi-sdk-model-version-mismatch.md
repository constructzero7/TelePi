# Pi SDK Model-Version Mismatch

**Observed:** July 30, 2026

## Summary

The interactive Pi CLI and TelePi are using different Pi packages and model
registries:

- The interactive `pi` command resolves to
  `@earendil-works/pi-coding-agent` 0.83.0. Its OpenAI Codex catalog includes
  `openai-codex/gpt-5.6-sol`, and the local Pi TUI is running that model.
- TelePi 0.4.2 pins `@mariozechner/pi-coding-agent` 0.70.2 in `package.json`
  and creates sessions through that embedded SDK. Its installed catalog ends
  at `openai-codex/gpt-5.5`.

Consequently, starting TelePi with
`PI_MODEL=openai-codex/gpt-5.6-sol` restarts the process successfully, but the
first Telegram session fails before reaching OpenAI:

```text
Failed to create session: Could not resolve PI_MODEL: openai-codex/gpt-5.6-sol
```

This is a local SDK/model-registry mismatch, not an invalid model name for the
newer interactive Pi installation.

## Current impact

While the unsupported `PI_MODEL` override remains active, TelePi cannot create
a remote session. A temporary operational fallback is to remove the override
or use `openai-codex/gpt-5.5`, which the embedded 0.70.2 registry recognizes.

## Recommended dedicated-session work

1. Decide whether TelePi should migrate to the Earendil Works Pi SDK used by
   the interactive CLI or to another compatible current package.
2. Review API/export changes affecting TelePi's imports, session creation,
   model registry, authentication, model scoping, and handoff behavior.
3. Implement the dependency migration on a branch and update imports or use an
   npm alias only if compatibility is demonstrated.
4. Run the full test suite and build.
5. Validate that the embedded registry resolves
   `openai-codex/gpt-5.6-sol`, then create a real Telegram session and confirm
   `/status` reports the intended model.
6. Document any install, launchd, environment-variable, or rollback changes.

A custom model entry may be explored as a short-term workaround, but it should
not be assumed compatible: the older SDK may also lack provider behavior or
capabilities required by GPT-5.6.

## Evidence collected

- `pi --version` returned `0.83.0`.
- `/opt/homebrew/bin/pi` resolves to the Earendil Works package.
- That package's `openai-codex` catalog contains `gpt-5.6-sol`.
- TelePi's `package.json` and lockfile pin
  `@mariozechner/pi-coding-agent` 0.70.2.
- TelePi's `src/pi-session.ts` resolves `PI_MODEL` through its embedded
  `ModelRegistry` and throws when no matching provider/model ID exists.
