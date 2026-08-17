import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";

import {
  createApplication,
  installSignalHandlers,
  runApplication,
} from "../src/application.js";
import { openDatabase } from "../src/db/database.js";
import { createBotErrorHandler } from "../src/handlers/errors.js";
import { formCallback } from "../src/ui/keyboards.js";
import { messages } from "../src/ui/messages.js";
import { createLogger } from "../src/utils/logger.js";

const CONFIG = Object.freeze({
  botToken: "999:abcdefghijklmnopqrstuvwxyz_123456789",
  superadminIds: Object.freeze(["100"]),
  databasePath: ":memory:",
});

function createLogFixture() {
  const lines = [];
  const sink = {
    info: (line) => lines.push(line),
    warn: (line) => lines.push(line),
    error: (line) => lines.push(line),
  };

  return { lines, logger: createLogger({ sink }) };
}

function createFakeBotFactory(events = []) {
  let releasePolling;
  const polling = new Promise((resolve) => {
    releasePolling = resolve;
  });
  let bot;

  return {
    get bot() {
      return bot;
    },
    factory() {
      bot = {
        running: false,
        errorHandler: null,
        startOptions: null,
        catch(handler) {
          this.errorHandler = handler;
        },
        start(options) {
          events.push("bot.start");
          this.running = true;
          this.startOptions = options;
          options.onStart?.({ id: 999 });
          return polling;
        },
        async stop() {
          events.push("bot.stop");
          this.running = false;
          releasePolling();
        },
        isRunning() {
          return this.running;
        },
      };

      return bot;
    },
  };
}

function guard(session) {
  return {
    draftToken: session.draftToken,
    revision: session.revision,
  };
}

function reachPreview(flow, userId = "500") {
  let session = flow.start(userId).session;
  session = flow.handleText(userId, "Апатиты").session;
  session = flow.chooseIdentity(userId, "anonymous", guard(session)).session;
  return flow.handleText(userId, "Текст обращения").session;
}

test("application composes repositories, services and runtime state", async () => {
  const { logger } = createLogFixture();
  const application = createApplication(CONFIG, { logger });

  assert.equal(application.database.open, true);
  assert.equal(application.services.admins.isAdmin("100"), true);
  assert.equal(application.repositories.submissions.count(), 0);
  assert.equal(application.runtime.sessionStore.size(), 0);
  assert.equal(typeof application.bot.handleUpdate, "function");

  await application.stop();
  assert.equal(application.database.open, false);
});

test("start and stop are idempotent and polling settles before DB close", async () => {
  const events = [];
  const fakeBot = createFakeBotFactory(events);
  const { logger, lines } = createLogFixture();
  const application = createApplication(CONFIG, {
    logger,
    botFactory: fakeBot.factory,
  });

  const firstStart = application.start();
  const secondStart = application.start();

  assert.equal(firstStart, secondStart);
  assert.deepEqual(fakeBot.bot.startOptions.allowed_updates, [
    "message",
    "callback_query",
  ]);
  assert.equal(events.filter((event) => event === "bot.start").length, 1);

  const firstStop = application.stop();
  const secondStop = application.stop();

  assert.equal(firstStop, secondStop);
  await Promise.all([firstStart, firstStop]);

  assert.deepEqual(events, ["bot.start", "bot.stop"]);
  assert.equal(application.database.open, false);
  assert.equal(
    lines.map((line) => JSON.parse(line).event).includes("application.stopped"),
    true,
  );
});

test("stopping before polling starts still closes all resources", async () => {
  const fakeBot = createFakeBotFactory();
  const application = createApplication(CONFIG, {
    botFactory: fakeBot.factory,
    logger: createLogFixture().logger,
  });

  await application.stop();
  await application.stop();

  assert.equal(application.database.open, false);
  assert.equal(fakeBot.bot.isRunning(), false);
  assert.throws(() => application.start(), /already stopped/u);
});

test("polling is awaited and resources close even when bot.stop fails", async () => {
  let releasePolling;
  const polling = new Promise((resolve) => {
    releasePolling = resolve;
  });
  const { logger, lines } = createLogFixture();
  const application = createApplication(CONFIG, {
    logger,
    botFactory() {
      return {
        running: false,
        catch() {},
        start(options) {
          this.running = true;
          options.onStart?.({ id: 999 });
          return polling;
        },
        async stop() {
          this.running = false;
          releasePolling();
          throw Object.assign(new Error("final offset failed"), {
            code: "EOFFSET",
          });
        },
        isRunning() {
          return this.running;
        },
      };
    },
  });

  const start = application.start();
  await application.stop();
  await start;

  assert.equal(application.database.open, false);
  assert.equal(
    lines.map((line) => JSON.parse(line).event).includes("application.stop_failed"),
    true,
  );
  assert.equal(
    lines.map((line) => JSON.parse(line).event).includes("application.stopped"),
    true,
  );
});

