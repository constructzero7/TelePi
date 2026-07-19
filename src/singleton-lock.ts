import { randomUUID } from "node:crypto";
import { mkdir, open, stat, unlink, type FileHandle } from "node:fs/promises";
import path from "node:path";

export interface SingletonLockRecord {
  version: 1;
  pid: number;
  ownerToken: string;
  createdAt: string;
}

interface FileIdentity {
  dev: number;
  ino: number;
}

interface ObservedLock {
  record: SingletonLockRecord;
  identity: FileIdentity;
}

export type ProcessLiveness = "live" | "dead" | "unknown";

export interface SingletonLockHooks {
  beforeRecoveryRemoval?: () => void | Promise<void>;
  beforeRecoveryRetry?: () => void | Promise<void>;
  beforeReleaseRemoval?: () => void | Promise<void>;
}

export interface AcquireSingletonLockOptions {
  pid?: number;
  ownerToken?: string;
  now?: () => Date;
  checkProcess?: (pid: number) => ProcessLiveness;
  hooks?: SingletonLockHooks;
}

export interface SingletonLock {
  readonly path: string;
  readonly record: Readonly<SingletonLockRecord>;
  release(): Promise<void>;
}

function identityOf(value: { dev: number; ino: number }): FileIdentity {
  return { dev: value.dev, ino: value.ino };
}

function sameIdentity(left: FileIdentity, right: FileIdentity): boolean {
  return left.dev === right.dev && left.ino === right.ino;
}

function sameOwner(left: SingletonLockRecord, right: SingletonLockRecord): boolean {
  return left.version === right.version
    && left.pid === right.pid
    && left.ownerToken === right.ownerToken;
}

function parseRecord(contents: string): SingletonLockRecord {
  let value: unknown;
  try {
    value = JSON.parse(contents);
  } catch {
    throw new Error("lock file is not valid JSON");
  }

  if (typeof value !== "object" || value === null) {
    throw new Error("lock file does not contain an object");
  }

  const candidate = value as Partial<SingletonLockRecord>;
  if (candidate.version !== 1) {
    throw new Error("lock file uses an unsupported schema version");
  }
  if (!Number.isSafeInteger(candidate.pid) || (candidate.pid ?? 0) <= 0) {
    throw new Error("lock file contains an invalid PID");
  }
  if (typeof candidate.ownerToken !== "string" || candidate.ownerToken.length === 0) {
    throw new Error("lock file contains an invalid owner token");
  }
  const createdAtTime = typeof candidate.createdAt === "string" ? Date.parse(candidate.createdAt) : Number.NaN;
  if (!Number.isFinite(createdAtTime) || new Date(createdAtTime).toISOString() !== candidate.createdAt) {
    throw new Error("lock file contains an invalid creation time");
  }

  return candidate as SingletonLockRecord;
}

async function observeLock(lockPath: string): Promise<ObservedLock> {
  let handle: FileHandle;
  try {
    handle = await open(lockPath, "r");
  } catch (error) {
    throw new Error(
      `Cannot safely read TelePi lock ${lockPath}; remove it manually only after confirming no TelePi process is running`,
      { cause: error },
    );
  }

  try {
    const [fileStat, contents] = await Promise.all([
      handle.stat(),
      handle.readFile({ encoding: "utf8" }),
    ]);
    return { record: parseRecord(contents), identity: identityOf(fileStat) };
  } catch (error) {
    throw new Error(
      `Cannot safely use TelePi lock ${lockPath}: ${error instanceof Error ? error.message : String(error)}; remove it manually only after confirming no TelePi process is running`,
      { cause: error },
    );
  } finally {
    await handle.close().catch(() => {});
  }
}

function defaultCheckProcess(pid: number): ProcessLiveness {
  try {
    process.kill(pid, 0);
    return "live";
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ESRCH") {
      return "dead";
    }
    return code === "EPERM" ? "live" : "unknown";
  }
}

async function pathStillHasIdentity(lockPath: string, identity: FileIdentity): Promise<boolean> {
  try {
    return sameIdentity(identityOf(await stat(lockPath)), identity);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return false;
    }
    return false;
  }
}

