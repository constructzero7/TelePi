// Kept dependency-free because Pi loads terminal extensions outside TelePi's package runtime.
export const REMOTE_PROTOCOL_VERSION = 1;
export const REMOTE_MAX_LINE_BYTES = 16 * 1024;
export const REMOTE_MAX_PROMPT_BYTES = 8_000;
export const REMOTE_MAX_TEXT_BYTES = 4_000;
export type RemoteState = "idle" | "busy";
export type RemoteErrorCode = "already_attached" | "attachment_expired" | "attachment_rejected" | "bridge_busy" | "invalid_message" | "pdr_run_disabled" | "remote_disabled";
export type RemoteClientMessage =
	| { type: "hello"; version: 1; secret: string }
	| { type: "prompt"; version: 1; requestId: string; text: string }
	| { type: "status"; version: 1 }
	| { type: "detach"; version: 1 };
export type RemoteServerMessage =
	| { type: "attached"; version: 1; seq: number; state: RemoteState }
	| { type: "accepted"; version: 1; seq: number; requestId: string; delivery: "now" | "queued" }
	| { type: "status"; version: 1; seq: number; state: RemoteState; attached: boolean }
	| { type: "assistant_text"; version: 1; seq: number; text: string }
	| { type: "tool_start"; version: 1; seq: number; name: string }
	| { type: "tool_end"; version: 1; seq: number; name: string; isError: boolean }
	| { type: "settled"; version: 1; seq: number }
	| { type: "error"; version: 1; seq: number; code: RemoteErrorCode };
type UnknownRecord = Record<string, unknown>;

