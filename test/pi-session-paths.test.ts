import {
	mkdirSync,
	mkdtempSync,
	linkSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { execFileSync } from "node:child_process";
import path from "node:path";

import {
	createSessionPathPolicy,
	resolveAuthorizedSessionPath,
	SessionPathPolicyError,
} from "../src/pi-session-paths.js";

describe("resolveAuthorizedSessionPath", () => {
	let tempDir: string;
	let agentDir: string;
	let sessionsDir: string;

	beforeEach(() => {
		tempDir = mkdtempSync(path.join(tmpdir(), "telepi-session-paths-"));
		agentDir = path.join(tempDir, "agent");
		sessionsDir = path.join(agentDir, "sessions");
		mkdirSync(sessionsDir, { recursive: true });
	});

	afterEach(() => {
		rmSync(tempDir, { recursive: true, force: true });
	});

	const policy = () => createSessionPathPolicy(agentDir);
	const writeSession = (relativePath: string, body = '{"type":"session","id":"test"}\n') => {
		const sessionPath = path.join(sessionsDir, relativePath);
		mkdirSync(path.dirname(sessionPath), { recursive: true });
		writeFileSync(sessionPath, body);
		return sessionPath;
	};

	it("accepts a regular jsonl session below the canonical default root", () => {
		const sessionPath = writeSession("nested/session.jsonl");

		expect(resolveAuthorizedSessionPath(sessionPath, policy())).toBe(
			realpathSync(sessionPath),
		);
	});

	it("accepts explicitly configured additive roots", () => {
		const sharedRoot = path.join(tempDir, "shared-sessions");
		mkdirSync(sharedRoot);
		const sessionPath = path.join(sharedRoot, "imported.jsonl");
		writeFileSync(sessionPath, '{"type":"session","id":"imported"}\n');

		expect(
			resolveAuthorizedSessionPath(
				sessionPath,
				createSessionPathPolicy(agentDir, [sharedRoot]),
			),
		).toBe(realpathSync(sessionPath));
	});

	it.each([
		["missing files", (root: string) => path.join(root, "missing.jsonl")],
		["directories", (root: string) => root],
		["non-jsonl files", (root: string) => writeFile(root, "not-a-session.txt")],
	])("rejects %s", (_label, makeCandidate) => {
		expect(() => resolveAuthorizedSessionPath(makeCandidate(sessionsDir), policy())).toThrow(
			SessionPathPolicyError,
		);
	});

	it("rejects FIFOs", () => {
		const fifoPath = path.join(sessionsDir, "stream.jsonl");
		execFileSync("mkfifo", [fifoPath]);

		expect(() => resolveAuthorizedSessionPath(fifoPath, policy())).toThrow(
			SessionPathPolicyError,
		);
	});

	it("rejects hard-linked session files", () => {
		const sessionPath = writeSession("single-link.jsonl");
		const outsidePath = path.join(tempDir, "outside-hard-link.jsonl");
		linkSync(sessionPath, outsidePath);

		expect(() => resolveAuthorizedSessionPath(sessionPath, policy())).toThrow(
			SessionPathPolicyError,
		);
	});

	it("rejects a hard link created after an earlier authorization", () => {
		const sessionPath = writeSession("revalidated.jsonl");
		expect(resolveAuthorizedSessionPath(sessionPath, policy())).toBe(
			realpathSync(sessionPath),
		);

		linkSync(sessionPath, path.join(tempDir, "late-hard-link.jsonl"));

		expect(() => resolveAuthorizedSessionPath(sessionPath, policy())).toThrow(
			SessionPathPolicyError,
		);
	});

	it("rejects leaf and intermediate symlinks", () => {
		const outside = writeSessionOutside(tempDir);
		const leafLink = path.join(sessionsDir, "leaf.jsonl");
		symlinkSync(outside, leafLink);
		const linkedDirectory = path.join(sessionsDir, "linked");
		symlinkSync(path.dirname(outside), linkedDirectory);

		expect(() => resolveAuthorizedSessionPath(leafLink, policy())).toThrow(SessionPathPolicyError);
		expect(() =>
			resolveAuthorizedSessionPath(path.join(linkedDirectory, path.basename(outside)), policy()),
		).toThrow(SessionPathPolicyError);
	});

	it("rejects a path outside the root that symlinks back into it", () => {
		const sessionPath = writeSession("nested/session.jsonl");
		const outsideDir = path.join(tempDir, "outside-link");
		mkdirSync(outsideDir);
		const inwardLink = path.join(outsideDir, "sessions");
		symlinkSync(sessionsDir, inwardLink);

		expect(() =>
			resolveAuthorizedSessionPath(
				path.join(inwardLink, "nested", path.basename(sessionPath)),
				policy(),
			),
		).toThrow(SessionPathPolicyError);
	});

	it("rejects sibling roots that merely share a pathname prefix", () => {
		const siblingRoot = `${sessionsDir}-other`;
		mkdirSync(siblingRoot);
		const sessionPath = path.join(siblingRoot, "escape.jsonl");
		writeFileSync(sessionPath, '{"type":"session","id":"escape"}\n');

		expect(() => resolveAuthorizedSessionPath(sessionPath, policy())).toThrow(
			SessionPathPolicyError,
		);
	});
});

function writeFile(root: string, filename: string): string {
	const target = path.join(root, filename);
	writeFileSync(target, "not a session");
	return target;
}

function writeSessionOutside(tempDir: string): string {
	const outsideDir = path.join(tempDir, "outside");
	mkdirSync(outsideDir);
	const target = path.join(outsideDir, "outside.jsonl");
	writeFileSync(target, '{"type":"session","id":"outside"}\n');
	return target;
}
