import { CHAT_RESULT } from "../services/chat-service.js";
import { escapeHtml } from "../utils/escape-html.js";
import { adminConfirmationKeyboard } from "../ui/keyboards.js";
import { editOrReply } from "./user.js";

const ADMIN_CALLBACK = /^a:(confirm|cancel):([A-Za-z0-9_-]{8,32})$/u;

const TEXT = Object.freeze({
  unauthorized: "⛔ Команда доступна только администраторам.",
  connectInGroup: "⚠️ Команду /connect нужно выполнить в группе или супергруппе.",
  connected: "✅ Чат подключён. Новые обращения будут поступать сюда.",
  alreadyConnected: "ℹ️ Этот чат уже подключён для получения обращений.",
  replacePrompt: "Сейчас уже подключён другой чат. Заменить его на этот?",
  botCannotSend:
    "⚠️ Бот не может отправлять сообщения в этот чат. Проверьте его права.",
  botCheckFailed:
    "⚠️ Не удалось проверить доступ бота к чату. Попробуйте немного позже.",
  disconnectPrompt: "Отключить текущий чат от получения обращений?",
  disconnected: "✅ Чат отключён.",
  notConnected: "ℹ️ Чат для получения обращений пока не подключён.",
  cancelled: "❌ Действие отменено.",
  stale: "Это подтверждение уже неактуально.",
  forbidden: "Подтвердить действие может только администратор, который его начал.",
});

function botAccess(ctx) {
  return {
    botId: ctx.me?.id,
    getChatMember: (chatId, botId) => ctx.api.getChatMember(chatId, botId),
    probeSend: (chatId) => ctx.api.sendChatAction(chatId, "typing"),
  };
}

function parseAdminCallback(data) {
  const match = ADMIN_CALLBACK.exec(data);
  return match ? { action: match[1], token: match[2] } : null;
}

function replyForAccessFailure(ctx, result, logger) {
  if (result.status === CHAT_RESULT.BOT_CHECK_FAILED) {
    logger?.warn("telegram.chat_access_check_failed", {
      operation: "check_destination_chat",
      error: result.error,
    });
    return ctx.reply(TEXT.botCheckFailed);
  }

  return ctx.reply(TEXT.botCannotSend);
}

function statusText(result) {
  const lines = [
    "✅ <b>Бот работает</b>",
    "",
  ];

  if (result.chat) {
    lines.push(
      "📨 <b>Чат:</b> подключён",
      `🏷 <b>Название:</b> ${escapeHtml(result.chat.destinationChatTitle)}`,
      `🆔 <b>Chat ID:</b> <code>${result.chat.destinationChatId}</code>`,
    );
  } else {
    lines.push("📨 <b>Чат:</b> не подключён");
  }

  lines.push(
    `👥 <b>Администраторов:</b> ${result.adminCount}`,
    `📩 <b>Обращений:</b> ${result.submissionCount}`,
  );

  return lines.join("\n");
}

