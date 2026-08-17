import assert from "node:assert/strict";
import test from "node:test";

import { createBot } from "../src/bot.js";
import { closeDatabase, openDatabase } from "../src/db/database.js";
import { createSettingsRepository } from "../src/db/repositories/settings.js";
import { createSubmissionsRepository } from "../src/db/repositories/submissions.js";
import { createRateLimiter } from "../src/flows/rate-limiter.js";
import { createSessionStore } from "../src/flows/session-store.js";
import { FORM_STATE, createUserFlow } from "../src/flows/user-flow.js";
import { createSubmissionHandler } from "../src/handlers/submission.js";
import {
  SUBMISSION_RESULT,
  createSubmissionService,
} from "../src/services/submission-service.js";
import { createLogger } from "../src/utils/logger.js";
import { messages } from "../src/ui/messages.js";
import { formCallback } from "../src/ui/keyboards.js";

const USER_ID = "123456789";

function createServiceFixture({ connected = true, logger } = {}) {
  const database = openDatabase(":memory:");
  const settingsRepository = createSettingsRepository(database, {
    now: () => new Date("2026-08-17T12:00:00.000Z"),
  });
  const submissionsRepository = createSubmissionsRepository(database, {
    now: () => new Date("2026-08-17T12:01:00.000Z"),
  });

  if (connected) {
    settingsRepository.connect({
      chatId: "-100500",
      title: "HR / ТУ",
      connectedBy: "100",
    });
  }

  const submissionService = createSubmissionService({
    submissionsRepository,
    settingsRepository,
    logger,
  });

  return {
    database,
    settingsRepository,
    submissionsRepository,
    submissionService,
  };
}

function anonymousDraft(overrides = {}) {
  return {
    requestKey: "request-1",
    pizzeria: "Апатиты-1",
    identityMode: "anonymous",
    fio: null,
    message: "Текст обращения",
    ...overrides,
  };
}

function createHandlerFixture({ connected = true, sendMessage } = {}) {
  let tokenNumber = 0;
  const serviceFixture = createServiceFixture({ connected });
  const sessionStore = createSessionStore({ cleanupIntervalMs: 0 });
  const userFlow = createUserFlow({
    sessionStore,
    tokenFactory: () => `drafttoken${String(++tokenNumber).padStart(6, "0")}`,
    requestKeyFactory: () => `handler-request-${tokenNumber}`,
  });
  const rateLimiter = createRateLimiter();
  const handler = createSubmissionHandler({
    userFlow,
    submissionService: serviceFixture.submissionService,
    rateLimiter,
  });
  const calls = [];
  const ctx = {
    from: { id: Number(USER_ID) },
    api: {
      async sendMessage(chatId, text, options) {
        calls.push({ method: "sendMessage", chatId, text, options });
        return sendMessage
          ? sendMessage(chatId, text, options)
          : { message_id: 700 };
      },
    },
    async answerCallbackQuery(extra) {
      calls.push({ method: "answer", extra });
      return true;
    },
    async editMessageText(text, extra = {}) {
      calls.push({ method: "edit", text, extra });
      return { message_id: 1 };
    },
    async reply(text, extra = {}) {
      calls.push({ method: "reply", text, extra });
      return { message_id: 2 };
    },
  };

  return {
    ...serviceFixture,
    sessionStore,
    userFlow,
    rateLimiter,
    handler,
    ctx,
    calls,
    close() {
      sessionStore.close();
      closeDatabase(serviceFixture.database);
    },
  };
}

function guard(session) {
  return {
    draftToken: session.draftToken,
    revision: session.revision,
  };
}

function reachPreview(userFlow, { named = false } = {}) {
  let session = userFlow.start(USER_ID).session;
  session = userFlow.handleText(USER_ID, "Апатиты-1").session;
  session = userFlow.chooseIdentity(
    USER_ID,
    named ? "named" : "anonymous",
    guard(session),
  ).session;

  if (named) {
    session = userFlow.handleText(USER_ID, "Иванов Иван").session;
  }

  return userFlow.handleText(USER_ID, "Текст обращения").session;
}

