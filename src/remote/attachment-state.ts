import { getRemoteSocketPath } from "./runtime-path.js";
import {
	RemoteAttachmentClient,
	RemoteAttachmentError,
} from "./attachment-client.js";
export { RemoteAttachmentError } from "./attachment-client.js";
import {
	sanitizeRemoteText,
	sanitizeToolName,
	type RemoteServerMessage,
} from "./protocol.js";

export type RemoteAttachmentTarget = {
	chatId: number | string;
	messageThreadId?: number;
};

export type RemoteAttachmentNotice = (target: RemoteAttachmentTarget, text: string) => Promise<void>;

export class RemoteAttachmentState {
	private noticeTail: Promise<void> = Promise.resolve();
	private attachment?: {
		target: RemoteAttachmentTarget;
		client: RemoteAttachmentClient;
		unsubscribe: () => void;
		unsubscribeDisconnect: () => void;
		state: "idle" | "busy";
	};

	constructor(
		private readonly notice: RemoteAttachmentNotice,
		private readonly socketPath = getRemoteSocketPath(),
	) {}

	isAttached(target: RemoteAttachmentTarget): boolean {
		return this.attachment !== undefined && sameTarget(this.attachment.target, target);
	}

	async attach(target: RemoteAttachmentTarget, secret: string): Promise<void> {
		if (!secret.trim()) {
			throw new RemoteAttachmentError("attachment_rejected");
		}
		if (this.attachment && !sameTarget(this.attachment.target, target)) {
			throw new RemoteAttachmentError("already_attached");
		}
		if (this.attachment) {
			await this.sendNotice(target, "Remote attachment is already active.");
			return;
		}

		const client = new RemoteAttachmentClient(this.socketPath);
		const attached = await client.attach(secret.trim());
		const unsubscribe = client.onEvent((event) => {
			void this.handleEvent(target, event);
		});
		const unsubscribeDisconnect = client.onDisconnect(() => {
			void this.handleDisconnect(target, client);
		});
		this.attachment = {
			target,
			client,
			unsubscribe,
			unsubscribeDisconnect,
			state: attached.state,
		};
		await this.sendNotice(target, "Attached to the terminal Pi session. Text prompts are sent to that session.");
	}

	async detach(target: RemoteAttachmentTarget): Promise<boolean> {
		if (!this.attachment || !sameTarget(this.attachment.target, target)) {
			return false;
		}
		this.attachment.unsubscribe();
		this.attachment.unsubscribeDisconnect();
		this.attachment.client.detach();
		this.attachment = undefined;
		await this.sendNotice(target, "Detached from the terminal Pi session.");
		return true;
	}

	async sendPrompt(target: RemoteAttachmentTarget, text: string): Promise<void> {
		if (!this.attachment || !sameTarget(this.attachment.target, target)) {
			throw new Error("Remote attachment is not active.");
		}
		try {
			const delivery = await this.attachment.client.sendPrompt(text);
			if (delivery === "queued") {
				await this.sendNotice(target, "Queued as the one allowed follow-up for the terminal session.");
			}
		} catch (error) {
			// A server rejection is synchronously sent through handleEvent first,
			// preserving its wire order against following status events. Local client
			// validation has no matching event, so it is noticed here exactly once.
			if (error instanceof RemoteAttachmentError) {
				if (error.reportedByServer) return;
				await this.sendNotice(target, remoteErrorMessage(error.code));
				return;
			}
			throw error;
		}
	}

	async sendStatus(target: RemoteAttachmentTarget): Promise<boolean> {
		if (!this.attachment || !sameTarget(this.attachment.target, target)) {
			return false;
		}
		this.attachment.client.requestStatus();
		return true;
	}

	async dispose(): Promise<void> {
		if (!this.attachment) return;
		this.attachment.unsubscribe();
		this.attachment.unsubscribeDisconnect();
		this.attachment.client.close(false);
		this.attachment = undefined;
	}

	private async handleDisconnect(
		target: RemoteAttachmentTarget,
		client: RemoteAttachmentClient,
	): Promise<void> {
		if (!this.attachment || this.attachment.client !== client) {
			return;
		}
		this.attachment.unsubscribe();
		this.attachment.unsubscribeDisconnect();
		this.attachment = undefined;
		await this.sendNotice(
			target,
			"Remote attachment disconnected. The terminal Pi session was left unchanged; start a new pairing from the terminal to reconnect.",
		);
	}

	private async handleEvent(target: RemoteAttachmentTarget, event: RemoteServerMessage): Promise<void> {
		if (!this.attachment || !sameTarget(this.attachment.target, target)) {
			return;
		}

		switch (event.type) {
			case "status":
				this.attachment.state = event.state;
				await this.sendNotice(target, `Terminal Pi status: ${event.state}.`);
				return;
			case "assistant_text": {
				const text = sanitizeRemoteText(event.text);
				if (text) await this.sendNotice(target, text);
				return;
			}
			case "tool_start":
				await this.sendNotice(target, `Tool started: ${sanitizeToolName(event.name)}.`);
				return;
			case "tool_end":
				await this.sendNotice(target, `Tool ${event.isError ? "ended with an error" : "finished"}: ${sanitizeToolName(event.name)}.`);
				return;
			case "settled":
				this.attachment.state = "idle";
				await this.sendNotice(target, "Terminal Pi session settled.");
				return;
			case "error":
				await this.sendNotice(target, remoteErrorMessage(event.code));
				return;
			case "attached":
				return;
			case "accepted":
				return;
		}
	}

	private async sendNotice(target: RemoteAttachmentTarget, text: string): Promise<void> {
		const next = this.noticeTail.then(() => this.notice(target, text));
		this.noticeTail = next.catch(() => undefined);
		await next;
	}
}

export function remoteErrorMessage(code: RemoteAttachmentError["code"]): string {
	switch (code) {
		case "pdr_run_disabled":
			return "pdr_run is disabled while remotely attached.";
		case "bridge_busy":
			return "The terminal Pi session already has one queued remote follow-up. Wait for it to settle.";
		case "attachment_expired":
			return "The pairing code expired. Start a new remote attachment from the terminal.";
		case "already_attached":
			return "The terminal Pi session is already attached to another authorized chat.";
		default:
			return "Remote attachment is unavailable. Check the terminal Pi session and try again.";
	}
}

function sameTarget(left: RemoteAttachmentTarget, right: RemoteAttachmentTarget): boolean {
	return left.chatId === right.chatId && left.messageThreadId === right.messageThreadId;
}
