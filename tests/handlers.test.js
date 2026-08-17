import assert from "node:assert/strict";
import test from "node:test";

import { Bot } from "grammy";

import { createBot } from "../src/bot.js";
import { createSessionStore } from "../src/flows/session-store.js";
import { FORM_STATE, createUserFlow } from "../src/flows/user-flow.js";
import {
  createUserCallbackHandler,
  parseFormCallback,
} from "../src/handlers/callbacks.js";
import { createUserHandlers } from "../src/handlers/user.js";
import { CALLBACKS, formCallback } from "../src/ui/keyboards.js";
import { messages } from "../src/ui/messages.js";

const USER_ID = 123456789;

function createFixture() {
  let sequence = 0;
  const sessionStore = createSessionStore({ cleanupIntervalMs: 0 });
  const userFlow = createUserFlow({
    sessionStore,
    tokenFactory: () => `drafttoken${String(++sequence).padStart(6, "0")}`,
    requestKeyFactory: () => `request-${sequence}`,
    now: () => new Date("2026-08-17T12:00:00.000Z"),
  });
  const handlers = createUserHandlers({ userFlow });
  const callbackHandler = createUserCallbackHandler({ userFlow });

  return { sessionStore, userFlow, handlers, callbackHandler };
}

function createContext(options = {}) {
  const calls = [];
  const ctx = {
    from: { id: options.userId ?? USER_ID },
    chat: { type: options.chatType ?? "private" },
    message: options.text === undefined ? undefined : { text: options.text },
    callbackQuery: options.callbackData === undefined
      ? undefined
      : { data: options.callbackData },
    async reply(text, extra = {}) {
      calls.push({ method: "reply", text, extra });
      return { message_id: calls.length };
    },
    async editMessageText(text, extra = {}) {
      if (options.editFails) {
        throw Object.assign(new Error("edit failed"), { code: "EDIT_FAILED" });
      }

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

function guard(session) {
  return {
    draftToken: session.draftToken,
    revision: session.revision,
  };
}

function dynamicCallback(action, session) {
  return formCallback(action, session.draftToken, session.revision);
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

test("/start resets an active form and shows a compact main menu", async () => {
  const { sessionStore, userFlow, handlers } = createFixture();

  try {
    userFlow.start(USER_ID);
    userFlow.handleText(USER_ID, "Апатиты");
    const { ctx, calls } = createContext();

    await handlers.onStart(ctx);

    assert.equal(userFlow.getSession(USER_ID), null);
    assert.equal(calls[0].text, messages.welcome);
    assert.equal(
      calls[0].extra.reply_markup.inline_keyboard[0][0].callback_data,
      CALLBACKS.START,
    );
  } finally {
    sessionStore.close();
  }
});

test("user form is refused in a group without changing a private session", async () => {
  const { sessionStore, userFlow, handlers } = createFixture();

  try {
    const active = userFlow.start(USER_ID).session;
    const { ctx, calls } = createContext({ chatType: "supergroup" });

    await handlers.onStart(ctx);

    assert.equal(calls[0].text, messages.privateOnly);
    assert.equal(userFlow.getSession(USER_ID), active);
  } finally {
    sessionStore.close();
  }
});

test("ordinary group messages are ignored by the private form catch-all", async () => {
  const { sessionStore, handlers } = createFixture();

  try {
    const text = createContext({ chatType: "supergroup", text: "Обычное сообщение" });
    const sticker = createContext({ chatType: "supergroup" });

    await handlers.onText(text.ctx);
    await handlers.onUnsupportedMessage(sticker.ctx);

    assert.deepEqual(text.calls, []);
    assert.deepEqual(sticker.calls, []);
  } finally {
    sessionStore.close();
  }
});

test("/id returns only the requesting user's Telegram ID", async () => {
  const { sessionStore, handlers } = createFixture();

  try {
    const { ctx, calls } = createContext({ userId: 987654321 });
    await handlers.onId(ctx);

    assert.equal(calls[0].text, "Ваш Telegram ID: <code>987654321</code>");
    assert.equal(calls[0].extra.parse_mode, "HTML");
  } finally {
    sessionStore.close();
  }
});

test("anonymous form reaches an escaped HTML preview through Telegram handlers", async () => {
  const { sessionStore, userFlow, handlers, callbackHandler } = createFixture();

  try {
    let callback = createContext({ callbackData: CALLBACKS.START });
    await callbackHandler(callback.ctx);
    assert.equal(userFlow.getSession(USER_ID).state, FORM_STATE.WAITING_PIZZERIA);
    assert.equal(callback.calls.at(-1).text, messages.askPizzeria);

    let text = createContext({ text: "<b>Апатиты-1</b>" });
    await handlers.onText(text.ctx);
    let session = userFlow.getSession(USER_ID);
    assert.equal(session.state, FORM_STATE.WAITING_IDENTITY);

    callback = createContext({
      callbackData: dynamicCallback("anonymous", session),
    });
    await callbackHandler(callback.ctx);
    session = userFlow.getSession(USER_ID);
    assert.equal(session.state, FORM_STATE.WAITING_MESSAGE);

    text = createContext({ text: "Нужна помощь <script>" });
    await handlers.onText(text.ctx);
    const preview = text.calls.at(-1);

    assert.equal(userFlow.getSession(USER_ID).state, FORM_STATE.PREVIEW);
    assert.equal(preview.extra.parse_mode, "HTML");
    assert.match(preview.text, /&lt;b&gt;Апатиты-1&lt;\/b&gt;/u);
    assert.match(preview.text, /Нужна помощь &lt;script&gt;/u);
  } finally {
    sessionStore.close();
  }
});

test("named form requests manually entered FIO and rejects unsupported content", async () => {
  const { sessionStore, userFlow, handlers, callbackHandler } = createFixture();

  try {
    let session = userFlow.start(USER_ID).session;
    session = userFlow.handleText(USER_ID, "Апатиты").session;
    const callback = createContext({
      callbackData: dynamicCallback("named", session),
    });
    await callbackHandler(callback.ctx);

    assert.equal(userFlow.getSession(USER_ID).state, FORM_STATE.WAITING_FIO);

    const sticker = createContext();
    await handlers.onUnsupportedMessage(sticker.ctx);
    assert.equal(sticker.calls[0].text, "ФИО нужно отправить текстом.");

    const fio = createContext({ text: "Иванов Иван" });
    await handlers.onText(fio.ctx);
    assert.equal(userFlow.getSession(USER_ID).draft.fio, "Иванов Иван");

    const document = createContext();
    await handlers.onUnsupportedMessage(document.ctx);
    assert.equal(document.calls[0].text, messages.textOnly);
  } finally {
    sessionStore.close();
  }
});

test("invalid text returns a field-specific error and preserves the state", async () => {
  const { sessionStore, userFlow, handlers } = createFixture();

  try {
    const started = userFlow.start(USER_ID).session;
    const { ctx, calls } = createContext({ text: " " });

    await handlers.onText(ctx);

    assert.equal(calls[0].text, "Название пиццерии не может быть пустым.");
    assert.equal(userFlow.getSession(USER_ID), started);
  } finally {
    sessionStore.close();
  }
});

test("callback editing changes only the selected field", async () => {
  const { sessionStore, userFlow, handlers, callbackHandler } = createFixture();

  try {
    let session = reachPreview(userFlow, { named: true });
    let callback = createContext({ callbackData: dynamicCallback("edit", session) });
    await callbackHandler(callback.ctx);
    session = userFlow.getSession(USER_ID);

    callback = createContext({
      callbackData: dynamicCallback("edit_pizzeria", session),
    });
    await callbackHandler(callback.ctx);

    const text = createContext({ text: "Москва 0-27" });
    await handlers.onText(text.ctx);
    session = userFlow.getSession(USER_ID);

    assert.equal(session.state, FORM_STATE.PREVIEW);
    assert.equal(session.draft.pizzeria, "Москва 0-27");
    assert.equal(session.draft.fio, "Иванов Иван");
    assert.equal(session.draft.message, "Текст обращения");
  } finally {
    sessionStore.close();
  }
});

test("stale callback displays an alert and cannot cancel a newer form", async () => {
  const { sessionStore, userFlow, callbackHandler } = createFixture();

  try {
    const oldSession = userFlow.start(USER_ID).session;
    const current = userFlow.start(USER_ID).session;
    const callback = createContext({
      callbackData: dynamicCallback("cancel", oldSession),
    });

    await callbackHandler(callback.ctx);

    const alert = callback.calls.find(({ method }) => method === "answer");
    assert.equal(alert.extra.text, messages.staleAction);
    assert.equal(alert.extra.show_alert, true);
    assert.equal(userFlow.getSession(USER_ID), current);
  } finally {
    sessionStore.close();
  }
});

test("send callback remains non-destructive until a delivery handler is connected", async () => {
  const { sessionStore, userFlow, callbackHandler } = createFixture();

  try {
    const preview = reachPreview(userFlow);
    const callback = createContext({ callbackData: dynamicCallback("send", preview) });

    await callbackHandler(callback.ctx);

    assert.equal(callback.calls[0].extra.text, messages.unavailable);
    assert.equal(callback.calls[0].extra.show_alert, true);
    assert.equal(userFlow.getSession(USER_ID), preview);
  } finally {
    sessionStore.close();
  }
});

test("non-user callbacks are passed to the next middleware", async () => {
  const { sessionStore, callbackHandler } = createFixture();
  let nextCalls = 0;

  try {
    const { ctx } = createContext({ callbackData: "admin:connect" });
    await callbackHandler(ctx, async () => {
      nextCalls += 1;
    });

    assert.equal(nextCalls, 1);
    assert.equal(parseFormCallback("f:send:bad token:1"), null);
  } finally {
    sessionStore.close();
  }
});

test("bot factory creates a grammY Bot with user dependencies", () => {
  const { sessionStore, userFlow } = createFixture();

  try {
    const bot = createBot({
      token: "123456789:abcdefghijklmnopqrstuvwxyz_123456789",
      userFlow,
    });

    assert.ok(bot instanceof Bot);
  } finally {
    sessionStore.close();
  }
});

test("grammY routes a real /start update without contacting Telegram", async () => {
  const { sessionStore, userFlow } = createFixture();
  const apiCalls = [];

  try {
    const bot = createBot({
      token: "123456789:abcdefghijklmnopqrstuvwxyz_123456789",
      userFlow,
    });
    bot.botInfo = {
      id: 123456789,
      is_bot: true,
      first_name: "Feedback Bot",
      username: "feedback_test_bot",
      can_join_groups: true,
      can_read_all_group_messages: false,
      supports_inline_queries: false,
    };
    bot.api.config.use(async (_previous, method, payload) => {
      apiCalls.push({ method, payload });
      return {
        ok: true,
        result: {
          message_id: 100,
          date: 1_787_000_000,
          chat: { id: USER_ID, type: "private", first_name: "User" },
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
        chat: { id: USER_ID, type: "private", first_name: "User" },
        from: { id: USER_ID, is_bot: false, first_name: "User" },
        text: "/start",
        entities: [{ type: "bot_command", offset: 0, length: 6 }],
      },
    });

    assert.equal(apiCalls.length, 1);
    assert.equal(apiCalls[0].method, "sendMessage");
    assert.equal(apiCalls[0].payload.text, messages.welcome);
  } finally {
    sessionStore.close();
  }
});
