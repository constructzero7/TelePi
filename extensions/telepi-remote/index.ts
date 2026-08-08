import { randomBytes, timingSafeEqual } from "node:crypto";
import { chmod, lstat, mkdir, unlink } from "node:fs/promises";
import net, { type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
	encodeRemoteMessage,
	isPdrRunPrompt,
	parseRemoteClientMessage,
	sanitizeRemoteText,
	sanitizeToolName,
	REMOTE_MAX_LINE_BYTES,
	REMOTE_PROTOCOL_VERSION,
	type RemoteClientMessage,
	type RemoteErrorCode,
	type RemoteServerMessage,
	type RemoteState,
} from "./protocol.ts";

const PAIRING_TTL_MS = 10 * 60_000;
const MAX_PENDING_SOCKET_BYTES = 64 * 1024;
type WithoutEnvelope<T> = T extends unknown ? Omit<T, "version" | "seq"> : never;
type ServerEvent = WithoutEnvelope<RemoteServerMessage>;

export function getRemoteRuntimeDirectory(env: NodeJS.ProcessEnv = process.env): string {
	const configured = env.TELEPI_REMOTE_RUNTIME_DIR?.trim();
	if (!configured) return path.join(tmpdir(), "telepi-remote");
	if (!path.isAbsolute(configured)) throw new Error("TELEPI_REMOTE_RUNTIME_DIR must be an absolute path.");
	return path.normalize(configured);
}
export function getRemoteSocketPath(env: NodeJS.ProcessEnv = process.env): string {
	return path.join(getRemoteRuntimeDirectory(env), "attachment-v1.sock");
}