test("construction failure closes an already opened database", () => {
  let database;

  assert.throws(
    () => createApplication(CONFIG, {
      logger: createLogFixture().logger,
      databaseFactory(databasePath) {
        database = openDatabase(databasePath);
        return database;
      },
      botFactory() {
        throw new Error("bot construction failed");
      },
    }),
    /bot construction failed/u,
  );

  assert.equal(database.open, false);
});

test("signal handlers trigger one idempotent graceful stop and can be disposed", async () => {
  const processObject = new EventEmitter();
  const { logger } = createLogFixture();
  let stopCalls = 0;
  const application = {
    async stop() {
      stopCalls += 1;
    },
  };
  const dispose = installSignalHandlers(application, {
    processObject,
    logger,
  });

  assert.equal(processObject.listenerCount("SIGINT"), 1);
  assert.equal(processObject.listenerCount("SIGTERM"), 1);

  processObject.emit("SIGTERM");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(stopCalls, 1);

  dispose();
  assert.equal(processObject.listenerCount("SIGINT"), 0);
  assert.equal(processObject.listenerCount("SIGTERM"), 0);
});

test("runApplication always stops and removes signal listeners", async () => {
  const processObject = new EventEmitter();
  const calls = [];
  const fakeApplication = {
    async start() {
      calls.push("start");
    },
    async stop() {
      calls.push("stop");
    },
  };

  await runApplication(CONFIG, {
    logger: createLogFixture().logger,
    processObject,
    applicationFactory() {
      return fakeApplication;
    },
  });

  assert.deepEqual(calls, ["start", "stop"]);
  assert.equal(processObject.listenerCount("SIGINT"), 0);
  assert.equal(processObject.listenerCount("SIGTERM"), 0);
});

test("bot error handler logs only technical error identity", () => {
  const { logger, lines } = createLogFixture();
  const handler = createBotErrorHandler({ logger });
  const error = Object.assign(new Error("private submission body"), {
    code: "EUPDATE",
  });

  handler({
    error,
    ctx: {
      from: { id: 123456789, username: "private_user" },
      message: { text: "private submission body" },
    },
  });

  assert.deepEqual(JSON.parse(lines[0]), {
    timestamp: JSON.parse(lines[0]).timestamp,
    level: "error",
    event: "telegram.update_failed",
    operation: "process_update",
    errorName: "Error",
    errorCode: "EUPDATE",
  });
  assert.doesNotMatch(
    lines[0],
    /123456789|private_user|private submission body/u,
  );
});

test("fully composed application delivers an update through all layers", async () => {
  const { logger } = createLogFixture();
  const application = createApplication(CONFIG, { logger });
  const apiCalls = [];

  try {
    application.repositories.settings.connect({
      chatId: "-100500",
      title: "HR / ТУ",
      connectedBy: "100",
    });
    const preview = reachPreview(application.runtime.userFlow);
    application.bot.botInfo = {
      id: 999,
      is_bot: true,
      first_name: "Feedback Bot",
      username: "feedback_test_bot",
      can_join_groups: true,
      can_read_all_group_messages: false,
      supports_inline_queries: false,
    };
    application.bot.api.config.use(async (_previous, method, payload) => {
      apiCalls.push({ method, payload });

      if (method === "answerCallbackQuery") {
        return { ok: true, result: true };
      }

      const destination = method === "sendMessage";
      return {
        ok: true,
        result: {
          message_id: destination ? 700 : 10,
          date: 1_787_000_000,
          chat: destination
            ? { id: -100500, type: "supergroup", title: "HR / ТУ" }
            : { id: 500, type: "private", first_name: "User" },
          from: application.bot.botInfo,
          text: payload.text,
        },
      };
    });

    await application.bot.handleUpdate({
      update_id: 10,
      callback_query: {
        id: "callback-10",
        chat_instance: "instance-10",
        from: {
          id: 500,
          is_bot: false,
          first_name: "Private Name",
          username: "private_username",
        },
        message: {
          message_id: 10,
          date: 1_787_000_000,
          chat: { id: 500, type: "private", first_name: "Private Name" },
          from: application.bot.botInfo,
          text: "Предпросмотр",
        },
        data: formCallback("send", preview.draftToken, preview.revision),
      },
    });

    const destinationCall = apiCalls.find(({ method }) => method === "sendMessage");
    const stored = application.repositories.submissions.findByRequestKey(
      preview.requestKey,
    );

    assert.equal(stored.status, "sent");
    assert.equal(stored.telegramMessageId, 700);
    assert.equal(application.runtime.userFlow.getSession("500"), null);
    assert.doesNotMatch(
      destinationCall.payload.text,
      /private_username|Private Name|123456789/u,
    );
    assert.equal(apiCalls.at(-1).payload.text, messages.sent);
  } finally {
    await application.stop();
  }
});