export function encodeRemoteMessage(message: RemoteClientMessage | RemoteServerMessage): string { return `${JSON.stringify(message)}\n`; }
export function parseRemoteClientMessage(raw: string): RemoteClientMessage | undefined {
	const value = parseObject(raw);
	if (!value || value.version !== REMOTE_PROTOCOL_VERSION || typeof value.type !== "string") return undefined;
	switch (value.type) {
		case "hello": return hasExactKeys(value, ["type", "version", "secret"]) && isSecret(value.secret) ? { type: "hello", version: 1, secret: value.secret } : undefined;
		case "prompt": return hasExactKeys(value, ["type", "version", "requestId", "text"]) && isRequestId(value.requestId) && isSafeText(value.text, REMOTE_MAX_PROMPT_BYTES) ? { type: "prompt", version: 1, requestId: value.requestId, text: value.text } : undefined;
		case "status": return hasExactKeys(value, ["type", "version"]) ? { type: "status", version: 1 } : undefined;
		case "detach": return hasExactKeys(value, ["type", "version"]) ? { type: "detach", version: 1 } : undefined;
		default: return undefined;
	}
}
export function parseRemoteServerMessage(raw: string): RemoteServerMessage | undefined {
	const value = parseObject(raw);
	if (!value || value.version !== REMOTE_PROTOCOL_VERSION || !isSequence(value.seq) || typeof value.type !== "string") return undefined;
	const base = { version: 1 as const, seq: value.seq };
	switch (value.type) {
		case "attached": return hasExactKeys(value, ["type", "version", "seq", "state"]) && isState(value.state) ? { type: "attached", ...base, state: value.state } : undefined;
		case "accepted": return hasExactKeys(value, ["type", "version", "seq", "requestId", "delivery"]) && isRequestId(value.requestId) && (value.delivery === "now" || value.delivery === "queued") ? { type: "accepted", ...base, requestId: value.requestId, delivery: value.delivery } : undefined;
		case "status": return hasExactKeys(value, ["type", "version", "seq", "state", "attached"]) && isState(value.state) && typeof value.attached === "boolean" ? { type: "status", ...base, state: value.state, attached: value.attached } : undefined;
		case "assistant_text": return hasExactKeys(value, ["type", "version", "seq", "text"]) && isSafeText(value.text, REMOTE_MAX_TEXT_BYTES) ? { type: "assistant_text", ...base, text: value.text } : undefined;
		case "tool_start": return hasExactKeys(value, ["type", "version", "seq", "name"]) && isToolName(value.name) ? { type: "tool_start", ...base, name: value.name } : undefined;
		case "tool_end": return hasExactKeys(value, ["type", "version", "seq", "name", "isError"]) && isToolName(value.name) && typeof value.isError === "boolean" ? { type: "tool_end", ...base, name: value.name, isError: value.isError } : undefined;
		case "settled": return hasExactKeys(value, ["type", "version", "seq"]) ? { type: "settled", ...base } : undefined;
		case "error": return hasExactKeys(value, ["type", "version", "seq", "code"]) && isRemoteErrorCode(value.code) ? { type: "error", ...base, code: value.code } : undefined;
		default: return undefined;
	}
}
export function isPdrRunPrompt(text: string): boolean { return /^\s*\/?pdr_run(?:\s|$)/i.test(text); }
/** Conservative marker withholding only; this is not a general DLP system. */
export function sanitizeRemoteText(text: string, limit = REMOTE_MAX_TEXT_BYTES): string | undefined {
	if (hasControlCharacters(text) || byteLength(text) > limit || containsSensitiveMarker(text)) return undefined;
	return text.replace(/(?:~\/|\/)(?:[A-Za-z0-9._-]+\/)+[A-Za-z0-9._-]+/g, "[path]").trim();
}
export function sanitizeToolName(name: string): string { return isToolName(name) ? name.trim() : "tool"; }
function parseObject(raw: string): UnknownRecord | undefined { if (byteLength(raw) > REMOTE_MAX_LINE_BYTES || hasControlCharacters(raw)) return undefined; try { const value: unknown = JSON.parse(raw); return value && typeof value === "object" && !Array.isArray(value) ? value as UnknownRecord : undefined; } catch { return undefined; } }
function hasExactKeys(value: UnknownRecord, keys: string[]): boolean { const actual = Object.keys(value).sort(); const expected = [...keys].sort(); return actual.length === expected.length && actual.every((key, index) => key === expected[index]); }
function byteLength(value: string): number { return Buffer.byteLength(value, "utf8"); }
function hasControlCharacters(value: string): boolean { return /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(value); }
function isSafeText(value: unknown, limit: number): value is string { return typeof value === "string" && value.length > 0 && byteLength(value) <= limit && !hasControlCharacters(value); }
function isSecret(value: unknown): value is string { return typeof value === "string" && /^[A-Za-z0-9_-]{16,128}$/.test(value); }
function isRequestId(value: unknown): value is string { return typeof value === "string" && /^[A-Za-z0-9_-]{16,128}$/.test(value); }
function isSequence(value: unknown): value is number { return typeof value === "number" && Number.isSafeInteger(value) && value > 0; }
function isState(value: unknown): value is RemoteState { return value === "idle" || value === "busy"; }
function isToolName(value: unknown): value is string { return typeof value === "string" && /^[A-Za-z0-9_.:-]{1,80}$/.test(value.trim()); }
function isRemoteErrorCode(value: unknown): value is RemoteErrorCode { return ["already_attached", "attachment_expired", "attachment_rejected", "bridge_busy", "invalid_message", "pdr_run_disabled", "remote_disabled"].includes(String(value)); }
function containsSensitiveMarker(value: string): boolean { return /-----BEGIN (?:[A-Z ]+ )?PRIVATE KEY-----|authorization\s*:\s*bearer\s+\S+|\b(?:password|passphrase)\s*[:=]|\b[A-Z][A-Z0-9_]*(?:TOKEN|KEY|SECRET)\s*[:=]|\b(?:postgres|mysql|mongodb(?:\+srv)?):\/\/[^\s/@]+:[^\s/@]+@|\b(?:sk-[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9_-]{8,}|AKIA[0-9A-Z]{16})\b/i.test(value); }
