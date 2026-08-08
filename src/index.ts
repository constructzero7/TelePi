import { createBot, registerCommands } from "./bot.js";
import { loadConfig } from "./config.js";
import { isEntrypoint } from "./entrypoint.js";
import { getTelePiLockPath } from "./paths.js";
import { PiSessionRegistry } from "./pi-session.js";
import {
	createAttachmentBot,
	registerAttachmentCommands,
} from "./remote/attachment-bot.js";
import { acquireSingletonLock, type SingletonLock } from "./singleton-lock.js";

const MAX_RESTART_ATTEMPTS = 5;
const RESTART_DELAY_MS = 3000;

type TelePiBot = ReturnType<typeof createBot>;
type SignalHandler = (signal: NodeJS.Signals) => void;

export interface StartBotDependencies {
  loadConfig: typeof loadConfig;
  createSessionRegistry: typeof PiSessionRegistry.create;
  createBot: typeof createBot;
  registerCommands: typeof registerCommands;
  createAttachmentBot: typeof createAttachmentBot;
  registerAttachmentCommands: typeof registerAttachmentCommands;
  acquireLock: (lockPath: string) => Promise<SingletonLock>;
  getLockPath: () => string;
  addSignalHandler: (signal: "SIGINT" | "SIGTERM", handler: SignalHandler) => () => void;
  delay: (milliseconds: number) => Promise<void>;
}

const defaultDependencies: StartBotDependencies = {
  loadConfig,
  createSessionRegistry: (config) => PiSessionRegistry.create(config),
  createBot,
  registerCommands,
  createAttachmentBot,
  registerAttachmentCommands,
  acquireLock: acquireSingletonLock,
  getLockPath: getTelePiLockPath,
  addSignalHandler: (signal, handler) => {
    process.once(signal, handler);
    return () => process.removeListener(signal, handler);
  },
  delay: (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)),
};

export async function startBot(
  overrides: Partial<StartBotDependencies> = {},
): Promise<void> {
  const dependencies: StartBotDependencies = { ...defaultDependencies, ...overrides };
  let lock: SingletonLock | undefined;
  let sessionRegistry: Awaited<ReturnType<typeof PiSessionRegistry.create>> | undefined;
  let bot: TelePiBot | undefined;
  let config: ReturnType<typeof loadConfig> | undefined;
  let restartAttempts = 0;
  let shutdownPromise: Promise<void> | undefined;
  const removeSignalHandlers: Array<() => void> = [];
  let markInitializationSettled!: () => void;
  const initializationSettled = new Promise<void>((resolve) => {
    markInitializationSettled = resolve;
  });

  const shutdown = (reason: NodeJS.Signals | "startup failure" | "polling ended" | "polling failure"): Promise<void> => {
    if (shutdownPromise) {
      return shutdownPromise;
    }

    shutdownPromise = (async () => {
      if (reason === "SIGINT" || reason === "SIGTERM") {
        console.log(`Received ${reason}, shutting down TelePi...`);
      }
      await initializationSettled;
      for (const removeHandler of removeSignalHandlers.splice(0)) {
        removeHandler();
      }

      let cleanupError: unknown;
      try {
        try {
          await Promise.resolve(bot?.stop());
        } catch (error) {
          cleanupError = error;
        }

        try {
          await Promise.resolve(sessionRegistry?.dispose());
          sessionRegistry = undefined;
        } catch (error) {
          cleanupError ??= error;
        }
      } finally {
        try {
          await lock?.release();
          lock = undefined;
        } catch (error) {
          cleanupError ??= error;
        }
      }

      if (reason === "SIGINT" || reason === "SIGTERM") {
        console.log("TelePi stopped.");
      }
      if (cleanupError) {
        throw cleanupError;
      }
    })();

    return shutdownPromise;
  };

  const handleSignal: SignalHandler = (signal) => {
    void shutdown(signal).catch((error) => {
      console.error("Failed to shut down TelePi cleanly:", error);
    });
  };

  try {
    try {
      removeSignalHandlers.push(
        dependencies.addSignalHandler("SIGINT", handleSignal),
        dependencies.addSignalHandler("SIGTERM", handleSignal),
      );
      lock = await dependencies.acquireLock(dependencies.getLockPath());
      if (!shutdownPromise) {
        config = dependencies.loadConfig();
      }
      if (!shutdownPromise) {
        if (!config!.remoteAttachmentOnly) {
          sessionRegistry = await dependencies.createSessionRegistry(config!);
        }
      }
      if (!shutdownPromise) {
        bot = config!.remoteAttachmentOnly
          ? dependencies.createAttachmentBot(config!)
          : dependencies.createBot(config!, sessionRegistry!);
      }
      if (!shutdownPromise) {
        if (config!.remoteAttachmentOnly) {
          await dependencies.registerAttachmentCommands(bot!);
        } else {
          await dependencies.registerCommands(bot!);
        }
      }
    } finally {
      markInitializationSettled();
    }

    if (shutdownPromise) {
      await shutdownPromise;
      return;
    }

    console.log(config!.remoteAttachmentOnly ? "TelePi remote attachment bot running" : "TelePi running");
    if (!config!.remoteAttachmentOnly) {
      console.log(`Default workspace: ${config!.workspace}`);
    }
    if (!config!.remoteAttachmentOnly && config!.piSessionPath) {
      console.log(`Bootstrap session: ${config!.piSessionPath}`);
    }
  } catch (error) {
    await shutdown("startup failure").catch(() => {});
    throw error;
  }

  async function startPolling(): Promise<void> {
    try {
      await bot!.start({
        drop_pending_updates: true,
        onStart: () => {
          restartAttempts = 0;
        },
      });
    } catch (error) {
      if (shutdownPromise) {
        await shutdownPromise;
        return;
      }

      const message = error instanceof Error ? error.message : String(error);
      const is409 = message.includes("409") || message.includes("Conflict");
      if (is409 && restartAttempts < MAX_RESTART_ATTEMPTS) {
        restartAttempts++;
        console.warn(`Polling error (attempt ${restartAttempts}/${MAX_RESTART_ATTEMPTS}): ${message}`);
        console.warn(`Restarting polling in ${RESTART_DELAY_MS / 1000}s...`);
        await dependencies.delay(RESTART_DELAY_MS);
        if (!shutdownPromise) {
          return startPolling();
        }
        await shutdownPromise;
        return;
      }

      await shutdown("polling failure").catch(() => {});
      throw error;
    }
  }

  try {
    await startPolling();
  } finally {
    await shutdown("polling ended");
  }
}

async function runMain(): Promise<void> {
  try {
    await startBot();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`Failed to start TelePi: ${message}`);
    process.exit(1);
  }
}

if (isEntrypoint(import.meta.url)) {
  await runMain();
}
