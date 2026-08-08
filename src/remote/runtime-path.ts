import { tmpdir } from "node:os";
import path from "node:path";

const RUNTIME_DIRECTORY_NAME = "telepi-remote";
const SOCKET_FILE_NAME = "attachment-v1.sock";

export function getRemoteRuntimeDirectory(env: NodeJS.ProcessEnv = process.env): string {
	const configured = env.TELEPI_REMOTE_RUNTIME_DIR?.trim();
	if (!configured) {
		return path.join(tmpdir(), RUNTIME_DIRECTORY_NAME);
	}
	if (!path.isAbsolute(configured)) {
		throw new Error("TELEPI_REMOTE_RUNTIME_DIR must be an absolute path.");
	}
	return path.normalize(configured);
}

export function getRemoteSocketPath(env: NodeJS.ProcessEnv = process.env): string {
	return path.join(getRemoteRuntimeDirectory(env), SOCKET_FILE_NAME);
}
