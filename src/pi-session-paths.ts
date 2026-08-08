import {
	closeSync,
	existsSync,
	lstatSync,
	openSync,
	readSync,
	realpathSync,
} from "node:fs";
import path from "node:path";

import { expandHomePath } from "./paths.js";

interface SessionHeaderInfo {
  id: string;
  cwd?: string;
}

export interface SessionPathPolicy {
	roots: string[];
}

export class SessionPathPolicyError extends Error {
	readonly code = "SESSION_PATH_NOT_AUTHORIZED";

	constructor() {
		super("Saved session is not in an allowed TelePi session directory.");
		this.name = "SessionPathPolicyError";
	}
}

/**
 * Builds the runtime session-file allowlist. The Pi agent's canonical sessions
 * directory is always included; TELEPI_SESSION_ROOTS contributes additive
 * absolute roots for intentionally shared or migrated session stores.
 */
export function createSessionPathPolicy(
	agentDir: string,
	additionalRoots: readonly string[] = [],
): SessionPathPolicy {
	return {
		roots: [path.join(agentDir, "sessions"), ...additionalRoots],
	};
}

/**
 * Resolves, validates, and canonicalizes a session file before TelePi gives it
 * to the Pi SDK. This is deliberately synchronous so callers can repeat the
 * validation immediately before an SDK open/switch operation.
 */
export function resolveAuthorizedSessionPath(
	sessionPath: string,
	policy: SessionPathPolicy,
): string {
	const candidate = path.resolve(resolveSessionPathForRuntime(sessionPath));
	if (path.extname(candidate) !== ".jsonl") {
		throw new SessionPathPolicyError();
	}

	const roots = policy.roots
		.map((root) => canonicalDirectory(root))
		.filter((root): root is CanonicalSessionRoot => root !== undefined);

	for (const root of roots) {
		const isBelowConfiguredRoot = isStrictDescendant(
			root.normalizedPath,
			candidate,
		);
		const isBelowCanonicalRoot = isStrictDescendant(
			root.canonicalPath,
			candidate,
		);
		if (!isBelowConfiguredRoot && !isBelowCanonicalRoot) {
			continue;
		}

		let canonicalCandidate: string;
		try {
			canonicalCandidate = realpathSync(candidate);
		} catch {
			continue;
		}
		if (!isStrictDescendant(root.canonicalPath, canonicalCandidate)) {
			continue;
		}

		try {
			if (isBelowConfiguredRoot) {
				assertNoSymlinks(root.normalizedPath, candidate);
			}
			assertNoSymlinks(root.canonicalPath, canonicalCandidate);
			const entry = lstatSync(candidate);
			if (
				!entry.isFile() ||
				entry.isSymbolicLink() ||
				entry.nlink !== 1
			) {
				throw new SessionPathPolicyError();
			}

			return canonicalCandidate;
		} catch (error) {
			if (error instanceof SessionPathPolicyError) {
				throw error;
			}
			throw new SessionPathPolicyError();
		}
	}

	throw new SessionPathPolicyError();
}

interface CanonicalSessionRoot {
	normalizedPath: string;
	canonicalPath: string;
}

function canonicalDirectory(root: string): CanonicalSessionRoot | undefined {
	try {
		const normalizedRoot = path.resolve(expandHomePath(root));
		const entry = lstatSync(normalizedRoot);
		if (!entry.isDirectory() || entry.isSymbolicLink()) {
			return undefined;
		}
		return {
			normalizedPath: normalizedRoot,
			canonicalPath: realpathSync(normalizedRoot),
		};
	} catch {
		return undefined;
	}
}

function assertNoSymlinks(root: string, candidate: string): void {
	const relativePath = path.relative(root, candidate);
	let current = root;
	for (const segment of relativePath.split(path.sep)) {
		current = path.join(current, segment);
		const entry = lstatSync(current);
		if (entry.isSymbolicLink()) {
			throw new SessionPathPolicyError();
		}
	}
}

function isStrictDescendant(root: string, candidate: string): boolean {
	const relativePath = path.relative(root, candidate);
	return (
		relativePath.length > 0 &&
		relativePath !== ".." &&
		!relativePath.startsWith(`..${path.sep}`) &&
		!path.isAbsolute(relativePath)
	);
}

export function resolveSessionPathForRuntime(sessionPath: string): string {
  const expandedPath = expandHomePath(sessionPath);
  if (existsSync(expandedPath)) {
    return expandedPath;
  }

  // Remap host paths to container paths (e.g. /Users/<user>/.pi/agent/... → /home/telepi/.pi/agent/...)
  const marker = `${path.sep}.pi${path.sep}agent${path.sep}`;
  const markerIndex = expandedPath.lastIndexOf(marker);
  if (markerIndex === -1) {
    return expandedPath;
  }

  const suffix = expandedPath.slice(markerIndex + marker.length);
  for (const base of ["/home/telepi/.pi/agent", "/root/.pi/agent"]) {
    const remapped = path.resolve(base, suffix);
    // Ensure remapped path stays within the base directory (prevent traversal)
    if (!remapped.startsWith(base + path.sep) && remapped !== base) {
      continue;
    }
    if (existsSync(remapped)) {
      return remapped;
    }
  }

  return expandedPath;
}

export function readSessionHeader(sessionPath: string): SessionHeaderInfo | undefined {
  try {
    const fd = openSync(sessionPath, "r");
    try {
      const buffer = Buffer.alloc(1024);
      const bytesRead = readSync(fd, buffer, 0, buffer.length, 0);
      const firstLine = buffer.toString("utf8", 0, bytesRead).split("\n", 1)[0]?.trim();
      if (!firstLine) {
        return undefined;
      }

      const parsed = JSON.parse(firstLine) as { type?: string; id?: unknown; cwd?: unknown };
      if (parsed.type !== "session" || typeof parsed.id !== "string") {
        return undefined;
      }

      return {
        id: parsed.id,
        cwd: typeof parsed.cwd === "string" ? parsed.cwd : undefined,
      };
    } finally {
      closeSync(fd);
    }
  } catch {
    return undefined;
  }
}

export function resolveWorkspacePathForRuntime(workspace: string | undefined): string | undefined {
  if (!workspace) {
    return undefined;
  }

  if (existsSync(workspace)) {
    return workspace;
  }

  return undefined;
}
