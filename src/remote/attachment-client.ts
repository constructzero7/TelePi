import { randomUUID } from "node:crypto";
import net from "node:net";

import {
	encodeRemoteMessage,
	parseRemoteServerMessage,
	REMOTE_MAX_LINE_BYTES,
	REMOTE_MAX_PROMPT_BYTES,
	REMOTE_PROTOCOL_VERSION,
	type RemoteErrorCode,
	type RemoteServerMessage,
} from "./protocol.js";

const ATTACH_TIMEOUT_MS = 5_000;
const DEFAULT_PROMPT_RESPONSE_TIMEOUT_MS = 10_000;

type PendingRequest = {
	resolve: (message: Extract<RemoteServerMessage, { type: "accepted" }>) => void;
	reject: (error: Error) => void;
	timeout: ReturnType<typeof setTimeout>;
};

export type RemoteAttachmentClientOptions = {
	promptResponseTimeoutMs?: number;
};

export class RemoteAttachmentClient {
	private socket?: net.Socket;
	private buffer = "";
	private attached = false;
	private lastSequence = 0;
	private readonly pendingPrompts = new Map<string, PendingRequest>();
	private readonly eventListeners = new Set<(event: RemoteServerMessage) => void>();
	private readonly disconnectListeners = new Set<() => void>();
	private readonly intentionallyClosed = new WeakSet<net.Socket>();
	private readonly promptResponseTimeoutMs: number;

	constructor(
		private readonly socketPath: string,
		options: RemoteAttachmentClientOptions = {},
	) {
		this.promptResponseTimeoutMs = options.promptResponseTimeoutMs ?? DEFAULT_PROMPT_RESPONSE_TIMEOUT_MS;
	}

	onEvent(listener: (event: RemoteServerMessage) => void): () => void {
		this.eventListeners.add(listener);
		return () => this.eventListeners.delete(listener);
	}

	onDisconnect(listener: () => void): () => void {
		this.disconnectListeners.add(listener);
		return () => this.disconnectListeners.delete(listener);
	}

	async attach(secret: string): Promise<Extract<RemoteServerMessage, { type: "attached" }>> {
		const socket = await this.connect();
		return await new Promise((resolve, reject) => {
			let settled = false;
			const finish = (error?: Error, event?: Extract<RemoteServerMessage, { type: "attached" }>): void => {
				if (settled) return;
				settled = true;
				clearTimeout(timeout);
				socket.off("error", onError);
				stopListening();
				if (error) {
					this.closeSocket(socket, false);
					reject(error);
					return;
				}
				this.attached = true;
				resolve(event!);
			};
			const onError = () => finish(new Error("Remote attachment is unavailable."));
			const timeout = setTimeout(() => finish(new Error("Remote attachment timed out.")), ATTACH_TIMEOUT_MS);
			const stopListening = this.onEvent((event) => {
				if (event.type === "attached") finish(undefined, event);
				if (event.type === "error") finish(new RemoteAttachmentError(event.code));
			});
			socket.once("error", onError);
			try {
				this.write({ type: "hello", version: REMOTE_PROTOCOL_VERSION, secret });
			} catch (error) {
				finish(error instanceof Error ? error : new Error("Remote attachment is unavailable."));
			}
		});
	}

	async sendPrompt(text: string): Promise<"now" | "queued"> {
		if (!this.attached) throw new Error("Remote attachment is not active.");
		if (!text.trim() || Buffer.byteLength(text, "utf8") > REMOTE_MAX_PROMPT_BYTES) {
			throw new RemoteAttachmentError("invalid_message");
		}
		const requestId = randomUUID();
		return await new Promise((resolve, reject) => {
			const timeout = setTimeout(() => {
				const pending = this.pendingPrompts.get(requestId);
				if (!pending) return;
				this.pendingPrompts.delete(requestId);
				pending.reject(new Error("Remote prompt response timed out."));
			}, this.promptResponseTimeoutMs);
			this.pendingPrompts.set(requestId, {
				resolve: (message) => resolve(message.delivery),
				reject,
				timeout,
			});
			try {
				this.write({ type: "prompt", version: REMOTE_PROTOCOL_VERSION, requestId, text });
			} catch (error) {
				this.rejectPending(requestId, error instanceof Error ? error : new Error("Remote prompt failed."));
			}
		});
	}