function lockExistsError(lockPath: string, observed: ObservedLock, liveness: ProcessLiveness): Error {
  const state = liveness === "live" ? "running" : "possibly running";
  return new Error(
    `TelePi is already ${state} (PID ${observed.record.pid}); lock: ${lockPath}`,
  );
}

export async function acquireSingletonLock(
  lockPath: string,
  options: AcquireSingletonLockOptions = {},
): Promise<SingletonLock> {
  const pid = options.pid ?? process.pid;
  if (!Number.isSafeInteger(pid) || pid <= 0) {
    throw new Error("A singleton lock requires a positive integer PID");
  }

  const record: SingletonLockRecord = {
    version: 1,
    pid,
    ownerToken: options.ownerToken ?? randomUUID(),
    createdAt: (options.now ?? (() => new Date()))().toISOString(),
  };
  const checkProcess = options.checkProcess ?? defaultCheckProcess;
  await mkdir(path.dirname(lockPath), { recursive: true });

  const createExclusive = async (): Promise<FileIdentity> => {
    const handle = await open(lockPath, "wx", 0o600);
    const createdIdentity = identityOf(await handle.stat());
    try {
      await handle.chmod(0o600);
      await handle.writeFile(`${JSON.stringify(record)}\n`, { encoding: "utf8" });
      return createdIdentity;
    } catch (error) {
      await handle.close().catch(() => {});
      if (await pathStillHasIdentity(lockPath, createdIdentity)) {
        await unlink(lockPath).catch(() => {});
      }
      throw error;
    } finally {
      await handle.close().catch(() => {});
    }
  };

  let acquiredIdentity: FileIdentity;
  try {
    acquiredIdentity = await createExclusive();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
      throw error;
    }

    const first = await observeLock(lockPath);
    const firstLiveness = checkProcess(first.record.pid);
    if (firstLiveness !== "dead") {
      throw lockExistsError(lockPath, first, firstLiveness);
    }

    const rechecked = await observeLock(lockPath);
    if (!sameOwner(first.record, rechecked.record)
      || !sameIdentity(first.identity, rechecked.identity)
      || checkProcess(rechecked.record.pid) !== "dead") {
      throw new Error(`TelePi lock changed while checking stale ownership; refusing recovery: ${lockPath}`);
    }

    await options.hooks?.beforeRecoveryRemoval?.();
    let removalCheck: ObservedLock;
    try {
      removalCheck = await observeLock(lockPath);
    } catch {
      throw new Error(`TelePi lock changed before stale recovery; refusing removal: ${lockPath}`);
    }
    if (!sameOwner(rechecked.record, removalCheck.record)
      || !sameIdentity(rechecked.identity, removalCheck.identity)) {
      throw new Error(`TelePi lock changed before stale recovery; refusing removal: ${lockPath}`);
    }
    await unlink(lockPath);
    await options.hooks?.beforeRecoveryRetry?.();

    try {
      acquiredIdentity = await createExclusive();
    } catch (retryError) {
      if ((retryError as NodeJS.ErrnoException).code === "EEXIST") {
        throw new Error(`Another TelePi process acquired the lock during stale recovery: ${lockPath}`);
      }
      throw retryError;
    }
  }

  let released = false;
  return {
    path: lockPath,
    record,
    async release(): Promise<void> {
      if (released) {
        return;
      }
      released = true;

      let current: ObservedLock;
      try {
        current = await observeLock(lockPath);
      } catch (error) {
        if ((error as Error & { cause?: NodeJS.ErrnoException }).cause?.code === "ENOENT") {
          return;
        }
        return;
      }

      if (!sameOwner(record, current.record)
        || !sameIdentity(acquiredIdentity, current.identity)) {
        return;
      }

      await options.hooks?.beforeReleaseRemoval?.();
      let removalCheck: ObservedLock;
      try {
        removalCheck = await observeLock(lockPath);
      } catch {
        return;
      }
      if (!sameOwner(record, removalCheck.record)
        || !sameIdentity(acquiredIdentity, removalCheck.identity)) {
        return;
      }
      await unlink(lockPath).catch((error) => {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
          throw error;
        }
      });
    },
  };
}
