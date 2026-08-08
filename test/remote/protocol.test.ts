import {
	isPdrRunPrompt,
	parseRemoteClientMessage,
	parseRemoteServerMessage,
	sanitizeRemoteText,
	sanitizeToolName,
} from "../../src/remote/protocol.js";

describe("remote attachment protocol", () => {
	it("accepts only typed client messages", () => {
		expect(parseRemoteClientMessage('{"type":"hello","version":1,"secret":"pair"}')).toEqual({
			type: "hello",
			version: 1,
			secret: "pair",
		});
		expect(parseRemoteClientMessage('{"type":"prompt","text":"missing id"}')).toBeUndefined();
		expect(parseRemoteClientMessage("not json")).toBeUndefined();
	});

	it("accepts only allowlisted server event shapes", () => {
		expect(parseRemoteServerMessage('{"type":"tool_end","name":"bash","isError":false,"seq":3}')).toEqual({
			type: "tool_end",
			name: "bash",
			isError: false,
		});
		expect(parseRemoteServerMessage('{"type":"tool_end","name":"bash"}')).toBeUndefined();
	});

	it("blocks pdr_run and strips paths, control characters, and obvious secrets", () => {
		expect(isPdrRunPrompt("/pdr_run accepted-profile")).toBe(true);
		expect(isPdrRunPrompt("pdr_run accepted-profile")).toBe(true);
		expect(isPdrRunPrompt("please run pdr_run")).toBe(false);
		expect(sanitizeRemoteText("\u001b[31mRead /Users/alice/private/file.txt token=abc123")).toBe(
			"[31mRead [path] [redacted]",
		);
		expect(sanitizeToolName("bash")).toBe("bash");
		expect(sanitizeToolName("bash\n/path")).toBe("tool");
	});
});
