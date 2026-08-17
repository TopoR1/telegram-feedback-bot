import assert from "node:assert/strict";
import test from "node:test";

import { createBot } from "../src/bot.js";
import { closeDatabase, openDatabase } from "../src/db/database.js";
import { createAdminsRepository } from "../src/db/repositories/admins.js";
import { createSettingsRepository } from "../src/db/repositories/settings.js";
import { createSubmissionsRepository } from "../src/db/repositories/submissions.js";
import { createSessionStore } from "../src/flows/session-store.js";
import { createUserFlow } from "../src/flows/user-flow.js";
import {
  createAdminCallbackHandler,
  createChatAdminHandlers,
} from "../src/handlers/chat-admin.js";
import { createAdminService } from "../src/services/admin-service.js";
import {
  CHAT_RESULT,
  createChatService,
} from "../src/services/chat-service.js";

const ADMIN_ID = "100";
const BOT_ID = "999";

function createFixture(options = {}) {
  let tokenNumber = 0;
  let currentTime = options.currentTime ?? 1_000;
  const database = openDatabase(":memory:");
  const adminsRepository = createAdminsRepository(database);
  const settingsRepository = createSettingsRepository(database, {
    now: () => new Date("2026-08-17T12:00:00.000Z"),
  });
  const submissionsRepository = createSubmissionsRepository(database);
  const adminService = createAdminService({
    adminsRepository,
    superadminIds: [ADMIN_ID],
  });
  const chatService = createChatService({
    adminService,
    settingsRepository,
    submissionCounter: () => submissionsRepository.count(),
    tokenFactory: () => `confirmtoken${String(++tokenNumber).padStart(4, "0")}`,
    now: () => currentTime,
  });

  return {
    database,
    settingsRepository,
    submissionsRepository,
    adminService,
    chatService,
    setCurrentTime(value) {
      currentTime = value;
    },
  };
}

function allowedAccess(overrides = {}) {
  const calls = [];

  return {
    calls,
    access: {
      botId: BOT_ID,
      async getChatMember(chatId, botId) {
        calls.push({ method: "getChatMember", chatId, botId });
        return overrides.member ?? { status: "member" };
      },
      async probeSend(chatId) {
        calls.push({ method: "probeSend", chatId });

        if (overrides.probeError) {
          throw overrides.probeError;
        }

        return true;
      },
    },
  };
}

function connectInput(access, overrides = {}) {
  return {
    actorId: ADMIN_ID,
    chatId: "-100100",
    chatTitle: "HR / ТУ",
    chatType: "supergroup",
    ...access,
    ...overrides,
  };
}

function createContext(options = {}) {
  const calls = [];
  const ctx = {
    from: { id: options.fromId ?? Number(ADMIN_ID) },
    chat: {
      id: options.chatId ?? -100100,
      type: options.chatType ?? "supergroup",
      title: options.chatTitle ?? "HR / ТУ",
    },
    me: { id: Number(BOT_ID) },
    callbackQuery: options.callbackData
      ? { data: options.callbackData }
      : undefined,
    api: {
      async getChatMember(chatId, botId) {
        calls.push({ method: "getChatMember", chatId, botId });
        return options.member ?? { status: "member" };
      },
      async sendChatAction(chatId, action) {
        calls.push({ method: "sendChatAction", chatId, action });
        return true;
      },
    },
    async reply(text, extra = {}) {
      calls.push({ method: "reply", text, extra });
      return { message_id: calls.length };
    },
    async editMessageText(text, extra = {}) {
      calls.push({ method: "edit", text, extra });
      return { message_id: calls.length };
    },
    async answerCallbackQuery(extra) {
      calls.push({ method: "answer", extra });
      return true;
    },
  };

  return { ctx, calls };
}

test("/connect is restricted to app admins and group chats", async () => {
  const fixture = createFixture();
  const { access, calls } = allowedAccess();

  try {
    const unauthorized = await fixture.chatService.prepareConnect(
      connectInput(access, { actorId: "500" }),
    );
    const privateChat = await fixture.chatService.prepareConnect(
      connectInput(access, { chatType: "private" }),
    );

    assert.equal(unauthorized.status, CHAT_RESULT.UNAUTHORIZED);
    assert.equal(privateChat.status, CHAT_RESULT.INVALID_CHAT_TYPE);
    assert.deepEqual(calls, []);
    assert.equal(fixture.settingsRepository.getConnectedChat(), null);
  } finally {
    fixture.chatService.close();
    closeDatabase(fixture.database);
  }
});

test("connect verifies membership and send permission before persisting", async () => {
  const fixture = createFixture();
  const { access, calls } = allowedAccess();

  try {
    const result = await fixture.chatService.prepareConnect(connectInput(access));

    assert.equal(result.status, CHAT_RESULT.CONNECTED);
    assert.deepEqual(calls, [
      { method: "getChatMember", chatId: "-100100", botId: BOT_ID },
      { method: "probeSend", chatId: "-100100" },
    ]);
    assert.deepEqual(fixture.settingsRepository.getConnectedChat(), {
      destinationChatId: "-100100",
      destinationChatTitle: "HR / ТУ",
      connectedAt: "2026-08-17T12:00:00.000Z",
      connectedBy: ADMIN_ID,
    });

    const repeated = await fixture.chatService.prepareConnect(connectInput(access));
    assert.equal(repeated.status, CHAT_RESULT.ALREADY_CONNECTED);
  } finally {
    fixture.chatService.close();
    closeDatabase(fixture.database);
  }
});

