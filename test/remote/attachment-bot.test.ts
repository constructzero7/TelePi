import { mkdtempSync, rmSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { vi } from "vitest";

import { createAttachmentBot } from "../../src/remote/attachment-bot.js";
import type { TelePiConfig } from "../../src/config.js";

const USER_ID = 123;
const CHAT_ID = 456;

describe("attachment-only bot", () => {
	const originalEnv = process.env;
	let directory: string;
	let server: net.Server;
	let receivedPrompts: string[];
	let sockets: net.Socket[];

	beforeEach(async () => {
		directory = mkdtempSync(path.join(tmpdir(), "telepi-attachment-bot-"));
		process.env = {
			...originalEnv,
			TELEPI_REMOTE_RUNTIME_DIR: directory,
		};
		receivedPrompts = [];
		sockets = [];
		server = net.createServer((socket) => {
			sockets.push(socket);
			socket.setEncoding("utf8");
			let buffer = "";
			socket.on("data", (chunk: string) => {
				buffer += chunk;
				let newline: number;
				while ((newline = buffer.indexOf("\n")) >= 0) {
					const message = JSON.parse(buffer.slice(0, newline)) as Record<string, unknown>;
					buffer = buffer.slice(newline + 1);
					if (message.type === "hello") {
						socket.write('{"type":"attached","version":1,"state":"idle","seq":1}\n');
					}
					if (message.type === "prompt") {
						receivedPrompts.push(String(message.text));
						if (message.text === "rejected") {
							socket.write('{"type":"error","version":1,"code":"bridge_busy","seq":2}\n');
							socket.write('{"type":"status","version":1,"state":"busy","attached":true,"seq":3}\n');
						} else {
							socket.write(`${JSON.stringify({ type: "accepted", version: 1, requestId: message.requestId, delivery: "now", seq: 2 })}\n`);
						}
					}
					if (message.type === "status") {
						socket.write('{"type":"status","version":1,"state":"idle","attached":true,"seq":3}\n');
					}
				}
			});
		});
		await listen(server, path.join(directory, "attachment-v1.sock"));
	});

	afterEach(async () => {
		for (const socket of sockets) socket.destroy();
		await close(server);
		rmSync(directory, { recursive: true, force: true });
		process.env = originalEnv;
	});

	it("routes only attachment commands and text without creating a Pi session route", async () => {
		const bot = createAttachmentBot(createConfig());
		const sendMessage = vi.fn().mockResolvedValue({ message_id: 1 });
		bot.api.sendMessage = sendMessage as never;
		(bot as any).botInfo = {
			id: 1,
			is_bot: true,
			first_name: "TelePi",
			username: "telepi_test_bot",
			can_join_groups: false,
			can_read_all_group_messages: false,
			supports_inline_queries: false,
		};

		await bot.handleUpdate(update("/attach pairing-secret"));
		expect(sendMessage.mock.calls.map((call) => String(call[1]))).toEqual([
			"Attached to the terminal Pi session. Text prompts are sent to that session.",
		]);
		await bot.handleUpdate(update("continue with the current task"));
		await bot.handleUpdate(update("/new"));

		expect(receivedPrompts).toEqual(["continue with the current task"]);
		expect(sendMessage.mock.calls.map((call) => String(call[1]))).toContain(
			"Only /attach, /detach, /status, and ordinary text prompts are available in remote attachment mode.",
		);
	});

	it("routes a server rejection once through ordered serialized notices", async () => {
		const bot = createAttachmentBot(createConfig());
		const messages: string[] = [];
		bot.api.sendMessage = vi.fn(async (_chatId, text: string) => {
			messages.push(text);
			if (messages.length === 2) await new Promise((resolve) => setTimeout(resolve, 15));
			return { message_id: messages.length };
		}) as never;
		(bot as any).botInfo = { id: 1, is_bot: true, first_name: "TelePi", username: "telepi_test_bot" };

		await bot.handleUpdate(update("/attach pairing-secret"));
		await bot.handleUpdate(update("rejected"));
		await vi.waitFor(() => expect(messages).toHaveLength(3));
		await bot.handleUpdate(update("x".repeat(8_001)));
		await vi.waitFor(() => expect(messages).toHaveLength(4));
		expect(messages).toEqual([
			"Attached to the terminal Pi session. Text prompts are sent to that session.",
			"The terminal Pi session already has one queued remote follow-up. Wait for it to settle.",
			"Terminal Pi status: busy.",
			"Remote attachment is unavailable. Check the terminal Pi session and try again.",
		]);
	});
});

function createConfig(): TelePiConfig {
	return {
		telegramBotToken: "bot-token",
		telegramAllowedUserIds: [USER_ID],
		telegramAllowedUserIdSet: new Set([USER_ID]),
		workspace: "/workspace",
		piSessionPath: undefined,
		sessionRoots: [],
		piModel: undefined,
		toolVerbosity: "summary",
		promptInboxDir: undefined,
		promptInboxIntervalMs: 60_000,
		remoteAttachmentOnly: true,
	};
}

function update(text: string): Record<string, unknown> {
	const commandLength = text.startsWith("/") ? text.indexOf(" ") === -1 ? text.length : text.indexOf(" ") : 0;
	return {
		update_id: Math.floor(Math.random() * 1_000_000),
		message: {
			message_id: 1,
			date: 1,
			chat: { id: CHAT_ID, type: "private" },
			from: { id: USER_ID, is_bot: false, first_name: "Owner" },
			text,
			...(commandLength > 0
				? { entities: [{ offset: 0, length: commandLength, type: "bot_command" }] }
				: {}),
		},
	};
}

function listen(server: net.Server, socketPath: string): Promise<void> {
	return new Promise((resolve, reject) => {
		server.once("error", reject);
		server.listen(socketPath, () => {
			server.off("error", reject);
			resolve();
		});
	});
}

function close(server: net.Server): Promise<void> {
	return new Promise((resolve) => server.close(() => resolve()));
}
