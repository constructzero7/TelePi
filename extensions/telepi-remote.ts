import { randomBytes, timingSafeEqual } from "node:crypto";
import { chmod, lstat, mkdir, unlink } from "node:fs/promises";
import net, { type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const PROTOCOL_VERSION = 1;
const PAIRING_TTL_MS = 10 * 60_000;
const MAX_LINE_BYTES = 16 * 1024;
const MAX_PROMPT_LENGTH = 8_000;
const MAX_REPLAY_EVENTS = 32;
const MAX_PENDING_SOCKET_BYTES = 64 * 1024;

type RemoteState = "idle" | "busy";
type RemoteErrorCode =
	| "already_attached"
	| "attachment_expired"
	| "attachment_rejected"
	| "bridge_busy"
	| "invalid_message"
	| "pdr_run_disabled"
	| "remote_disabled";

type RemoteServerMessage =
	| { type: "attached"; state: RemoteState }
	| { type: "accepted"; requestId: string; delivery: "now" | "queued" }
	| { type: "status"; state: RemoteState; attached: boolean }
	| { type: "assistant_text"; text: string }
	| { type: "tool_start"; name: string }
	| { type: "tool_end"; name: string; isError: boolean }
	| { type: "settled" }
	| { type: "error"; code: RemoteErrorCode };

type RemoteClientMessage =
	| { type: "hello"; version: number; secret: string }
	| { type: "prompt"; requestId: string; text: string }
	| { type: "status" }
	| { type: "detach" };

export function getRemoteRuntimeDirectory(env: NodeJS.ProcessEnv = process.env): string {
	const configured = env.TELEPI_REMOTE_RUNTIME_DIR?.trim();
	if (!configured) {
		return path.join(tmpdir(), "telepi-remote");
	}
	if (!path.isAbsolute(configured)) {
		throw new Error("TELEPI_REMOTE_RUNTIME_DIR must be an absolute path.");
	}
	return path.normalize(configured);
}

export function getRemoteSocketPath(env: NodeJS.ProcessEnv = process.env): string {
	return path.join(getRemoteRuntimeDirectory(env), "attachment-v1.sock");
}

export default function registerTelePiRemote(pi: ExtensionAPI): void {
	let server: Server | undefined;
	let client: Socket | undefined;
	let clientBuffer = "";
	let pairingSecret: string | undefined;
	let pairingExpiresAt = 0;
	let agentBusy = false;
	let queuedRemoteFollowUp = false;
	let assistantText = "";
	let sequence = 0;
	const replay: string[] = [];

	const socketPath = getRemoteSocketPath();

	const state = (): RemoteState => (agentBusy ? "busy" : "idle");
	const attached = (): boolean => client !== undefined && !client.destroyed;

	const enqueue = (message: RemoteServerMessage, includeInReplay = true): void => {
		const line = `${JSON.stringify({ ...message, seq: ++sequence })}\n`;
		if (includeInReplay) {
			replay.push(line);
			if (replay.length > MAX_REPLAY_EVENTS) replay.shift();
		}
		writeLine(line);
	};

	const writeLine = (line: string): void => {
		if (!client || client.destroyed) return;
		if (client.writableLength > MAX_PENDING_SOCKET_BYTES) {
			client.destroy();
			return;
		}
		client.write(line);
	};

	const closeClient = (): void => {
		if (client && !client.destroyed) client.destroy();
		client = undefined;
		clientBuffer = "";
		queuedRemoteFollowUp = false;
	};

	const stop = async (): Promise<void> => {
		pairingSecret = undefined;
		pairingExpiresAt = 0;
		closeClient();
		if (server) {
			const currentServer = server;
			server = undefined;
			await new Promise<void>((resolve) => currentServer.close(() => resolve()));
		}
		await removeSocketIfSafe(socketPath);
	};

	const start = async (): Promise<{ secret: string; expiresAt: number }> => {
		await stop();
		await ensureRuntimeDirectory(path.dirname(socketPath));
		await removeSocketIfSafe(socketPath);
		pairingSecret = randomBytes(24).toString("base64url");
		pairingExpiresAt = Date.now() + PAIRING_TTL_MS;
		server = net.createServer((socket) => {
			if (attached()) {
				socket.end(encode({ type: "error", code: "already_attached" }, ++sequence));
				return;
			}
			configureClient(socket);
		});
		server.on("error", () => {
			// The command handler reports start failures. A later runtime error only disables remote attachment.
			void stop();
		});
		await new Promise<void>((resolve, reject) => {
			server?.once("error", reject);
			server?.listen(socketPath, () => {
				server?.off("error", reject);
				resolve();
			});
		});
		await chmod(socketPath, 0o600);
		return { secret: pairingSecret, expiresAt: pairingExpiresAt };
	};

	const configureClient = (socket: Socket): void => {
		client = socket;
		socket.setEncoding("utf8");
		const helloTimeout = setTimeout(() => socket.destroy(), 5_000);
		let authenticated = false;
		socket.on("data", (chunk: string) => {
			clientBuffer += chunk;
			if (Buffer.byteLength(clientBuffer, "utf8") > MAX_LINE_BYTES * 2) {
				socket.destroy();
				return;
			}
			let newlineIndex: number;
			while ((newlineIndex = clientBuffer.indexOf("\n")) >= 0) {
				const line = clientBuffer.slice(0, newlineIndex);
				clientBuffer = clientBuffer.slice(newlineIndex + 1);
				if (Buffer.byteLength(line, "utf8") > MAX_LINE_BYTES) {
					socket.destroy();
					return;
				}
				const message = parseClientMessage(line);
				if (!message) {
					enqueue({ type: "error", code: "invalid_message" }, false);
					socket.destroy();
					return;
				}
				if (!authenticated) {
					if (!isValidHello(message)) {
						enqueue({ type: "error", code: pairingErrorCode() }, false);
						socket.destroy();
						return;
					}
					authenticated = true;
					clearTimeout(helloTimeout);
					pairingSecret = undefined;
					pairingExpiresAt = 0;
					enqueue({ type: "attached", state: state() }, false);
					enqueue({ type: "status", state: state(), attached: true }, false);
					for (const replayLine of replay) writeLine(replayLine);
					continue;
				}
				handleClientMessage(message);
			}
		});
		socket.on("close", () => {
			clearTimeout(helloTimeout);
			if (client === socket) closeClient();
		});
		socket.on("error", () => socket.destroy());
	};

	const isValidHello = (message: RemoteClientMessage): message is Extract<RemoteClientMessage, { type: "hello" }> => {
		return (
			message.type === "hello" &&
			message.version === PROTOCOL_VERSION &&
			pairingSecret !== undefined &&
			Date.now() <= pairingExpiresAt &&
			secretsMatch(pairingSecret, message.secret)
		);
	};

	const pairingErrorCode = (): RemoteErrorCode => {
		return !pairingSecret || Date.now() > pairingExpiresAt
			? "attachment_expired"
			: "attachment_rejected";
	};

	const handleClientMessage = (message: RemoteClientMessage): void => {
		switch (message.type) {
			case "status":
				enqueue({ type: "status", state: state(), attached: attached() }, false);
				return;
			case "detach":
				closeClient();
				return;
			case "prompt":
				handleRemotePrompt(message);
				return;
			case "hello":
				enqueue({ type: "error", code: "invalid_message" }, false);
				return;
		}
	};

	const handleRemotePrompt = (message: Extract<RemoteClientMessage, { type: "prompt" }>): void => {
		const text = message.text.trim();
		if (!text || text.length > MAX_PROMPT_LENGTH) {
			enqueue({ type: "error", code: "invalid_message" }, false);
			return;
		}
		if (isPdrRunPrompt(text)) {
			enqueue({ type: "error", code: "pdr_run_disabled" }, false);
			return;
		}
		if (text.startsWith("/")) {
			enqueue({ type: "error", code: "remote_disabled" }, false);
			return;
		}
		if (agentBusy) {
			if (queuedRemoteFollowUp) {
				enqueue({ type: "error", code: "bridge_busy" }, false);
				return;
			}
			queuedRemoteFollowUp = true;
			pi.sendUserMessage(text, { deliverAs: "followUp" });
			enqueue({ type: "accepted", requestId: message.requestId, delivery: "queued" }, false);
			return;
		}
		agentBusy = true;
		pi.sendUserMessage(text);
		enqueue({ type: "accepted", requestId: message.requestId, delivery: "now" }, false);
		enqueue({ type: "status", state: "busy", attached: true });
	};

	pi.registerCommand("remote", {
		description: "Attach an authorized Telegram chat to this active Pi session",
		handler: async (args, ctx) => {
			const action = args.trim().toLowerCase() || "status";
			if (action === "start") {
				try {
					const pairing = await start();
					const expiresAt = new Date(pairing.expiresAt).toLocaleTimeString();
					ctx.ui.notify(
						`Remote attachment ready. In Telegram: /attach ${pairing.secret}\nExpires at ${expiresAt}.`,
						"info",
					);
				} catch {
					ctx.ui.notify("Could not start the remote attachment socket.", "error");
				}
				return;
			}
			if (action === "stop") {
				await stop();
				ctx.ui.notify("Remote attachment stopped.", "info");
				return;
			}
			if (action === "status") {
				ctx.ui.notify(
					`Remote attachment: ${server ? "ready" : "stopped"}; Telegram: ${attached() ? "attached" : "detached"}; Pi: ${state()}.`,
					"info",
				);
				return;
			}
			ctx.ui.notify("Usage: /remote <start|stop|status>", "warning");
		},
	});

	pi.on("agent_start", () => {
		agentBusy = true;
		enqueue({ type: "status", state: "busy", attached: attached() });
	});
	pi.on("message_update", (event) => {
		if (event.assistantMessageEvent.type === "text_delta") {
			assistantText = `${assistantText}${event.assistantMessageEvent.delta}`.slice(0, 8_000);
		}
	});
	pi.on("message_end", (event) => {
		if (event.message.role !== "assistant") return;
		const text = sanitizeRemoteText(assistantText);
		assistantText = "";
		if (text) enqueue({ type: "assistant_text", text });
	});
	pi.on("tool_execution_start", (event) => {
		enqueue({ type: "tool_start", name: sanitizeToolName(event.toolName) });
	});
	pi.on("tool_execution_end", (event) => {
		enqueue({
			type: "tool_end",
			name: sanitizeToolName(event.toolName),
			isError: event.isError,
		});
	});
	pi.on("agent_settled", () => {
		agentBusy = false;
		queuedRemoteFollowUp = false;
		enqueue({ type: "settled" });
		enqueue({ type: "status", state: "idle", attached: attached() });
	});
	pi.on("input", (event, ctx) => {
		if (attached() && isPdrRunPrompt(event.text)) {
			enqueue({ type: "error", code: "pdr_run_disabled" });
			ctx.ui.notify("pdr_run is unavailable while remote attachment is enabled.", "warning");
			return { action: "handled" };
		}
		return { action: "continue" };
	});
	pi.on("session_shutdown", () => {
		void stop();
	});
}

function encode(message: RemoteServerMessage, sequence: number): string {
	return `${JSON.stringify({ ...message, seq: sequence })}\n`;
}

function parseClientMessage(raw: string): RemoteClientMessage | undefined {
	try {
		const value: unknown = JSON.parse(raw);
		if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
		const candidate = value as Record<string, unknown>;
		switch (candidate.type) {
			case "hello":
				return typeof candidate.version === "number" && typeof candidate.secret === "string"
					? { type: "hello", version: candidate.version, secret: candidate.secret }
					: undefined;
			case "prompt":
				return typeof candidate.requestId === "string" && typeof candidate.text === "string"
					? { type: "prompt", requestId: candidate.requestId, text: candidate.text }
					: undefined;
			case "status":
				return { type: "status" };
			case "detach":
				return { type: "detach" };
			default:
				return undefined;
		}
	} catch {
		return undefined;
	}
}

function isPdrRunPrompt(text: string): boolean {
	return /^\s*\/?pdr_run(?:\s|$)/i.test(text);
}

function sanitizeRemoteText(text: string): string {
	return text
		.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
		.replace(/(?:~\/|\/)(?:[A-Za-z0-9._-]+\/)+[A-Za-z0-9._-]+/g, "[path]")
		.replace(/\b(?:sk-[A-Za-z0-9_-]{8,}|gh[pousr]_[A-Za-z0-9_-]{8,}|(?:api[_ -]?key|token|secret)\s*[:=]\s*\S+)/gi, "[redacted]")
		.trim()
		.slice(0, 4_000);
}

function sanitizeToolName(name: string): string {
	const normalized = name.trim();
	return /^[A-Za-z0-9_.:-]{1,80}$/.test(normalized) ? normalized : "tool";
}

function secretsMatch(expected: string, actual: string): boolean {
	const expectedBytes = Buffer.from(expected);
	const actualBytes = Buffer.from(actual);
	return expectedBytes.length === actualBytes.length && timingSafeEqual(expectedBytes, actualBytes);
}

async function ensureRuntimeDirectory(directory: string): Promise<void> {
	await mkdir(directory, { recursive: true, mode: 0o700 });
	await chmod(directory, 0o700);
	const details = await lstat(directory);
	const ownerId = process.getuid?.();
	if (ownerId === undefined || !details.isDirectory() || details.uid !== ownerId) {
		throw new Error("Remote runtime directory is not owner-only.");
	}
}

async function removeSocketIfSafe(socketPath: string): Promise<void> {
	try {
		const details = await lstat(socketPath);
		const ownerId = process.getuid?.();
		if (ownerId === undefined || !details.isSocket() || details.uid !== ownerId) {
			throw new Error("Refusing to replace a non-owner remote socket path.");
		}
		await unlink(socketPath);
	} catch (error) {
		if (isMissingPathError(error)) return;
		throw error;
	}
}

function isMissingPathError(error: unknown): boolean {
	return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}
