export const REMOTE_PROTOCOL_VERSION = 1;
export const REMOTE_MAX_LINE_BYTES = 16 * 1024;
export const REMOTE_MAX_PROMPT_LENGTH = 8_000;

export type RemoteClientMessage =
	| { type: "hello"; version: number; secret: string }
	| { type: "prompt"; requestId: string; text: string }
	| { type: "status" }
	| { type: "detach" };

export type RemoteServerMessage =
	| { type: "attached"; state: "idle" | "busy" }
	| { type: "accepted"; requestId: string; delivery: "now" | "queued" }
	| { type: "status"; state: "idle" | "busy"; attached: boolean }
	| { type: "assistant_text"; text: string }
	| { type: "tool_start"; name: string }
	| { type: "tool_end"; name: string; isError: boolean }
	| { type: "settled" }
	| { type: "error"; code: RemoteErrorCode };

export type RemoteErrorCode =
	| "already_attached"
	| "attachment_expired"
	| "attachment_rejected"
	| "bridge_busy"
	| "invalid_message"
	| "pdr_run_disabled"
	| "remote_disabled";

type UnknownRecord = Record<string, unknown>;

export function encodeRemoteMessage(message: RemoteClientMessage | RemoteServerMessage): string {
	return `${JSON.stringify(message)}\n`;
}

export function parseRemoteClientMessage(raw: string): RemoteClientMessage | undefined {
	const value = parseObject(raw);
	if (!value || typeof value.type !== "string") {
		return undefined;
	}

	switch (value.type) {
		case "hello":
			return typeof value.version === "number" && typeof value.secret === "string"
				? { type: "hello", version: value.version, secret: value.secret }
				: undefined;
		case "prompt":
			return typeof value.requestId === "string" && typeof value.text === "string"
				? { type: "prompt", requestId: value.requestId, text: value.text }
				: undefined;
		case "status":
			return { type: "status" };
		case "detach":
			return { type: "detach" };
		default:
			return undefined;
	}
}

export function parseRemoteServerMessage(raw: string): RemoteServerMessage | undefined {
	const value = parseObject(raw);
	if (!value || typeof value.type !== "string") {
		return undefined;
	}

	switch (value.type) {
		case "attached":
			return isRemoteState(value.state) ? { type: "attached", state: value.state } : undefined;
		case "accepted":
			return typeof value.requestId === "string" && (value.delivery === "now" || value.delivery === "queued")
				? { type: "accepted", requestId: value.requestId, delivery: value.delivery }
				: undefined;
		case "status":
			return isRemoteState(value.state) && typeof value.attached === "boolean"
				? { type: "status", state: value.state, attached: value.attached }
				: undefined;
		case "assistant_text":
			return typeof value.text === "string" ? { type: "assistant_text", text: value.text } : undefined;
		case "tool_start":
			return typeof value.name === "string" ? { type: "tool_start", name: value.name } : undefined;
		case "tool_end":
			return typeof value.name === "string" && typeof value.isError === "boolean"
				? { type: "tool_end", name: value.name, isError: value.isError }
				: undefined;
		case "settled":
			return { type: "settled" };
		case "error":
			return isRemoteErrorCode(value.code) ? { type: "error", code: value.code } : undefined;
		default:
			return undefined;
	}
}

export function isPdrRunPrompt(text: string): boolean {
	return /^\s*\/?pdr_run(?:\s|$)/i.test(text);
}

export function sanitizeRemoteText(text: string, limit = 4_000): string {
	const withoutControls = text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "");
	const withoutPaths = withoutControls.replace(
		/(?:~\/|\/)(?:[A-Za-z0-9._-]+\/)+[A-Za-z0-9._-]+/g,
		"[path]",
	);
	const redacted = withoutPaths.replace(
		/\b(?:sk-[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9_-]{8,}|(?:api[_ -]?key|token|secret)\s*[:=]\s*\S+)/gi,
		"[redacted]",
	);
	return redacted.trim().slice(0, limit);
}

export function sanitizeToolName(name: string): string {
	const normalized = name.trim();
	return /^[A-Za-z0-9_.:-]{1,80}$/.test(normalized) ? normalized : "tool";
}

function parseObject(raw: string): UnknownRecord | undefined {
	try {
		const value: unknown = JSON.parse(raw);
		return value && typeof value === "object" && !Array.isArray(value)
			? (value as UnknownRecord)
			: undefined;
	} catch {
		return undefined;
	}
}

function isRemoteState(value: unknown): value is "idle" | "busy" {
	return value === "idle" || value === "busy";
}

function isRemoteErrorCode(value: unknown): value is RemoteErrorCode {
	return (
		value === "already_attached" ||
		value === "attachment_expired" ||
		value === "attachment_rejected" ||
		value === "bridge_busy" ||
		value === "invalid_message" ||
		value === "pdr_run_disabled" ||
		value === "remote_disabled"
	);
}
