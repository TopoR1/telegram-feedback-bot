import { FLOW_FAILURE, FORM_STATE } from "../flows/user-flow.js";
import {
  cancelKeyboard,
  editInputKeyboard,
  editKeyboard,
  identityKeyboard,
  mainKeyboard,
  previewKeyboard,
  retryKeyboard,
} from "../ui/keyboards.js";
import { messages, validationErrorMessage } from "../ui/messages.js";
import { formatSubmissionPreview } from "../ui/submission-format.js";
import { VALIDATION_ERROR } from "../utils/validation.js";

function formKeyboard(session, factory) {
  return factory(session.draftToken, session.revision);
}

export function screenForSession(session) {
  switch (session.state) {
    case FORM_STATE.WAITING_PIZZERIA:
      return {
        text: messages.askPizzeria,
        options: { reply_markup: formKeyboard(session, cancelKeyboard) },
      };
    case FORM_STATE.WAITING_IDENTITY:
    case FORM_STATE.EDITING_IDENTITY:
      return {
        text: messages.askIdentity,
        options: { reply_markup: formKeyboard(session, identityKeyboard) },
      };
    case FORM_STATE.WAITING_FIO:
      return {
        text: messages.askFio,
        options: { reply_markup: formKeyboard(session, cancelKeyboard) },
      };
    case FORM_STATE.WAITING_MESSAGE:
      return {
        text: messages.askMessage,
        options: { reply_markup: formKeyboard(session, cancelKeyboard) },
      };
    case FORM_STATE.PREVIEW:
      return {
        text: formatSubmissionPreview(session.draft),
        options: {
          parse_mode: "HTML",
          reply_markup: formKeyboard(session, previewKeyboard),
        },
      };
    case FORM_STATE.EDIT_MENU:
      return {
        text: messages.editField,
        options: { reply_markup: formKeyboard(session, editKeyboard) },
      };
    case FORM_STATE.EDITING_PIZZERIA:
      return {
        text: messages.askPizzeria,
        options: { reply_markup: formKeyboard(session, editInputKeyboard) },
      };
    case FORM_STATE.EDITING_FIO:
      return {
        text: messages.askFio,
        options: { reply_markup: formKeyboard(session, editInputKeyboard) },
      };
    case FORM_STATE.EDITING_MESSAGE:
      return {
        text: messages.askMessage,
        options: { reply_markup: formKeyboard(session, editInputKeyboard) },
      };
    case FORM_STATE.SENDING:
      return { text: messages.sending, options: {} };
    case FORM_STATE.SEND_FAILED:
      return {
        text: messages.sendFailed,
        options: { reply_markup: formKeyboard(session, retryKeyboard) },
      };
    default:
      return { text: messages.welcome, options: { reply_markup: mainKeyboard } };
  }
}

export async function editOrReply(ctx, text, options, logger) {
  try {
    return await ctx.editMessageText(text, options);
  } catch (error) {
    logger?.warn("telegram.edit_failed", {
      operation: "edit_form_message",
      error,
    });
    return ctx.reply(text, options);
  }
}

export async function renderSession(ctx, session, options = {}) {
  const screen = screenForSession(session);

  if (options.edit) {
    return editOrReply(ctx, screen.text, screen.options, options.logger);
  }

  return ctx.reply(screen.text, screen.options);
}

function validationFieldForState(state) {
  switch (state) {
    case FORM_STATE.WAITING_PIZZERIA:
    case FORM_STATE.EDITING_PIZZERIA:
      return "pizzeria";
    case FORM_STATE.WAITING_FIO:
    case FORM_STATE.EDITING_FIO:
      return "fio";
    case FORM_STATE.WAITING_MESSAGE:
    case FORM_STATE.EDITING_MESSAGE:
      return "message";
    default:
      return null;
  }
}

export function createUserHandlers({ userFlow, logger }) {
  if (!userFlow) {
    throw new TypeError("userFlow is required");
  }

  return Object.freeze({
    async onStart(ctx) {
      if (ctx.chat?.type !== "private") {
        return ctx.reply(messages.privateOnly);
      }

      userFlow.cancel(ctx.from.id);
      return ctx.reply(messages.welcome, { reply_markup: mainKeyboard });
    },

    async onId(ctx) {
      return ctx.reply(`Ваш Telegram ID: <code>${ctx.from.id}</code>`, {
        parse_mode: "HTML",
      });
    },

    async onText(ctx) {
      if (ctx.chat?.type !== "private") {
        return undefined;
      }

      const session = userFlow.getSession(ctx.from.id);

      if (!session) {
        return ctx.reply(messages.welcome, { reply_markup: mainKeyboard });
      }

      if (ctx.message.text.startsWith("/")) {
        return ctx.reply(messages.useButtons, {
          reply_markup: screenForSession(session).options.reply_markup,
        });
      }

      const result = userFlow.handleText(ctx.from.id, ctx.message.text);

      if (result.ok) {
        return renderSession(ctx, result.session);
      }

      if (result.reason === FLOW_FAILURE.VALIDATION) {
        return ctx.reply(
          validationErrorMessage(result.field, result.validation),
          { reply_markup: screenForSession(result.session).options.reply_markup },
        );
      }

      if (result.session) {
        return renderSession(ctx, result.session);
      }

      return ctx.reply(messages.welcome, { reply_markup: mainKeyboard });
    },

    async onUnsupportedMessage(ctx) {
      if (ctx.chat?.type !== "private") {
        return undefined;
      }

      const session = userFlow.getSession(ctx.from.id);

      if (!session) {
        return ctx.reply(messages.welcome, { reply_markup: mainKeyboard });
      }

      const field = validationFieldForState(session.state);
      const text = field === "message"
        ? messages.textOnly
        : field
          ? validationErrorMessage(field, { code: VALIDATION_ERROR.NOT_TEXT })
          : messages.useButtons;

      return ctx.reply(text, {
        reply_markup: screenForSession(session).options.reply_markup,
      });
    },

    logger,
  });
}

export function registerUserHandlers(bot, dependencies) {
  const handlers = createUserHandlers(dependencies);

  bot.command("start", handlers.onStart);
  bot.command("id", handlers.onId);
  bot.on("message:text", handlers.onText);
  bot.on("message", handlers.onUnsupportedMessage);

  return handlers;
}