test("missing bot permissions and API failures do not connect a chat", async () => {
  const fixture = createFixture();

  try {
    let access = allowedAccess({ member: { status: "kicked" } }).access;
    let result = await fixture.chatService.prepareConnect(connectInput(access));
    assert.equal(result.status, CHAT_RESULT.BOT_CANNOT_SEND);

    access = allowedAccess({
      probeError: Object.assign(new Error("forbidden"), { error_code: 403 }),
    }).access;
    result = await fixture.chatService.prepareConnect(connectInput(access));
    assert.equal(result.status, CHAT_RESULT.BOT_CANNOT_SEND);

    access = allowedAccess({ probeError: new Error("network unavailable") }).access;
    result = await fixture.chatService.prepareConnect(connectInput(access));
    assert.equal(result.status, CHAT_RESULT.BOT_CHECK_FAILED);
    assert.equal(fixture.settingsRepository.getConnectedChat(), null);
  } finally {
    fixture.chatService.close();
    closeDatabase(fixture.database);
  }
});

test("replacing a chat requires an owner-only, one-time confirmation", async () => {
  const fixture = createFixture();
  const { access } = allowedAccess();

  try {
    await fixture.chatService.prepareConnect(connectInput(access));
    const pending = await fixture.chatService.prepareConnect(
      connectInput(access, { chatId: "-100200", chatTitle: "Новый HR" }),
    );

    assert.equal(pending.status, CHAT_RESULT.REPLACE_CONFIRMATION_REQUIRED);
    assert.equal(
      fixture.settingsRepository.getConnectedChat().destinationChatId,
      "-100100",
    );
    assert.equal(
      (await fixture.chatService.confirm("200", pending.token, access)).status,
      CHAT_RESULT.FORBIDDEN_CONFIRMATION,
    );

    const confirmed = await fixture.chatService.confirm(
      ADMIN_ID,
      pending.token,
      access,
    );
    assert.equal(confirmed.status, CHAT_RESULT.REPLACED);
    assert.equal(confirmed.chat.destinationChatId, "-100200");
    assert.equal(
      (await fixture.chatService.confirm(ADMIN_ID, pending.token, access)).status,
      CHAT_RESULT.STALE_CONFIRMATION,
    );
  } finally {
    fixture.chatService.close();
    closeDatabase(fixture.database);
  }
});

test("cancelled or expired replacement leaves the current chat unchanged", async () => {
  const fixture = createFixture();
  const { access } = allowedAccess();

  try {
    await fixture.chatService.prepareConnect(connectInput(access));
    let pending = await fixture.chatService.prepareConnect(
      connectInput(access, { chatId: "-100200", chatTitle: "Новый HR" }),
    );
    assert.equal(
      fixture.chatService.cancel(ADMIN_ID, pending.token).status,
      CHAT_RESULT.CANCELLED,
    );

    pending = await fixture.chatService.prepareConnect(
      connectInput(access, { chatId: "-100300", chatTitle: "Ещё один HR" }),
    );
    fixture.setCurrentTime(301_001);

    assert.equal(
      (await fixture.chatService.confirm(ADMIN_ID, pending.token, access)).status,
      CHAT_RESULT.STALE_CONFIRMATION,
    );
    assert.equal(
      fixture.settingsRepository.getConnectedChat().destinationChatId,
      "-100100",
    );
  } finally {
    fixture.chatService.close();
    closeDatabase(fixture.database);
  }
});

test("disconnect requires confirmation and detects concurrent chat changes", async () => {
  const fixture = createFixture();
  const { access } = allowedAccess();

  try {
    assert.equal(
      fixture.chatService.prepareDisconnect(ADMIN_ID).status,
      CHAT_RESULT.NOT_CONNECTED,
    );

    await fixture.chatService.prepareConnect(connectInput(access));
    let pending = fixture.chatService.prepareDisconnect(ADMIN_ID);
    assert.equal(pending.status, CHAT_RESULT.DISCONNECT_CONFIRMATION_REQUIRED);
    assert.notEqual(fixture.settingsRepository.getConnectedChat(), null);

    fixture.settingsRepository.connect({
      chatId: "-100999",
      title: "Изменённый чат",
      connectedBy: ADMIN_ID,
    });
    assert.equal(
      (await fixture.chatService.confirm(ADMIN_ID, pending.token)).status,
      CHAT_RESULT.STALE_CONFIRMATION,
    );

    pending = fixture.chatService.prepareDisconnect(ADMIN_ID);
    assert.equal(
      (await fixture.chatService.confirm(ADMIN_ID, pending.token)).status,
      CHAT_RESULT.DISCONNECTED,
    );
    assert.equal(fixture.settingsRepository.getConnectedChat(), null);
  } finally {
    fixture.chatService.close();
    closeDatabase(fixture.database);
  }
});