export function createChatAdminHandlers({ chatService, logger }) {
  if (!chatService) {
    throw new TypeError("chatService is required");
  }

  return Object.freeze({
    async onConnect(ctx) {
      const result = await chatService.prepareConnect({
        actorId: ctx.from?.id,
        chatId: ctx.chat?.id,
        chatTitle: ctx.chat?.title,
        chatType: ctx.chat?.type,
        ...botAccess(ctx),
      });

      switch (result.status) {
        case CHAT_RESULT.UNAUTHORIZED:
          return ctx.reply(TEXT.unauthorized);
        case CHAT_RESULT.INVALID_CHAT_TYPE:
          return ctx.reply(TEXT.connectInGroup);
        case CHAT_RESULT.BOT_CANNOT_SEND:
        case CHAT_RESULT.BOT_CHECK_FAILED:
          return replyForAccessFailure(ctx, result, logger);
        case CHAT_RESULT.CONNECTED:
          return ctx.reply(TEXT.connected);
        case CHAT_RESULT.ALREADY_CONNECTED:
          return ctx.reply(TEXT.alreadyConnected);
        case CHAT_RESULT.REPLACE_CONFIRMATION_REQUIRED:
          return ctx.reply(TEXT.replacePrompt, {
            reply_markup: adminConfirmationKeyboard(result.token, "✅ Заменить"),
          });
        default:
          throw new Error(`Unsupported connect result: ${result.status}`);
      }
    },

    async onDisconnect(ctx) {
      const result = chatService.prepareDisconnect(ctx.from?.id);

      switch (result.status) {
        case CHAT_RESULT.UNAUTHORIZED:
          return ctx.reply(TEXT.unauthorized);
        case CHAT_RESULT.NOT_CONNECTED:
          return ctx.reply(TEXT.notConnected);
        case CHAT_RESULT.DISCONNECT_CONFIRMATION_REQUIRED:
          return ctx.reply(TEXT.disconnectPrompt, {
            reply_markup: adminConfirmationKeyboard(result.token, "✅ Отключить"),
          });
        default:
          throw new Error(`Unsupported disconnect result: ${result.status}`);
      }
    },

    async onStatus(ctx) {
      const result = chatService.status(ctx.from?.id);

      if (result.status === CHAT_RESULT.UNAUTHORIZED) {
        return ctx.reply(TEXT.unauthorized);
      }

      return ctx.reply(statusText(result), { parse_mode: "HTML" });
    },
  });
}

export function createAdminCallbackHandler({ chatService, logger }) {
  if (!chatService) {
    throw new TypeError("chatService is required");
  }

  return async function adminCallbackHandler(ctx, next) {
    const parsed = parseAdminCallback(ctx.callbackQuery.data);

    if (!parsed) {
      return next?.();
    }

    const result = parsed.action === "confirm"
      ? await chatService.confirm(ctx.from?.id, parsed.token, botAccess(ctx))
      : chatService.cancel(ctx.from?.id, parsed.token);

    switch (result.status) {
      case CHAT_RESULT.REPLACED:
        await ctx.answerCallbackQuery();
        return editOrReply(ctx, TEXT.connected, {}, logger);
      case CHAT_RESULT.DISCONNECTED:
        await ctx.answerCallbackQuery();
        return editOrReply(ctx, TEXT.disconnected, {}, logger);
      case CHAT_RESULT.CANCELLED:
        await ctx.answerCallbackQuery();
        return editOrReply(ctx, TEXT.cancelled, {}, logger);
      case CHAT_RESULT.BOT_CANNOT_SEND:
        return ctx.answerCallbackQuery({
          text: TEXT.botCannotSend,
          show_alert: true,
        });
      case CHAT_RESULT.BOT_CHECK_FAILED:
        logger?.warn("telegram.chat_access_check_failed", {
          operation: "confirm_destination_chat",
          error: result.error,
        });
        return ctx.answerCallbackQuery({
          text: TEXT.botCheckFailed,
          show_alert: true,
        });
      case CHAT_RESULT.UNAUTHORIZED:
        return ctx.answerCallbackQuery({
          text: TEXT.unauthorized,
          show_alert: true,
        });
      case CHAT_RESULT.FORBIDDEN_CONFIRMATION:
        return ctx.answerCallbackQuery({
          text: TEXT.forbidden,
          show_alert: true,
        });
      case CHAT_RESULT.STALE_CONFIRMATION:
        return ctx.answerCallbackQuery({
          text: TEXT.stale,
          show_alert: true,
        });
      default:
        throw new Error(`Unsupported confirmation result: ${result.status}`);
    }
  };
}

export function registerChatAdminHandlers(bot, dependencies) {
  const handlers = createChatAdminHandlers(dependencies);

  bot.command("connect", handlers.onConnect);
  bot.command("disconnect", handlers.onDisconnect);
  bot.command("status", handlers.onStatus);

  return handlers;
}

export function registerAdminCallbacks(bot, dependencies) {
  const handler = createAdminCallbackHandler(dependencies);
  bot.on("callback_query:data", handler);
  return handler;
}
