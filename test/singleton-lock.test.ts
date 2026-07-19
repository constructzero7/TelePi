import { mkdir, mkdtemp, readFile, rm, stat, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { acquireSingletonLock, type SingletonLockRecord } from "../src/singleton-lock.js";

function record(pid: number, ownerToken: string): SingletonLockRecord {
  return { version: 1, pid, ownerToken, createdAt: "2000-01-01T00:00:00.000Z" };
}

describe("singleton lock", () => {
  let directory: string;
  let lockPath: string;

  beforeEach(async () => {
    directory = await mkdtemp(path.join(tmpdir(), "telepi-lock-"));
    lockPath = path.join(directory, "nested", "telepi.lock");
    await mkdir(path.dirname(lockPath), { recursive: true });
  });

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it("exclusively creates a private lock so exactly one concurrent owner succeeds", async () => {
    const attempts = await Promise.allSettled([
      acquireSingletonLock(lockPath, { pid: 101, ownerToken: "owner-a", checkProcess: () => "live" }),
      acquireSingletonLock(lockPath, { pid: 102, ownerToken: "owner-b", checkProcess: () => "live" }),
    ]);

    expect(attempts.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(attempts.filter((result) => result.status === "rejected")).toHaveLength(1);
    expect((await stat(lockPath)).mode & 0o777).toBe(0o600);
    await (attempts.find((result) => result.status === "fulfilled") as PromiseFulfilledResult<Awaited<ReturnType<typeof acquireSingletonLock>>>).value.release();
  });

  it.each(["live", "unknown"] as const)("blocks a %s owner without changing even an old lock", async (liveness) => {
    await writeFile(lockPath, JSON.stringify(record(123, "existing")), { mode: 0o600 });
    const before = await readFile(lockPath, "utf8");

    await expect(acquireSingletonLock(lockPath, { checkProcess: () => liveness })).rejects.toThrow(/already/);
    expect(await readFile(lockPath, "utf8")).toBe(before);
  });

  it("treats EPERM and ambiguous process-check errors as blocking", async () => {
    const owner = await acquireSingletonLock(lockPath, { pid: 999, ownerToken: "foreign" });
    const processKill = vi.spyOn(process, "kill");
    processKill.mockImplementationOnce(() => {
      throw Object.assign(new Error("not permitted"), { code: "EPERM" });
    });
    await expect(acquireSingletonLock(lockPath)).rejects.toThrow(/already running/);
    processKill.mockImplementationOnce(() => {
      throw Object.assign(new Error("ambiguous"), { code: "EIO" });
    });
    await expect(acquireSingletonLock(lockPath)).rejects.toThrow(/possibly running/);
    processKill.mockRestore();
    await owner.release();
  });

  it.each([
    "not-json",
    JSON.stringify({ version: 2, pid: 1, ownerToken: "x", createdAt: new Date().toISOString() }),
    JSON.stringify({ version: 1, pid: 0, ownerToken: "x", createdAt: new Date().toISOString() }),
  ])("fails closed and preserves malformed lock %s", async (contents) => {
    await acquireSingletonLock(lockPath, { pid: 10, ownerToken: "setup" }).then((lock) => lock.release());
    await writeFile(lockPath, contents, { mode: 0o600 });

    await expect(acquireSingletonLock(lockPath, { checkProcess: () => "dead" })).rejects.toThrow(/remove it manually/);
    expect(await readFile(lockPath, "utf8")).toBe(contents);
  });

  it("fails closed when the lock path cannot be read as a lock file", async () => {
    await mkdir(lockPath);

    await expect(acquireSingletonLock(lockPath, { checkProcess: () => "dead" })).rejects.toThrow(/remove it manually/);
    expect((await stat(lockPath)).isDirectory()).toBe(true);
  });

  it("recovers only a twice-checked proven-dead owner", async () => {
    const stale = await acquireSingletonLock(lockPath, { pid: 111, ownerToken: "stale" });
    // Simulate the stale process disappearing without performing its release.
    void stale;
    const checkProcess = vi.fn(() => "dead" as const);

    const recovered = await acquireSingletonLock(lockPath, {
      pid: 222,
      ownerToken: "new",
      checkProcess,
    });

    expect(checkProcess).toHaveBeenCalledTimes(2);
    expect(JSON.parse(await readFile(lockPath, "utf8"))).toMatchObject({ pid: 222, ownerToken: "new" });
    await recovered.release();
  });

  it("refuses recovery when the record changes in the same file before removal", async () => {
    await acquireSingletonLock(lockPath, { pid: 111, ownerToken: "stale" });
    const replacement = JSON.stringify(record(333, "replacement"));

    await expect(acquireSingletonLock(lockPath, {
      checkProcess: () => "dead",
      hooks: { beforeRecoveryRemoval: () => writeFile(lockPath, replacement) },
    })).rejects.toThrow(/changed before stale recovery/);
    expect(await readFile(lockPath, "utf8")).toBe(replacement);
  });

  it("refuses recovery when the path identity changes before removal", async () => {
    await acquireSingletonLock(lockPath, { pid: 111, ownerToken: "stale" });
    const replacement = JSON.stringify(record(333, "replacement"));

    await expect(acquireSingletonLock(lockPath, {
      checkProcess: () => "dead",
      hooks: {
        beforeRecoveryRemoval: async () => {
          await unlink(lockPath);
          await writeFile(lockPath, replacement, { mode: 0o600 });
        },
      },
    })).rejects.toThrow(/changed before stale recovery/);
    expect(await readFile(lockPath, "utf8")).toBe(replacement);
  });

  it("does not delete the winner when the one bounded recovery retry loses", async () => {
    await acquireSingletonLock(lockPath, { pid: 111, ownerToken: "stale" });
    const replacement = JSON.stringify(record(444, "winner"));

    await expect(acquireSingletonLock(lockPath, {
      checkProcess: () => "dead",
      hooks: { beforeRecoveryRetry: () => writeFile(lockPath, replacement, { flag: "wx", mode: 0o600 }) },
    })).rejects.toThrow(/Another TelePi process acquired/);
    expect(await readFile(lockPath, "utf8")).toBe(replacement);
  });

  it("releases idempotently and tolerates a missing path", async () => {
    const owner = await acquireSingletonLock(lockPath, { pid: 123, ownerToken: "mine" });
    await owner.release();
    await owner.release();
    await expect(stat(lockPath)).rejects.toMatchObject({ code: "ENOENT" });

    const missing = await acquireSingletonLock(lockPath, { pid: 123, ownerToken: "missing" });
    await unlink(lockPath);
    await expect(missing.release()).resolves.toBeUndefined();
  });

  it.each([
    [321, "mine"],
    [123, "foreign"],
  ])("preserves a same-file lock with mismatched PID/token (%s, %s)", async (pid, ownerToken) => {
    const owner = await acquireSingletonLock(lockPath, { pid: 123, ownerToken: "mine" });
    await writeFile(lockPath, JSON.stringify(record(pid, ownerToken)));

    await owner.release();

    expect(JSON.parse(await readFile(lockPath, "utf8"))).toMatchObject({ pid, ownerToken });
  });

  it("preserves a same-file replacement written during release", async () => {
    const replacement = JSON.stringify(record(321, "foreign"));
    const owner = await acquireSingletonLock(lockPath, {
      pid: 123,
      ownerToken: "mine",
      hooks: { beforeReleaseRemoval: () => writeFile(lockPath, replacement) },
    });

    await owner.release();

    expect(await readFile(lockPath, "utf8")).toBe(replacement);
  });

  it("preserves foreign records and replacement identities during release", async () => {
    const owner = await acquireSingletonLock(lockPath, {
      pid: 123,
      ownerToken: "mine",
      hooks: {
        beforeReleaseRemoval: async () => {
          await unlink(lockPath);
          await writeFile(lockPath, JSON.stringify(record(123, "mine")), { mode: 0o600 });
        },
      },
    });
    await owner.release();
    await expect(stat(lockPath)).resolves.toBeDefined();

    await unlink(lockPath);
    const foreign = await acquireSingletonLock(lockPath, { pid: 123, ownerToken: "original" });
    await writeFile(lockPath, JSON.stringify(record(321, "foreign")));
    await foreign.release();
    expect(JSON.parse(await readFile(lockPath, "utf8"))).toMatchObject({ pid: 321, ownerToken: "foreign" });
  });
});
