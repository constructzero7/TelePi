import { autoRetry } from "@grammyjs/auto-retry";
import { Bot, type Context } from "grammy";

import type { TelePiConfig } from "../config.js";
import { escapeHTML } from "../format.js";
import {
	RemoteAttachmentError,
	RemoteAttachmentState,
	remoteErrorMessage,
	type RemoteAttachmentTarget,
} from "./attachment-state.js";

export const REMOTE_ATTACHMENT_BOT_COMMANDS = [
	{ command: "attach", description: "Attach to the active terminal Pi session" },
	{ command: "detach", description: "Detach from the terminal Pi session" },
	{ command: "status", description: "Read terminal Pi attachment status" },
] as const;

export function createAttachmentBot(config: TelePiConfig): Bot<Context> {
	const bot = new Bot<Context>(config.telegramBotToken);
	bot.api.config.use(autoRetry({ maxRetryAttempts: 3, maxDelaySeconds: 10 }));

	const attachmentState = new RemoteAttachmentState(async (target, text) => {
		await sendPlainText(bot, target, text);
	});

	bot.use(async (ctx, next) => {
		const fromId = ctx.from?.id;
		if (
			fromId === undefined ||
			!config.telegramAllowedUserIdSet.has(fromId) ||
			ctx.chat?.type !== "private"
		) {
			return;
		}
		await next();
	});

	bot.command("attach", async (ctx) => {
		const target = getTarget(ctx);
		if (!target) return;
		const secret = (ctx.message?.text ?? "")
			.replace(/^\/attach(?:@\w+)?\s*/i, "")
			.trim();
		try {
			await attachmentState.attach(target, secret);
		} catch (error) {
			await sendPlainText(bot, target, errorMessage(error));
		}
	});

	bot.command("detach", async (ctx) => {
		const target = getTarget(ctx);
		if (!target) return;
		if (await attachmentState.detach(target)) return;
		await sendPlainText(bot, target, "No terminal Pi attachment is active for this chat.");
	});

	bot.command("status", async (ctx) => {
		const target = getTarget(ctx);
		if (!target) return;
		if (await attachmentState.sendStatus(target)) {
			await sendPlainText(bot, target, "Requesting status from the terminal Pi session...");
			return;
		}
		await sendPlainText(bot, target, "No terminal Pi attachment is active for this chat.");
	});

	bot.on("message:text", async (ctx) => {
		const target = getTarget(ctx);
		if (!target) return;
		const text = ctx.message.text.trim();
		if (!text) return;
		if (text.startsWith("/")) {
			await sendPlainText(bot, target, "Only /attach, /detach, /status, and ordinary text prompts are available in remote attachment mode.");
			return;
		}
		try {
			await attachmentState.sendPrompt(target, text);
		} catch (error) {
			await sendPlainText(bot, target, errorMessage(error));
		}
	});

	bot.on("message", async (ctx) => {
		const target = getTarget(ctx);
		if (!target) return;
		await sendPlainText(bot, target, "Files, media, voice, and interactive controls are unavailable in remote attachment mode.");
	});

	bot.catch((error) => {
		console.error("Remote attachment bot error:", error.error instanceof Error ? error.error.name : "UnknownError");
	});

	const stopBot = bot.stop.bind(bot);
	bot.stop = (...args: Parameters<typeof bot.stop>): ReturnType<typeof bot.stop> => {
		void attachmentState.dispose();
		return stopBot(...args);
	};

	return bot;
}

export async function registerAttachmentCommands(bot: Bot<Context>): Promise<void> {
	await bot.api.setMyCommands([...REMOTE_ATTACHMENT_BOT_COMMANDS]);
}

function getTarget(ctx: Context): RemoteAttachmentTarget | undefined {
	const chatId = ctx.chat?.id;
	if (chatId === undefined || chatId === null) return undefined;
	const messageThreadId = ctx.message?.message_thread_id;
	return messageThreadId === undefined ? { chatId } : { chatId, messageThreadId };
}

async function sendPlainText(
	bot: Bot<Context>,
	target: RemoteAttachmentTarget,
	text: string,
): Promise<void> {
	await bot.api.sendMessage(target.chatId, escapeHTML(text), {
		parse_mode: "HTML",
		...(target.messageThreadId === undefined
			? {}
			: { message_thread_id: target.messageThreadId }),
	});
}

function errorMessage(error: unknown): string {
	return error instanceof RemoteAttachmentError
		? remoteErrorMessage(error.code)
		: "Remote attachment is unavailable. Check the terminal Pi session and try again.";
}
