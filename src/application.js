import { createBot } from "./bot.js";
import { closeDatabase, openDatabase } from "./db/database.js";
import { createAdminsRepository } from "./db/repositories/admins.js";
import { createSettingsRepository } from "./db/repositories/settings.js";
import { createSubmissionsRepository } from "./db/repositories/submissions.js";
import { createRateLimiter } from "./flows/rate-limiter.js";
import { createSessionStore } from "./flows/session-store.js";
import { createUserFlow } from "./flows/user-flow.js";
import { createBotErrorHandler } from "./handlers/errors.js";
import { createAdminService } from "./services/admin-service.js";
import { createChatService } from "./services/chat-service.js";
import { createSubmissionService } from "./services/submission-service.js";
import { createLogger } from "./utils/logger.js";

export function createApplication(config, options = {}) {
  const logger = options.logger ?? createLogger();
  const databaseFactory = options.databaseFactory ?? openDatabase;
  const botFactory = options.botFactory ?? createBot;
  const sessionStoreFactory = options.sessionStoreFactory ?? createSessionStore;
  const rateLimiterFactory = options.rateLimiterFactory ?? createRateLimiter;

  let database;
  let sessionStore;
  let rateLimiter;
  let chatService;

  try {
    database = databaseFactory(config.databasePath);

    const adminsRepository = createAdminsRepository(database);
    const settingsRepository = createSettingsRepository(database);
    const submissionsRepository = createSubmissionsRepository(database);

    sessionStore = sessionStoreFactory();
    rateLimiter = rateLimiterFactory();

    const userFlow = createUserFlow({ sessionStore });
    const adminService = createAdminService({
      adminsRepository,
      superadminIds: config.superadminIds,
    });
    chatService = createChatService({
      adminService,
      settingsRepository,
      submissionCounter: () => submissionsRepository.count(),
    });
    const submissionService = createSubmissionService({
      submissionsRepository,
      settingsRepository,
      logger,
    });
    const bot = botFactory({
      token: config.botToken,
      userFlow,
      adminService,
      chatService,
      submissionService,
      rateLimiter,
      logger,
    });

    bot.catch(createBotErrorHandler({ logger }));

    let pollingPromise = null;
    let stopPromise = null;
    let resourcesClosed = false;

    async function closeResources() {
      if (resourcesClosed) {
        return;
      }

      resourcesClosed = true;
      sessionStore.close();
      rateLimiter.clear();
      chatService.close();
      closeDatabase(database);
    }

    const application = {
      bot,
      database,
      repositories: Object.freeze({
        admins: adminsRepository,
        settings: settingsRepository,
        submissions: submissionsRepository,
      }),
      services: Object.freeze({
        admins: adminService,
        chats: chatService,
        submissions: submissionService,
      }),
      runtime: Object.freeze({ sessionStore, rateLimiter, userFlow }),

      start() {
        if (resourcesClosed) {
          throw new Error("Application is already stopped");
        }

        if (pollingPromise) {
          return pollingPromise;
        }

        logger.info("application.starting", { operation: "long_polling" });
        pollingPromise = bot.start({
          allowed_updates: ["message", "callback_query"],
          onStart() {
            logger.info("application.started", { operation: "long_polling" });
          },
        });

        return pollingPromise;
      },

      stop() {
        if (stopPromise) {
          return stopPromise;
        }

        stopPromise = (async () => {
          logger.info("application.stopping", { operation: "shutdown" });

          try {
            if (bot.isRunning()) {
              await bot.stop();
            }
          } catch (error) {
            logger.error("application.stop_failed", {
              operation: "stop_polling",
              error,
            });
          }

          try {
            if (pollingPromise) {
              await pollingPromise;
            }
          } catch (error) {
            logger.error("application.polling_failed", {
              operation: "wait_for_polling",
              error,
            });
          }

          await closeResources();
          logger.info("application.stopped", { operation: "shutdown" });
        })();

        return stopPromise;
      },
    };

    return Object.freeze(application);
  } catch (error) {
    sessionStore?.close();
    rateLimiter?.clear();
    chatService?.close();
    closeDatabase(database);
    throw error;
  }
}

export function installSignalHandlers(
  application,
  options = {},
) {
  const processObject = options.processObject ?? process;
  const logger = options.logger ?? createLogger();
  const signals = ["SIGINT", "SIGTERM"];
  const handlers = new Map();

  for (const signal of signals) {
    const handler = () => {
      logger.info("application.signal_received", {
        operation: signal.toLowerCase(),
      });
      application.stop().catch((error) => {
        logger.error("application.stop_failed", {
          operation: "signal_shutdown",
          error,
        });
      });
    };

    handlers.set(signal, handler);
    processObject.once(signal, handler);
  }

  return function disposeSignalHandlers() {
    for (const [signal, handler] of handlers) {
      processObject.removeListener(signal, handler);
    }
  };
}

export async function runApplication(config, options = {}) {
  const logger = options.logger ?? createLogger();
  const applicationFactory = options.applicationFactory ?? createApplication;
  const application = applicationFactory(config, { ...options, logger });
  const disposeSignals = installSignalHandlers(application, {
    processObject: options.processObject,
    logger,
  });

  try {
    await application.start();
  } finally {
    disposeSignals();
    await application.stop();
  }
}
