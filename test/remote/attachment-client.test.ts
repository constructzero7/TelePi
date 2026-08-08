import { mkdtempSync, rmSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

import { RemoteAttachmentClient, RemoteAttachmentError } from "../../src/remote/attachment-client.js";

describe("RemoteAttachmentClient", () => {
	let directory: string;
	let socketPath: string;
	let server: net.Server;

	beforeEach(async () => {
		directory = mkdtempSync(path.join(tmpdir(), "telepi-remote-client-"));
		socketPath = path.join(directory, "attachment.sock");
		server = net.createServer((socket) => {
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
						if (message.text === "blocked") {
							socket.write('{"type":"error","version":1,"code":"pdr_run_disabled","seq":2}\n');
						} else {
							socket.write(`${JSON.stringify({ type: "accepted", version: 1, requestId: message.requestId, delivery: "queued", seq: 2 })}\n`);
						}
					}
				}
			});
		});
		await listen(server, socketPath);
	});

	afterEach(async () => {
		await close(server);
		rmSync(directory, { recursive: true, force: true });
	});

	it("pairs and acknowledges one serialized prompt delivery", async () => {
		const client = new RemoteAttachmentClient(socketPath);
		await expect(client.attach("pairing-secret")).resolves.toEqual({ type: "attached", version: 1, seq: 1, state: "idle" });
		await expect(client.sendPrompt("continue the task")).resolves.toBe("queued");
		client.close();
	});

	it("surfaces only an allowlisted remote error code", async () => {
		const client = new RemoteAttachmentClient(socketPath);
		await client.attach("pairing-secret");
		await expect(client.sendPrompt("blocked")).rejects.toEqual(
			expect.objectContaining<Partial<RemoteAttachmentError>>({ code: "pdr_run_disabled" }),
		);
		client.close();
	});

	it("notifies exactly once when the peer closes unexpectedly", async () => {
		let peer: net.Socket | undefined;
		server.on("connection", (socket) => { peer = socket; });
		const client = new RemoteAttachmentClient(socketPath);
		const disconnected = vi.fn();
		client.onDisconnect(disconnected);
		await client.attach("pairing-secret");
		peer!.destroy();
		await vi.waitFor(() => expect(disconnected).toHaveBeenCalledTimes(1));
		client.close();
		expect(disconnected).toHaveBeenCalledTimes(1);
	});
});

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
