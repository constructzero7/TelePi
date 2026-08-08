import {
	parseRemoteClientMessage as parsePackageClient,
	parseRemoteServerMessage as parsePackageServer,
	sanitizeRemoteText as sanitizePackageText,
} from "../../src/remote/protocol.js";
import {
	parseRemoteClientMessage as parseExtensionClient,
	parseRemoteServerMessage as parseExtensionServer,
	sanitizeRemoteText as sanitizeExtensionText,
} from "../../extensions/telepi-remote-protocol.ts";

describe("standalone extension protocol parity", () => {
	it("keeps the dependency-free terminal parser behavior aligned with the package parser", () => {
		for (const record of [
			'{"type":"hello","version":1,"secret":"abcdefghijklmnop"}',
			'{"type":"prompt","version":1,"requestId":"abcdefghijklmnop","text":"hello"}',
			'{"type":"status","version":1,"extra":true}',
			'{"type":"assistant_text","version":1,"seq":1,"text":"safe"}',
			'{"type":"assistant_text","version":2,"seq":1,"text":"safe"}',
		]) {
			expect(parseExtensionClient(record)).toEqual(parsePackageClient(record));
			expect(parseExtensionServer(record)).toEqual(parsePackageServer(record));
		}
		for (const text of ["safe output", "password=hunter2", "postgres://a:b@test/db", "safe\u0000output"]) {
			expect(sanitizeExtensionText(text)).toEqual(sanitizePackageText(text));
		}
	});
});