	requestStatus(): void {
		this.write({ type: "status", version: REMOTE_PROTOCOL_VERSION });
	}

	detach(): void {
		if (this.socket && !this.socket.destroyed) {
			try { this.write({ type: "detach", version: REMOTE_PROTOCOL_VERSION }); } catch { /* close below */ }
		}
		this.close(false);
	}

	close(notifyDisconnect = true): void {
		if (this.socket) this.closeSocket(this.socket, notifyDisconnect);
	}

	private async connect(): Promise<net.Socket> {
		if (this.socket && !this.socket.destroyed) return this.socket;
		return await new Promise((resolve, reject) => {
			const socket = net.createConnection(this.socketPath);
			const onError = () => {
				socket.destroy();
				reject(new Error("Remote attachment is unavailable."));
			};
			socket.once("error", onError);
			socket.once("connect", () => {
				socket.off("error", onError);
				this.socket = socket;
				this.buffer = "";
				this.lastSequence = 0;
				socket.setEncoding("utf8");
				socket.on("data", (chunk: string) => this.receive(socket, chunk));
				socket.on("close", () => this.handleSocketClose(socket));
				socket.on("error", () => socket.destroy());
				resolve(socket);
			});
		});
	}

	private receive(socket: net.Socket, chunk: string): void {
		if (this.socket !== socket) return;
		this.buffer += chunk;
		if (Buffer.byteLength(this.buffer, "utf8") > REMOTE_MAX_LINE_BYTES * 2) {
			this.closeSocket(socket, true);
			return;
		}
		let newlineIndex: number;
		while ((newlineIndex = this.buffer.indexOf("\n")) >= 0) {
			const line = this.buffer.slice(0, newlineIndex);
			this.buffer = this.buffer.slice(newlineIndex + 1);
			if (Buffer.byteLength(line, "utf8") > REMOTE_MAX_LINE_BYTES) {
				this.closeSocket(socket, true);
				return;
			}
			const event = parseRemoteServerMessage(line);
			if (!event || event.seq <= this.lastSequence) continue;
			this.lastSequence = event.seq;
			if (event.type === "accepted") {
				const pending = this.pendingPrompts.get(event.requestId);
				if (pending) {
					this.pendingPrompts.delete(event.requestId);
					clearTimeout(pending.timeout);
					pending.resolve(event);
				}
			}
			if (event.type === "error") this.rejectAllPending(new RemoteAttachmentError(event.code, true));
			for (const listener of this.eventListeners) listener(event);
		}
	}

	private closeSocket(socket: net.Socket, notifyDisconnect: boolean): void {
		if (this.socket !== socket) return;
		if (!notifyDisconnect) this.intentionallyClosed.add(socket);
		socket.destroy();
		this.handleSocketClose(socket);
	}

	private handleSocketClose(socket: net.Socket): void {
		if (this.socket !== socket) return;
		const notifyDisconnect = !this.intentionallyClosed.has(socket);
		this.socket = undefined;
		this.buffer = "";
		this.attached = false;
		this.rejectAllPending(new Error("Remote attachment disconnected."));
		if (notifyDisconnect) for (const listener of this.disconnectListeners) listener();
	}

	private rejectPending(requestId: string, error: Error): void {
		const pending = this.pendingPrompts.get(requestId);
		if (!pending) return;
		this.pendingPrompts.delete(requestId);
		clearTimeout(pending.timeout);
		pending.reject(error);
	}

	private rejectAllPending(error: Error): void {
		for (const requestId of this.pendingPrompts.keys()) this.rejectPending(requestId, error);
	}

	private write(message: Parameters<typeof encodeRemoteMessage>[0]): void {
		if (!this.socket || this.socket.destroyed) throw new Error("Remote attachment is unavailable.");
		this.socket.write(encodeRemoteMessage(message));
	}
}

export class RemoteAttachmentError extends Error {
	constructor(readonly code: RemoteErrorCode, readonly reportedByServer = false) { super(code); }
}
