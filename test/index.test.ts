import { describe, expect, it, vi } from "vitest";

import { startBot, type StartBotDependencies } from "../src/index.js";
import type { SingletonLock } from "../src/singleton-lock.js";

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function lifecycle(overrides: Record<string, unknown> = {}) {
  const events: string[] = [];
  const handlers = new Map<string, (signal: NodeJS.Signals) => void>();
  const lock: SingletonLock = {
    path: "/tmp/telepi-test.lock",
    record: { version: 1, pid: 1, ownerToken: "test", createdAt: new Date(0).toISOString() },
    release: vi.fn(async () => { events.push("release"); }),
  };
  const registry = {
    dispose: vi.fn(() => { events.push("dispose"); }),
  };
  const bot = {
    start: vi.fn(async () => {}),
    stop: vi.fn(() => { events.push("stop"); }),
  };
  const dependencies = {
    getLockPath: vi.fn(() => "/tmp/telepi-test.lock"),
    acquireLock: vi.fn(async () => { events.push("acquire"); return lock; }),
    loadConfig: vi.fn(() => { events.push("config"); return { workspace: "/workspace" }; }),
    createSessionRegistry: vi.fn(async () => { events.push("session"); return registry; }),
    createBot: vi.fn(() => { events.push("bot"); return bot; }),
    registerCommands: vi.fn(async () => { events.push("commands"); }),
    addSignalHandler: vi.fn((signal: string, handler: (signal: NodeJS.Signals) => void) => {
      handlers.set(signal, handler);
      return () => { handlers.delete(signal); };
    }),
    delay: vi.fn(async () => {}),
    ...overrides,
  } as unknown as StartBotDependencies;
  return { dependencies, events, handlers, lock, registry, bot };
}

describe("TelePi lifecycle", () => {
  it("acquires the lock before configuration, sessions, and bot startup", async () => {
    const test = lifecycle();
    await startBot(test.dependencies);

    expect(test.events).toEqual([
      "acquire", "config", "session", "bot", "commands", "stop", "dispose", "release",
    ]);
  });

  it("starts attachment-only mode without constructing a Pi session registry", async () => {
    const test = lifecycle({
      loadConfig: vi.fn(() => ({ workspace: "/workspace", remoteAttachmentOnly: true })),
      createAttachmentBot: vi.fn(() => {
        test.events.push("attachment-bot");
        return test.bot;
      }),
      registerAttachmentCommands: vi.fn(async () => { test.events.push("attachment-commands"); }),
    });

    await startBot(test.dependencies);

    expect(test.events).toEqual([
      "acquire", "attachment-bot", "attachment-commands", "stop", "release",
    ]);
    expect(test.dependencies.createSessionRegistry).not.toHaveBeenCalled();
    expect(test.dependencies.createBot).not.toHaveBeenCalled();
  });

  it("awaits startup-failure cleanup before ownership-safe release and rejection", async () => {
    const disposeGate = deferred();
    const test = lifecycle();
    test.dependencies.registerCommands = vi.fn(async () => {
      test.events.push("commands-failed");
      throw new Error("registration failed");
    }) as StartBotDependencies["registerCommands"];
    test.registry.dispose = vi.fn(async () => {
      test.events.push("dispose-start");
      await disposeGate.promise;
      test.events.push("dispose-end");
    }) as never;

    const startup = startBot(test.dependencies);
    await vi.waitFor(() => expect(test.events).toContain("dispose-start"));
    expect(test.events).not.toContain("release");
    let settled = false;
    void startup.finally(() => { settled = true; }).catch(() => {});
    await Promise.resolve();
    expect(settled).toBe(false);

    disposeGate.resolve();
    await expect(startup).rejects.toThrow("registration failed");
    expect(test.events.slice(-3)).toEqual(["dispose-start", "dispose-end", "release"]);
  });

  it("installs SIGTERM cleanup during initialization and waits for it before shutdown", async () => {
    const registrationGate = deferred();
    const test = lifecycle();
    test.dependencies.registerCommands = vi.fn(async () => {
      test.events.push("commands-start");
      await registrationGate.promise;
      test.events.push("commands-end");
    }) as StartBotDependencies["registerCommands"];

    const running = startBot(test.dependencies);
    await vi.waitFor(() => expect(test.events).toContain("commands-start"));
    test.handlers.get("SIGTERM")!("SIGTERM");
    await Promise.resolve();

    expect(test.events).not.toContain("stop");
    expect(test.events).not.toContain("dispose");
    expect(test.events).not.toContain("release");

    registrationGate.resolve();
    await running;

    expect(test.bot.start).not.toHaveBeenCalled();
    expect(test.events.slice(-5)).toEqual([
      "commands-start", "commands-end", "stop", "dispose", "release",
    ]);
  });

  it("shares one awaited async shutdown across SIGINT and SIGTERM", async () => {
    const stopGate = deferred();
    const disposeGate = deferred();
    const polling = deferred();
    const test = lifecycle();
    test.bot.start = vi.fn(() => polling.promise) as never;
    test.bot.stop = vi.fn(async () => {
      test.events.push("stop-start");
      await stopGate.promise;
      test.events.push("stop-end");
      polling.resolve();
    }) as never;
    test.registry.dispose = vi.fn(async () => {
      test.events.push("dispose-start");
      await disposeGate.promise;
      test.events.push("dispose-end");
    }) as never;

    const running = startBot(test.dependencies);
    await vi.waitFor(() => expect(test.bot.start).toHaveBeenCalledOnce());
    const sigint = test.handlers.get("SIGINT")!;
    const sigterm = test.handlers.get("SIGTERM")!;
    sigint("SIGINT");
    sigterm("SIGTERM");
    sigint("SIGINT");

    await vi.waitFor(() => expect(test.events).toContain("stop-start"));
    expect(test.bot.stop).toHaveBeenCalledOnce();
    expect(test.events).not.toContain("dispose-start");
    expect(test.events).not.toContain("release");

    stopGate.resolve();
    await vi.waitFor(() => expect(test.events).toContain("dispose-start"));
    expect(test.events).not.toContain("release");
    disposeGate.resolve();
    await running;

    expect(test.bot.stop).toHaveBeenCalledOnce();
    expect(test.registry.dispose).toHaveBeenCalledOnce();
    expect(test.lock.release).toHaveBeenCalledOnce();
    expect(test.events.slice(-5)).toEqual([
      "stop-start", "stop-end", "dispose-start", "dispose-end", "release",
    ]);
  });

  it("awaits terminal polling-failure cleanup before propagating the error", async () => {
    const releaseGate = deferred();
    const test = lifecycle();
    test.bot.start = vi.fn(async () => { throw new Error("polling failed"); }) as never;
    test.lock.release = vi.fn(async () => {
      test.events.push("release-start");
      await releaseGate.promise;
      test.events.push("release-end");
    });

    const running = startBot(test.dependencies);
    await vi.waitFor(() => expect(test.events).toContain("release-start"));
    let settled = false;
    void running.finally(() => { settled = true; }).catch(() => {});
    await Promise.resolve();
    expect(settled).toBe(false);

    releaseGate.resolve();
    await expect(running).rejects.toThrow("polling failed");
    expect(test.events.slice(-4)).toEqual(["stop", "dispose", "release-start", "release-end"]);
  });
});
