import {
	isPdrRunPrompt,
	parseRemoteClientMessage,
	parseRemoteServerMessage,
	sanitizeRemoteText,
	sanitizeToolName,
} from "../../src/remote/protocol.js";

describe("remote attachment protocol", () => {
	it("accepts only strict versioned client records", () => {
		const hello = '{"type":"hello","version":1,"secret":"abcdefghijklmnop"}';
		expect(parseRemoteClientMessage(hello)).toEqual({ type: "hello", version: 1, secret: "abcdefghijklmnop" });
		expect(parseRemoteClientMessage('{"type":"hello","version":2,"secret":"abcdefghijklmnop"}')).toBeUndefined();
		expect(parseRemoteClientMessage('{"type":"hello","version":1,"secret":"abcdefghijklmnop","extra":true}')).toBeUndefined();
		expect(parseRemoteClientMessage('{"type":"prompt","version":1,"requestId":"abcdefghijklmnop","text":"bad\\u0000text"}')).toBeUndefined();
		for (const escapedControl of ["\\t", "\\n", "\\r"]) {
			expect(parseRemoteClientMessage(`{"type":"prompt","version":1,"requestId":"abcdefghijklmnop","text":"bad${escapedControl}text"}`)).toBeUndefined();
		}
		expect(parseRemoteClientMessage('{"type":"prompt","text":"missing id"}')).toBeUndefined();
		expect(parseRemoteClientMessage("not json")).toBeUndefined();
	});

	it("accepts only strict versioned server records", () => {
		expect(parseRemoteServerMessage('{"type":"tool_end","version":1,"name":"bash","isError":false,"seq":3}')).toEqual({ type: "tool_end", version: 1, name: "bash", isError: false, seq: 3 });
		expect(parseRemoteServerMessage('{"type":"tool_end","version":1,"name":"bash","isError":false,"seq":3,"extra":true}')).toBeUndefined();
		expect(parseRemoteServerMessage('{"type":"tool_end","name":"bash"}')).toBeUndefined();
		expect(parseRemoteServerMessage('{"type":"assistant_text","version":1,"seq":4,"text":"line\\nbreak"}')).toBeUndefined();
	});

	it("blocks pdr_run and withholds likely sensitive assistant output", () => {
		expect(isPdrRunPrompt("/pdr_run accepted-profile")).toBe(true);
		expect(isPdrRunPrompt("pdr_run accepted-profile")).toBe(true);
		expect(isPdrRunPrompt("please run pdr_run")).toBe(false);
		expect(sanitizeRemoteText("Read /Users/alice/private/file.txt")).toBe("Read [path]");
		for (const sensitive of [
			"password=hunter2",
			"Authorization: Bearer token-value",
			"postgres://alice:secret@example.test/db",
			"-----BEGIN PRIVATE KEY-----",
			"OPENAI_API_KEY=sk-not-a-real-key",
		]) expect(sanitizeRemoteText(sensitive)).toBeUndefined();
		expect(sanitizeRemoteText(`safe\u0000text`)).toBeUndefined();
		expect(sanitizeToolName("bash")).toBe("bash");
		expect(sanitizeToolName("bash\n/path")).toBe("tool");
	});
});
