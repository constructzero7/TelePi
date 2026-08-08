import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { RemoteAttachmentClient } from "../../src/remote/attachment-client.js";
import registerTelePiRemote from "../../extensions/telepi-remote.ts";

type Handler = (...args: any[]) => any;

describe("telepi remote extension lifecycle", () => {
	let directory: string;
	let handlers: Map<string, Handler[]>;
	let command: { handler: Handler };
	let notices: string[];
	let sent: ReturnType<typeof vi.fn>;

	beforeEach(() => {
		directory = mkdtempSync(path.join(tmpdir(), "telepi-extension-"));
		process.env.TELEPI_REMOTE_RUNTIME_DIR = directory;
		handlers = new Map();
		notices = [];
		sent = vi.fn();
		const pi = {
			registerCommand: vi.fn((_name: string, options: { handler: Handler }) => { command = options; }),
			on: vi.fn((name: string, handler: Handler) => handlers.set(name, [...(handlers.get(name) ?? []), handler])),
			sendUserMessage: sent,
		};
		registerTelePiRemote(pi as never);
	});

	afterEach(async () => {
		await emit("session_shutdown", { type: "session_shutdown", reason: "quit" });
		delete process.env.TELEPI_REMOTE_RUNTIME_DIR;
		rmSync(directory, { recursive: true, force: true });
	});

	it("uses one follow-up admission, globally blocks PDR, and cleans up shutdown", async () => {
		await command.handler("start", context(true));
		const secret = notices.at(-1)!.match(/\/attach ([A-Za-z0-9_-]+)/)![1];
		const client = new RemoteAttachmentClient(path.join(directory, "attachment-v1.sock"));
		await client.attach(secret);

		await expect(client.sendPrompt("continue safely")).resolves.toBe("queued");
		expect(sent).toHaveBeenCalledWith("continue safely", { deliverAs: "followUp" });
		await expect(client.sendPrompt("a second prompt")).rejects.toMatchObject({ code: "bridge_busy" });

		const pdr = await emitOne("tool_call", { type: "tool_call", toolName: "pdr_run", toolCallId: "pdr" }, context(true));
		expect(pdr).toMatchObject({ block: true });
		expect(await emitOne("tool_call", { type: "tool_call", toolName: "bash", toolCallId: "bash" }, context(true))).toEqual({});

		client.detach();
		await new Promise((resolve) => setTimeout(resolve, 20));
		// The accepted remote turn still owns a PDR gate until Pi settles, even after socket detach.
		expect(await emitOne("tool_call", { type: "tool_call", toolName: "pdr_run", toolCallId: "late-pdr" }, context(true))).toMatchObject({ block: true });
		await emit("agent_settled", { type: "agent_settled" });
		expect(await emitOne("tool_call", { type: "tool_call", toolName: "pdr_run", toolCallId: "after-settle" }, context(true))).toEqual({});

		await emit("session_shutdown", { type: "session_shutdown", reason: "quit" });
		await expect(new RemoteAttachmentClient(path.join(directory, "attachment-v1.sock")).attach(secret)).rejects.toThrow("unavailable");
	});

	it("fails closed when another server owns the path", async () => {
		const net = await import("node:net");
		const occupied = net.createServer();
		const socketPath = path.join(directory, "attachment-v1.sock");
		await new Promise<void>((resolve, reject) => { occupied.once("error", reject); occupied.listen(socketPath, () => resolve()); });
		await command.handler("start", context(true));
		expect(notices.at(-1)).toBe("Could not start the remote attachment socket.");
		expect(occupied.listening).toBe(true);
		await new Promise<void>((resolve) => occupied.close(() => resolve()));
	});

	function context(isIdle: boolean) {
		return { isIdle: () => isIdle, ui: { notify: (message: string) => notices.push(message) } };
	}
	async function emit(name: string, event: unknown, ctx?: unknown): Promise<void> {
		for (const handler of handlers.get(name) ?? []) await handler(event, ctx ?? context(true));
	}
	async function emitOne(name: string, event: unknown, ctx?: unknown): Promise<unknown> {
		const handler = (handlers.get(name) ?? [])[0];
		return await handler(event, ctx ?? context(true));
	}
});