test("status reports operational data without secrets", async () => {
  const fixture = createFixture();
  const { access } = allowedAccess();

  try {
    await fixture.chatService.prepareConnect(
      connectInput(access, { chatTitle: "HR <главный>" }),
    );
    fixture.submissionsRepository.create({
      requestKey: "status-request",
      pizzeria: "Апатиты",
      identityMode: "anonymous",
      message: "Текст",
    });

    assert.deepEqual(fixture.chatService.status(ADMIN_ID), {
      status: "ok",
      chat: fixture.settingsRepository.getConnectedChat(),
      adminCount: 1,
      submissionCount: 1,
    });
    assert.equal(
      fixture.chatService.status("500").status,
      CHAT_RESULT.UNAUTHORIZED,
    );

    const handlers = createChatAdminHandlers({ chatService: fixture.chatService });
    const context = createContext();
    await handlers.onStatus(context.ctx);
    const reply = context.calls.find(({ method }) => method === "reply");

    assert.match(reply.text, /HR &lt;главный&gt;/u);
    assert.match(reply.text, /Администраторов:<\/b> 1/u);
    assert.match(reply.text, /Обращений:<\/b> 1/u);
    assert.doesNotMatch(reply.text, /BOT_TOKEN|SUPERADMIN_IDS|status-request|Текст/u);
  } finally {
    fixture.chatService.close();
    closeDatabase(fixture.database);
  }
});

test("handlers show replacement buttons and process the confirmation callback", async () => {
  const fixture = createFixture();
  const handlers = createChatAdminHandlers({ chatService: fixture.chatService });
  const callbackHandler = createAdminCallbackHandler({
    chatService: fixture.chatService,
  });

  try {
    let context = createContext();
    await handlers.onConnect(context.ctx);
    assert.match(
      context.calls.find(({ method }) => method === "reply").text,
      /Чат подключён/u,
    );

    context = createContext({ chatId: -100200, chatTitle: "Новый HR" });
    await handlers.onConnect(context.ctx);
    const prompt = context.calls.find(({ method }) => method === "reply");
    const confirmData = prompt.extra.reply_markup.inline_keyboard[0][0].callback_data;
    assert.match(prompt.text, /Заменить его/u);

    context = createContext({
      chatId: -100200,
      chatTitle: "Новый HR",
      callbackData: confirmData,
    });
    await callbackHandler(context.ctx);

    assert.equal(
      fixture.settingsRepository.getConnectedChat().destinationChatId,
      "-100200",
    );
    assert.match(
      context.calls.find(({ method }) => method === "edit").text,
      /Чат подключён/u,
    );
  } finally {
    fixture.chatService.close();
    closeDatabase(fixture.database);
  }
});

test("grammY /connect route checks access and saves the group", async () => {
  const fixture = createFixture();
  const sessionStore = createSessionStore({ cleanupIntervalMs: 0 });
  const userFlow = createUserFlow({ sessionStore });
  const apiCalls = [];

  try {
    const bot = createBot({
      token: "123456789:abcdefghijklmnopqrstuvwxyz_123456789",
      userFlow,
      adminService: fixture.adminService,
      chatService: fixture.chatService,
    });
    bot.botInfo = {
      id: Number(BOT_ID),
      is_bot: true,
      first_name: "Feedback Bot",
      username: "feedback_test_bot",
      can_join_groups: true,
      can_read_all_group_messages: false,
      supports_inline_queries: false,
    };
    bot.api.config.use(async (_previous, method, payload) => {
      apiCalls.push({ method, payload });

      if (method === "getChatMember") {
        return { ok: true, result: { status: "member", user: bot.botInfo } };
      }

      if (method === "sendChatAction") {
        return { ok: true, result: true };
      }

      return {
        ok: true,
        result: {
          message_id: 100,
          date: 1_787_000_000,
          chat: { id: -100100, type: "supergroup", title: "HR / ТУ" },
          from: bot.botInfo,
          text: payload.text,
        },
      };
    });

    await bot.handleUpdate({
      update_id: 1,
      message: {
        message_id: 1,
        date: 1_787_000_000,
        chat: { id: -100100, type: "supergroup", title: "HR / ТУ" },
        from: { id: 100, is_bot: false, first_name: "Admin" },
        text: "/connect",
        entities: [{ type: "bot_command", offset: 0, length: 8 }],
      },
    });

    assert.deepEqual(
      apiCalls.map(({ method }) => method),
      ["getChatMember", "sendChatAction", "sendMessage"],
    );
    assert.equal(
      fixture.settingsRepository.getConnectedChat().destinationChatId,
      "-100100",
    );
  } finally {
    sessionStore.close();
    fixture.chatService.close();
    closeDatabase(fixture.database);
  }
});
