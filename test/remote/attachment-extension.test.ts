import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

import { RemoteAttachmentClient } from "../../src/remote/attachment-client.js";
import registerTelePiRemote from "../../extensions/telepi-remote/index.ts";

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

		await expect(client.sendPrompt("continue safely")).resolves.toBe("now");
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

	it("reports truthful delivery and only watchdogs an idle injection that never starts", async () => {
		await command.handler("start", context(true));
		const secret = notices.at(-1)!.match(/\/attach ([A-Za-z0-9_-]+)/)![1];
		const client = new RemoteAttachmentClient(path.join(directory, "attachment-v1.sock"));
		await client.attach(secret);
		const events: unknown[] = [];
		client.onEvent((event) => events.push(event));

		vi.useFakeTimers();
		await expect(client.sendPrompt("idle dispatch")).resolves.toBe("now");
		await vi.advanceTimersByTimeAsync(5_000);
		await vi.waitFor(() => expect(events).toContainEqual(expect.objectContaining({ type: "error", code: "remote_disabled" })));
		await expect(client.sendPrompt("after watchdog")).resolves.toBe("now");
		await emit("agent_settled", { type: "agent_settled" });

		await emit("agent_start", { type: "agent_start" });
		await expect(client.sendPrompt("busy queue")).resolves.toBe("queued");
		await vi.advanceTimersByTimeAsync(20_000);
		expect(events.filter((event) => (event as { type: string }).type === "error")).toHaveLength(1);
		await expect(client.sendPrompt("second busy queue")).rejects.toMatchObject({ code: "bridge_busy" });
		await emit("agent_settled", { type: "agent_settled" });
		await expect(client.sendPrompt("after busy settle")).resolves.toBe("now");
		vi.useRealTimers();
		client.close(false);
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

	it("does not replay events that occurred before authentication", async () => {
		await command.handler("start", context(true));
		const secret = notices.at(-1)!.match(/\/attach ([A-Za-z0-9_-]+)/)![1];
		await emit("agent_start", { type: "agent_start" });
		const lines = await new Promise<Record<string, unknown>[]>((resolve, reject) => {
			const socket = net.createConnection(path.join(directory, "attachment-v1.sock"));
			let buffer = "";
			const received: Record<string, unknown>[] = [];
			socket.setEncoding("utf8");
			socket.once("error", reject);
			socket.on("data", (chunk: string) => {
				buffer += chunk;
				let newline: number;
				while ((newline = buffer.indexOf("\n")) >= 0) {
					received.push(JSON.parse(buffer.slice(0, newline)) as Record<string, unknown>);
					buffer = buffer.slice(newline + 1);
				}
				if (received.length === 1) { socket.destroy(); resolve(received); }
			});
			socket.on("connect", () => socket.write(`${JSON.stringify({ type: "hello", version: 1, secret })}\n`));
		});
		expect(lines).toEqual([expect.objectContaining({ type: "attached", state: "busy" })]);
	});

	it("is discovered as one nested Pi extension entrypoint by Pi 0.82.1 and 0.84.1", async () => {
		for (const loaderModule of [
			await import("@earendil-works/pi-coding-agent"),
			await import("/opt/homebrew/lib/node_modules/@earendil-works/pi-coding-agent/dist/core/extensions/loader.js"),
		]) {
			const agentDir = mkdtempSync(path.join(tmpdir(), "telepi-extension-agent-"));
			try {
				mkdirSync(path.join(agentDir, "extensions"));
				symlinkSync(
					new URL("../../extensions/telepi-remote", import.meta.url),
					path.join(agentDir, "extensions", "telepi-remote"),
				);
				const loaded = await loaderModule.discoverAndLoadExtensions([], directory, agentDir);
				expect(loaded.errors).toEqual([]);
				expect(loaded.extensions).toHaveLength(1);
				expect(loaded.extensions[0]?.path).toMatch(/telepi-remote\/index\.ts$/);
			} finally {
				rmSync(agentDir, { recursive: true, force: true });
			}
		}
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