export default function registerTelePiRemote(pi: ExtensionAPI): void {
	let server: Server | undefined;
	let client: Socket | undefined;
	const pendingClients = new Set<Socket>();
	let pairingSecret: string | undefined;
	let pairingExpiresAt = 0;
	let agentBusy = false;
	let remoteAdmissionOpen = false;
	let pdrGateActive = false;
	let remoteMarker: string | undefined;
	let remoteMarkedText: string | undefined;
	let remoteMarkerObserved = false;
	let nonRemotePreflightStarted = false;
	let assistantText = "";
	let sequence = 0;
	let ownsSocket = false;
	let stopping = false;
	const socketPath = getRemoteSocketPath();
	const state = (): RemoteState => (agentBusy ? "busy" : "idle");
	const attached = (): boolean => client !== undefined && !client.destroyed;

	const writeLine = (line: string): void => {
		if (!client || client.destroyed) return;
		if (client.writableLength > MAX_PENDING_SOCKET_BYTES) { client.destroy(); return; }
		client.write(line);
	};
	const enqueue = (message: ServerEvent): void => {
		const line = encodeRemoteMessage({ ...message, version: REMOTE_PROTOCOL_VERSION, seq: ++sequence } as RemoteServerMessage);
		writeLine(line);
	};
	const releaseRemoteAdmission = (): void => {
		remoteAdmissionOpen = false;
		pdrGateActive = false;
		remoteMarker = undefined;
		remoteMarkedText = undefined;
		remoteMarkerObserved = false;
	};
	const closeClient = (): void => {
		if (client && !client.destroyed) client.destroy();
		client = undefined;
		assistantText = "";
	};
	const closePendingClient = (): void => {
		for (const socket of pendingClients) if (!socket.destroyed) socket.destroy();
		pendingClients.clear();
	};
	const stop = async (): Promise<void> => {
		stopping = true;
		pairingSecret = undefined;
		pairingExpiresAt = 0;
		assistantText = "";
		closeClient();
		closePendingClient();
		if (server) {
			const current = server;
			server = undefined;
			await new Promise<void>((resolve) => current.close(() => resolve()));
		}
		if (ownsSocket) {
			ownsSocket = false;
			try { await unlink(socketPath); } catch (error) { if (!isMissingPathError(error)) throw error; }
		}
		stopping = false;
	};
	const start = async (): Promise<{ secret: string; expiresAt: number }> => {
		await stop();
		await ensureRuntimeDirectory(path.dirname(socketPath));
		if (await pathExists(socketPath)) throw new Error("Remote attachment socket path is already occupied.");
		assistantText = "";
		pairingSecret = randomBytes(24).toString("base64url");
		pairingExpiresAt = Date.now() + PAIRING_TTL_MS;
		const created = net.createServer((socket) => {
			if (attached()) {
				socket.end(encodeRemoteMessage({ type: "error", version: 1, seq: ++sequence, code: "already_attached" }));
				return;
			}
			configurePendingClient(socket);
		});
		server = created;
		try {
			await new Promise<void>((resolve, reject) => {
				created.once("error", reject);
				created.listen(socketPath, () => { created.off("error", reject); resolve(); });
			});
			ownsSocket = true;
			await chmod(socketPath, 0o600);
			created.on("error", () => { if (!stopping) void stop(); });
			return { secret: pairingSecret, expiresAt: pairingExpiresAt };
		} catch (error) {
			server = undefined;
			created.close();
			pairingSecret = undefined;
			pairingExpiresAt = 0;
			throw error;
		}
	};
	const configurePendingClient = (socket: Socket): void => {
		pendingClients.add(socket);
		socket.setEncoding("utf8");
		const helloTimeout = setTimeout(() => socket.destroy(), 5_000);
		let authenticated = false;
		let buffer = "";
		const writeHandshakeError = (code: RemoteErrorCode): void => {
			socket.write(encodeRemoteMessage({ type: "error", version: 1, seq: ++sequence, code }));
		};
		socket.on("data", (chunk: string) => {
			if (!pendingClients.has(socket) && client !== socket) return;
			buffer += chunk;
			if (Buffer.byteLength(buffer, "utf8") > REMOTE_MAX_LINE_BYTES * 2) { socket.destroy(); return; }
			let newlineIndex: number;
			while ((newlineIndex = buffer.indexOf("\n")) >= 0) {
				const line = buffer.slice(0, newlineIndex);
				buffer = buffer.slice(newlineIndex + 1);
				if (Buffer.byteLength(line, "utf8") > REMOTE_MAX_LINE_BYTES) { socket.destroy(); return; }
				const message = parseRemoteClientMessage(line);
				if (!message) { writeHandshakeError("invalid_message"); socket.destroy(); return; }
				if (!authenticated) {
					if (!isValidHello(message)) { writeHandshakeError(pairingErrorCode()); socket.destroy(); return; }
					authenticated = true;
					clearTimeout(helloTimeout);
					pairingSecret = undefined;
					pairingExpiresAt = 0;
					pendingClients.delete(socket);
					for (const other of pendingClients) if (!other.destroyed) other.destroy();
					pendingClients.clear();
					client = socket;
					assistantText = "";
					enqueue({ type: "attached", state: state() });
					continue;
				}
				handleClientMessage(message);
				if (client !== socket || socket.destroyed) return;
			}
		});
		socket.on("close", () => {
			clearTimeout(helloTimeout);
			pendingClients.delete(socket);
			if (client === socket) closeClient();
		});
		socket.on("error", () => socket.destroy());
	};
	const isValidHello = (message: RemoteClientMessage): message is Extract<RemoteClientMessage, { type: "hello" }> =>
		message.type === "hello" && pairingSecret !== undefined && Date.now() <= pairingExpiresAt && secretsMatch(pairingSecret, message.secret);
	const pairingErrorCode = (): RemoteErrorCode => !pairingSecret || Date.now() > pairingExpiresAt ? "attachment_expired" : "attachment_rejected";
	const handleClientMessage = (message: RemoteClientMessage): void => {
		switch (message.type) {
			case "status": enqueue({ type: "status", state: state(), attached: attached() }); return;
			case "detach": closeClient(); return;
			case "prompt": handleRemotePrompt(message); return;
			case "hello": enqueue({ type: "error", code: "invalid_message" }); return;
		}
	};
	const handleRemotePrompt = (message: Extract<RemoteClientMessage, { type: "prompt" }>): void => {
		const text = message.text.trim();
		if (!text || isPdrRunPrompt(text)) {
			enqueue({ type: "error", code: isPdrRunPrompt(text) ? "pdr_run_disabled" : "invalid_message" }); return;
		}
		if (text.startsWith("/") || stopping || remoteAdmissionOpen || (nonRemotePreflightStarted && !agentBusy)) {
			enqueue({ type: "error", code: remoteAdmissionOpen ? "bridge_busy" : "remote_disabled" }); return;
		}
		remoteAdmissionOpen = true;
		pdrGateActive = true;
		remoteMarkerObserved = false;
		remoteMarker = `<!--telepi-remote:${randomBytes(12).toString("base64url")}-->`;
		const markedText = `${text}\n${remoteMarker}`;
		remoteMarkedText = markedText;
		try {
			pi.sendUserMessage(markedText, { deliverAs: "followUp" });
			enqueue({ type: "accepted", requestId: message.requestId });
		} catch {
			enqueue({ type: "error", code: "remote_disabled" });
			enqueue({ type: "status", state: state(), attached: attached() });
		}
	};

	pi.registerCommand("remote", {
		description: "Attach an authorized Telegram chat to this active Pi session",
		handler: async (args, ctx) => {
			const action = args.trim().toLowerCase() || "status";
			if (action === "start") {
				try {
					agentBusy = !ctx.isIdle();
					const pairing = await start();
					ctx.ui.notify(`Remote attachment ready. In Telegram: /attach ${pairing.secret}\nExpires at ${new Date(pairing.expiresAt).toLocaleTimeString()}.`, "info");
				} catch { ctx.ui.notify("Could not start the remote attachment socket.", "error"); }
				return;
			}
			if (action === "stop") { await stop(); ctx.ui.notify("Remote attachment stopped.", "info"); return; }
			if (action === "status") { ctx.ui.notify(`Remote attachment: ${server ? "ready" : "stopped"}; Telegram: ${attached() ? "attached" : "detached"}; Pi: ${state()}; remote dispatch: ${remoteAdmissionOpen ? "pending (fail-closed)" : "none"}.`, "info"); return; }
			ctx.ui.notify("Usage: /remote <start|stop|status>", "warning");
		},
	});
	pi.on("agent_start", () => { agentBusy = true; enqueue({ type: "status", state: "busy", attached: attached() }); });
	pi.on("message_start", (event) => {
		if (remoteAdmissionOpen && remoteMarker && event.message.role === "user" && messageContainsMarker(event.message.content, remoteMarker)) {
			remoteMarkerObserved = true;
		}
	});
	pi.on("message_update", (event) => { if (attached() && event.assistantMessageEvent.type === "text_delta") assistantText = `${assistantText}${event.assistantMessageEvent.delta}`.slice(0, 8_000); });
	pi.on("message_end", (event) => { if (event.message.role !== "assistant") return; const text = attached() ? sanitizeRemoteText(assistantText) : undefined; assistantText = ""; if (text) enqueue({ type: "assistant_text", text }); });
	pi.on("tool_execution_start", (event) => enqueue({ type: "tool_start", name: sanitizeToolName(event.toolName) }));
	pi.on("tool_execution_end", (event) => enqueue({ type: "tool_end", name: sanitizeToolName(event.toolName), isError: event.isError }));
	pi.on("agent_settled", () => {
		agentBusy = false;
		nonRemotePreflightStarted = false;
		if (remoteAdmissionOpen && remoteMarkerObserved) releaseRemoteAdmission();
		enqueue({ type: "settled" });
		enqueue({ type: "status", state: "idle", attached: attached() });
	});
	pi.on("tool_call", (event, ctx) => {
		if ((!attached() && !pdrGateActive) || event.toolName !== "pdr_run") return {};
		enqueue({ type: "error", code: "pdr_run_disabled" });
		ctx.ui.notify("pdr_run is unavailable while remote attachment is enabled.", "warning");
		return { block: true, reason: "pdr_run is disabled while remote attachment is enabled." };
	});
	pi.on("input", (event, ctx) => {
		const matchingRemoteInput = remoteAdmissionOpen && event.source === "extension" && event.text === remoteMarkedText;
		if (remoteAdmissionOpen) {
			if (matchingRemoteInput) return { action: "continue" };
			ctx.ui.notify("Input is blocked while remote dispatch is pending; Pi cannot safely correlate completion.", "warning");
			return { action: "handled" };
		}
		if (attached() && isPdrRunPrompt(event.text)) {
			enqueue({ type: "error", code: "pdr_run_disabled" });
			ctx.ui.notify("pdr_run is unavailable while remote attachment is enabled.", "warning");
			return { action: "handled" };
		}
		nonRemotePreflightStarted = true;
		return { action: "continue" };
	});
	pi.on("session_shutdown", async () => { await stop(); });
}

function secretsMatch(expected: string, actual: string): boolean { const a = Buffer.from(expected); const b = Buffer.from(actual); return a.length === b.length && timingSafeEqual(a, b); }
function messageContainsMarker(content: unknown, marker: string): boolean {
	if (typeof content === "string") return content.includes(marker);
	if (!Array.isArray(content)) return false;
	return content.some((part) => typeof part === "object" && part !== null && "text" in part && typeof part.text === "string" && part.text.includes(marker));
}
async function ensureRuntimeDirectory(directory: string): Promise<void> { await mkdir(directory, { recursive: true, mode: 0o700 }); await chmod(directory, 0o700); const details = await lstat(directory); const ownerId = process.getuid?.(); if (ownerId === undefined || !details.isDirectory() || details.uid !== ownerId) throw new Error("Remote runtime directory is not owner-only."); }
async function pathExists(target: string): Promise<boolean> { try { await lstat(target); return true; } catch (error) { if (isMissingPathError(error)) return false; throw error; } }
function isMissingPathError(error: unknown): boolean { return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT"; }
