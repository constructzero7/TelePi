import { randomUUID } from "node:crypto";
import net from "node:net";

import {
	encodeRemoteMessage,
	parseRemoteServerMessage,
	REMOTE_MAX_LINE_BYTES,
	REMOTE_PROTOCOL_VERSION,
	type RemoteErrorCode,
	type RemoteServerMessage,
} from "./protocol.js";

type PendingRequest = {
	resolve: (message: Extract<RemoteServerMessage, { type: "accepted" }>) => void;
	reject: (error: Error) => void;
};

export class RemoteAttachmentClient {
	private socket?: net.Socket;
	private buffer = "";
	private attached = false;
	private readonly pendingPrompts = new Map<string, PendingRequest>();
	private readonly eventListeners = new Set<(event: RemoteServerMessage) => void>();
	private readonly disconnectListeners = new Set<() => void>();

	constructor(private readonly socketPath: string) {}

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
			const timeout = setTimeout(() => {
				cleanup();
				reject(new Error("Remote attachment timed out."));
			}, 5_000);
			const cleanup = () => {
				clearTimeout(timeout);
				socket.off("error", onError);
			};
			const onError = () => {
				cleanup();
				reject(new Error("Remote attachment is unavailable."));
			};
			const stopListening = this.onEvent((event) => {
				if (event.type === "attached") {
					stopListening();
					cleanup();
					this.attached = true;
					resolve(event);
				}
				if (event.type === "error") {
					stopListening();
					cleanup();
					reject(new RemoteAttachmentError(event.code));
				}
			});
			socket.once("error", onError);
			this.write({ type: "hello", version: REMOTE_PROTOCOL_VERSION, secret });
		});
	}

	async sendPrompt(text: string): Promise<"now" | "queued"> {
		if (!this.attached) {
			throw new Error("Remote attachment is not active.");
		}
		const requestId = randomUUID();
		return await new Promise((resolve, reject) => {
			this.pendingPrompts.set(requestId, {
				resolve: (message) => resolve(message.delivery),
				reject,
			});
			try {
				this.write({ type: "prompt", requestId, text });
			} catch (error) {
				this.pendingPrompts.delete(requestId);
				reject(error instanceof Error ? error : new Error("Remote prompt failed."));
			}
		});
	}

	requestStatus(): void {
		this.write({ type: "status" });
	}

	detach(): void {
		if (this.socket && !this.socket.destroyed) {
			this.write({ type: "detach" });
		}
		this.close(false);
	}

	close(notifyDisconnect = true): void {
		const wasConnected = this.socket !== undefined && !this.socket.destroyed;
		this.attached = false;
		this.socket?.destroy();
		this.socket = undefined;
		for (const pending of this.pendingPrompts.values()) {
			pending.reject(new Error("Remote attachment disconnected."));
		}
		this.pendingPrompts.clear();
		if (notifyDisconnect && wasConnected) {
			for (const listener of this.disconnectListeners) {
				listener();
			}
		}
	}

	private async connect(): Promise<net.Socket> {
		if (this.socket && !this.socket.destroyed) {
			return this.socket;
		}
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
				socket.setEncoding("utf8");
				socket.on("data", (chunk: string) => this.receive(chunk));
				socket.on("close", () => this.close());
				socket.on("error", () => this.close());
				resolve(socket);
			});
		});
	}

	private receive(chunk: string): void {
		this.buffer += chunk;
		if (Buffer.byteLength(this.buffer, "utf8") > REMOTE_MAX_LINE_BYTES * 2) {
			this.close();
			return;
		}

		let newlineIndex: number;
		while ((newlineIndex = this.buffer.indexOf("\n")) >= 0) {
			const line = this.buffer.slice(0, newlineIndex);
			this.buffer = this.buffer.slice(newlineIndex + 1);
			if (Buffer.byteLength(line, "utf8") > REMOTE_MAX_LINE_BYTES) {
				this.close();
				return;
			}
			const event = parseRemoteServerMessage(line);
			if (!event) {
				continue;
			}
			if (event.type === "accepted") {
				const pending = this.pendingPrompts.get(event.requestId);
				if (pending) {
					this.pendingPrompts.delete(event.requestId);
					pending.resolve(event);
				}
			}
			if (event.type === "error") {
				for (const pending of this.pendingPrompts.values()) {
					pending.reject(new RemoteAttachmentError(event.code));
				}
				this.pendingPrompts.clear();
			}
			for (const listener of this.eventListeners) {
				listener(event);
			}
		}
	}

	private write(message: Parameters<typeof encodeRemoteMessage>[0]): void {
		if (!this.socket || this.socket.destroyed) {
			throw new Error("Remote attachment is unavailable.");
		}
		this.socket.write(encodeRemoteMessage(message));
	}
}

export class RemoteAttachmentError extends Error {
	constructor(readonly code: RemoteErrorCode) {
		super(code);
	}
}
