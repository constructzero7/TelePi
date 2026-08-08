import { readFileSync } from "node:fs";

describe("telepi remote extension boundary", () => {
	it("keeps attachment terminal-owned and cleans up on session shutdown", () => {
		const source = readFileSync(new URL("../../extensions/telepi-remote.ts", import.meta.url), "utf8");

		expect(source).toContain('registerCommand("remote"');
		expect(source).toContain("net.createServer");
		expect(source).toContain("mode: 0o700");
		expect(source).toContain('pi.on("agent_settled"');
		expect(source).toContain('pi.on("session_shutdown"');
		expect(source).toContain("deliverAs: \"followUp\"");
		expect(source).toContain("pdr_run_disabled");
		expect(source).not.toContain("ctx.shutdown()");
		expect(source).not.toContain("launchctl");
		expect(source).not.toContain("systemctl");
	});

	it("keeps the attachment bot separate from normal TelePi session construction", () => {
		const source = readFileSync(new URL("../../src/remote/attachment-bot.ts", import.meta.url), "utf8");

		expect(source).toContain('bot.command("attach"');
		expect(source).toContain('bot.command("detach"');
		expect(source).toContain('bot.command("status"');
		expect(source).not.toContain("PiSessionRegistry");
		expect(source).not.toContain("PiSessionService");
		expect(source).not.toContain("extension-dialog");
		expect(source).not.toContain("transcribeAudio");
	});
});