test("delivers and persists an anonymous submission without author Telegram data", async () => {
  const fixture = createServiceFixture();
  const calls = [];
  let rateLimitCalls = 0;

  try {
    const result = await fixture.submissionService.deliver({
      submission: {
        ...anonymousDraft(),
        telegramId: USER_ID,
        username: "private_username",
        firstName: "Секрет",
      },
      beforeSend() {
        rateLimitCalls += 1;
        return { allowed: true };
      },
      async sendMessage(chatId, text, options) {
        calls.push({ chatId, text, options });
        return { message_id: 77 };
      },
    });

    assert.equal(result.status, SUBMISSION_RESULT.SENT);
    assert.equal(result.submission.status, "sent");
    assert.equal(result.submission.telegramMessageId, 77);
    assert.equal(fixture.submissionsRepository.count(), 1);
    assert.equal(rateLimitCalls, 1);
    assert.equal(calls[0].chatId, "-100500");
    assert.equal(calls[0].options.parse_mode, "HTML");
    assert.match(calls[0].text, /Новое обращение #1/u);
    assert.match(calls[0].text, /Автор:<\/b> Анонимно/u);
    assert.doesNotMatch(
      calls[0].text,
      /123456789|private_username|Секрет/u,
    );

    const columns = fixture.database
      .prepare("PRAGMA table_info(submissions)")
      .all()
      .map(({ name }) => name);
    assert.ok(!columns.includes("telegram_id"));
    assert.ok(!columns.includes("username"));
  } finally {
    closeDatabase(fixture.database);
  }
});

test("named delivery uses only manually supplied FIO", async () => {
  const fixture = createServiceFixture();
  let deliveredText;

  try {
    const result = await fixture.submissionService.deliver({
      submission: anonymousDraft({
        identityMode: "named",
        fio: "Иванов & Петров",
      }),
      beforeSend: () => ({ allowed: true }),
      async sendMessage(_chatId, text) {
        deliveredText = text;
        return { message_id: 78 };
      },
    });

    assert.equal(result.status, SUBMISSION_RESULT.SENT);
    assert.match(deliveredText, /ФИО:<\/b> Иванов &amp; Петров/u);
  } finally {
    closeDatabase(fixture.database);
  }
});

test("missing destination preserves the draft without a DB row or rate-limit charge", async () => {
  const fixture = createServiceFixture({ connected: false });
  let sideEffects = 0;

  try {
    const result = await fixture.submissionService.deliver({
      submission: anonymousDraft(),
      beforeSend() {
        sideEffects += 1;
        return { allowed: true };
      },
      async sendMessage() {
        sideEffects += 1;
      },
    });

    assert.equal(result.status, SUBMISSION_RESULT.NO_CHAT);
    assert.equal(sideEffects, 0);
    assert.equal(fixture.submissionsRepository.count(), 0);
  } finally {
    closeDatabase(fixture.database);
  }
});

test("rate limit blocks before persistence and Telegram API", async () => {
  const fixture = createServiceFixture();
  let sendCalls = 0;

  try {
    const result = await fixture.submissionService.deliver({
      submission: anonymousDraft(),
      beforeSend: () => ({ allowed: false, retryAfterMs: 30_000 }),
      async sendMessage() {
        sendCalls += 1;
      },
    });

    assert.deepEqual(result, {
      status: SUBMISSION_RESULT.RATE_LIMITED,
      retryAfterMs: 30_000,
    });
    assert.equal(sendCalls, 0);
    assert.equal(fixture.submissionsRepository.count(), 0);
  } finally {
    closeDatabase(fixture.database);
  }
});

test("Telegram failure is persisted without a false success and can be retried", async () => {
  const logLines = [];
  const logger = createLogger({
    sink: { error: (line) => logLines.push(line) },
  });
  const fixture = createServiceFixture({ logger });
  let sendCalls = 0;
  const draft = anonymousDraft();

  try {
    const failed = await fixture.submissionService.deliver({
      submission: draft,
      beforeSend: () => ({ allowed: true }),
      async sendMessage() {
        sendCalls += 1;
        throw Object.assign(new Error("message text must stay private"), {
          error_code: 403,
        });
      },
    });

    assert.equal(failed.status, SUBMISSION_RESULT.SEND_FAILED);
    assert.equal(failed.submission.status, "failed");
    assert.equal(failed.errorCode, "TELEGRAM_403");
    assert.doesNotMatch(logLines[0], /Текст обращения|message text must stay private/u);

    const retried = await fixture.submissionService.deliver({
      submission: draft,
      beforeSend: () => ({ allowed: true }),
      async sendMessage() {
        sendCalls += 1;
        return { message_id: 80 };
      },
    });

    assert.equal(retried.status, SUBMISSION_RESULT.SENT);
    assert.equal(retried.submission.id, failed.submission.id);
    assert.equal(retried.submission.telegramMessageId, 80);
    assert.equal(sendCalls, 2);
    assert.equal(fixture.submissionsRepository.count(), 1);
  } finally {
    closeDatabase(fixture.database);
  }
});

test("parallel duplicate delivery creates one row and one Telegram request", async () => {
  const fixture = createServiceFixture();
  let releaseSend;
  let markStarted;
  let sendCalls = 0;
  const started = new Promise((resolve) => {
    markStarted = resolve;
  });
  const gate = new Promise((resolve) => {
    releaseSend = resolve;
  });
  const deliver = () => fixture.submissionService.deliver({
    submission: anonymousDraft(),
    beforeSend: () => ({ allowed: true }),
    async sendMessage() {
      sendCalls += 1;
      markStarted();
      await gate;
      return { message_id: 81 };
    },
  });

  try {
    const firstPromise = deliver();
    await started;
    const duplicate = await deliver();

    assert.equal(duplicate.status, SUBMISSION_RESULT.IN_PROGRESS);
    assert.equal(sendCalls, 1);
    assert.equal(fixture.submissionsRepository.count(), 1);

    releaseSend();
    const first = await firstPromise;
    assert.equal(first.status, SUBMISSION_RESULT.SENT);

    const afterSuccess = await deliver();
    assert.equal(afterSuccess.status, SUBMISSION_RESULT.ALREADY_SENT);
    assert.equal(sendCalls, 1);
  } finally {
    closeDatabase(fixture.database);
  }
});

test("successful callback clears the form only after Telegram confirms delivery", async () => {
  const fixture = createHandlerFixture();

  try {
    const preview = reachPreview(fixture.userFlow);
    await fixture.handler(fixture.ctx, {
      action: "send",
      guard: guard(preview),
    });

    assert.equal(fixture.userFlow.getSession(USER_ID), null);
    assert.equal(fixture.submissionsRepository.count(), 1);
    assert.equal(
      fixture.calls.filter(({ method }) => method === "sendMessage").length,
      1,
    );
    assert.equal(fixture.calls.at(-1).text, messages.sent);
  } finally {
    fixture.close();
  }
});

test("callback without a connected chat retains the complete form for retry", async () => {
  const fixture = createHandlerFixture({ connected: false });

  try {
    const preview = reachPreview(fixture.userFlow);
    await fixture.handler(fixture.ctx, {
      action: "send",
      guard: guard(preview),
    });
    const session = fixture.userFlow.getSession(USER_ID);

    assert.equal(session.state, FORM_STATE.SEND_FAILED);
    assert.equal(session.draft.message, "Текст обращения");
    assert.equal(fixture.submissionsRepository.count(), 0);
    assert.equal(fixture.calls.at(-1).text, messages.unavailable);
  } finally {
    fixture.close();
  }
});

test("callback failure retains the form and retry reuses the same submission", async () => {
  let shouldFail = true;
  const fixture = createHandlerFixture({
    sendMessage() {
      if (shouldFail) {
        throw Object.assign(new Error("forbidden"), { error_code: 403 });
      }

      return { message_id: 90 };
    },
  });

  try {
    const preview = reachPreview(fixture.userFlow, { named: true });
    await fixture.handler(fixture.ctx, {
      action: "send",
      guard: guard(preview),
    });
    let session = fixture.userFlow.getSession(USER_ID);

    assert.equal(session.state, FORM_STATE.SEND_FAILED);
    assert.equal(session.draft.fio, "Иванов Иван");
    assert.equal(fixture.calls.at(-1).text, messages.sendFailed);

    shouldFail = false;
    await fixture.handler(fixture.ctx, {
      action: "retry",
      guard: guard(session),
    });

    assert.equal(fixture.userFlow.getSession(USER_ID), null);
    assert.equal(fixture.submissionsRepository.count(), 1);
    assert.equal(
      fixture.submissionsRepository.findByRequestKey("handler-request-1").status,
      "sent",
    );
  } finally {
    fixture.close();
  }
});

test("duplicate callback while sending cannot trigger a second API request", async () => {
  let releaseSend;
  let markStarted;
  const started = new Promise((resolve) => {
    markStarted = resolve;
  });
  const gate = new Promise((resolve) => {
    releaseSend = resolve;
  });
  const fixture = createHandlerFixture({
    async sendMessage() {
      markStarted();
      await gate;
      return { message_id: 91 };
    },
  });

  try {
    const preview = reachPreview(fixture.userFlow);
    const oldGuard = guard(preview);
    const first = fixture.handler(fixture.ctx, {
      action: "send",
      guard: oldGuard,
    });
    await started;

    await fixture.handler(fixture.ctx, {
      action: "send",
      guard: oldGuard,
    });

    assert.equal(
      fixture.calls.filter(({ method }) => method === "sendMessage").length,
      1,
    );

    releaseSend();
    await first;
    assert.equal(fixture.submissionsRepository.count(), 1);
  } finally {
    fixture.close();
  }
});

test("grammY send callback persists, delivers and completes the form end to end", async () => {
  const fixture = createHandlerFixture();
  const apiCalls = [];

  try {
    const preview = reachPreview(fixture.userFlow);
    const bot = createBot({
      token: "999:abcdefghijklmnopqrstuvwxyz_123456789",
      userFlow: fixture.userFlow,
      submissionService: fixture.submissionService,
      rateLimiter: fixture.rateLimiter,
    });
    bot.botInfo = {
      id: 999,
      is_bot: true,
      first_name: "Feedback Bot",
      username: "feedback_test_bot",
      can_join_groups: true,
      can_read_all_group_messages: false,
      supports_inline_queries: false,
    };
    bot.api.config.use(async (_previous, method, payload) => {
      apiCalls.push({ method, payload });

      if (method === "answerCallbackQuery") {
        return { ok: true, result: true };
      }

      const destination = method === "sendMessage";
      return {
        ok: true,
        result: {
          message_id: destination ? 500 : 10,
          date: 1_787_000_000,
          chat: destination
            ? { id: -100500, type: "supergroup", title: "HR / ТУ" }
            : { id: Number(USER_ID), type: "private", first_name: "User" },
          from: bot.botInfo,
          text: payload.text,
        },
      };
    });

    await bot.handleUpdate({
      update_id: 50,
      callback_query: {
        id: "callback-50",
        chat_instance: "instance-1",
        from: {
          id: Number(USER_ID),
          is_bot: false,
          first_name: "User",
          username: "must_not_be_forwarded",
        },
        message: {
          message_id: 10,
          date: 1_787_000_000,
          chat: { id: Number(USER_ID), type: "private", first_name: "User" },
          from: bot.botInfo,
          text: "Предпросмотр",
        },
        data: formCallback("send", preview.draftToken, preview.revision),
      },
    });

    const destinationCall = apiCalls.find(({ method }) => method === "sendMessage");
    const stored = fixture.submissionsRepository.findByRequestKey(
      "handler-request-1",
    );

    assert.equal(destinationCall.payload.chat_id, "-100500");
    assert.doesNotMatch(
      destinationCall.payload.text,
      /123456789|must_not_be_forwarded/u,
    );
    assert.equal(stored.status, "sent");
    assert.equal(stored.telegramMessageId, 500);
    assert.equal(fixture.userFlow.getSession(USER_ID), null);
    assert.equal(apiCalls.at(-1).payload.text, messages.sent);
  } finally {
    fixture.close();
  }
});
