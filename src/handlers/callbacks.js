import { FLOW_FAILURE } from "../flows/user-flow.js";
import { CALLBACKS, helpKeyboard, mainKeyboard } from "../ui/keyboards.js";
import { messages } from "../ui/messages.js";
import { editOrReply, renderSession } from "./user.js";

const FORM_CALLBACK = /^f:([a-z_]+):([A-Za-z0-9_-]{8,32}):(\d+)$/u;

export function parseFormCallback(data) {
  const match = FORM_CALLBACK.exec(data);

  if (!match) {
    return null;
  }

  const revision = Number(match[3]);

  if (!Number.isSafeInteger(revision)) {
    return null;
  }

  return Object.freeze({
    action: match[1],
    guard: Object.freeze({
      draftToken: match[2],
      revision,
    }),
  });
}

async function answer(ctx, text, showAlert = false) {
  return ctx.answerCallbackQuery(
    text ? { text, show_alert: showAlert } : undefined,
  );
}

async function handleFlowResult(ctx, result, logger) {
  if (result.ok) {
    await answer(ctx);
    return renderSession(ctx, result.session, { edit: true, logger });
  }

  if (
    result.reason === FLOW_FAILURE.NO_SESSION
    || result.reason === FLOW_FAILURE.STALE
  ) {
    await answer(ctx, messages.staleAction, true);
    return editOrReply(
      ctx,
      messages.welcome,
      { reply_markup: mainKeyboard },
      logger,
    );
  }

  await answer(ctx, messages.useButtons);

  if (result.session) {
    return renderSession(ctx, result.session, { edit: true, logger });
  }

  return undefined;
}

export function createUserCallbackHandler({ userFlow, logger, onSendAction }) {
  if (!userFlow) {
    throw new TypeError("userFlow is required");
  }

  return async function userCallbackHandler(ctx, next) {
    const data = ctx.callbackQuery.data;

    if (!data.startsWith("f:")) {
      return next?.();
    }

    if (ctx.chat?.type !== "private") {
      return answer(ctx, messages.privateOnly, true);
    }

    if (data === CALLBACKS.START) {
      const result = userFlow.start(ctx.from.id);
      await answer(ctx);
      return renderSession(ctx, result.session, { edit: true, logger });
    }

    if (data === CALLBACKS.HELP) {
      await answer(ctx);
      return editOrReply(
        ctx,
        messages.howItWorks,
        { reply_markup: helpKeyboard },
        logger,
      );
    }

    if (data === CALLBACKS.MAIN) {
      await answer(ctx);
      return editOrReply(
        ctx,
        messages.welcome,
        { reply_markup: mainKeyboard },
        logger,
      );
    }

    const parsed = parseFormCallback(data);

    if (!parsed) {
      await answer(ctx, messages.staleAction, true);
      return undefined;
    }

    const { action, guard } = parsed;

    if (action === "send" || action === "retry") {
      if (onSendAction) {
        return onSendAction(ctx, { action, guard });
      }

      return answer(ctx, messages.unavailable, true);
    }

    if (action === "cancel") {
      const result = userFlow.cancel(ctx.from.id, guard);

      if (!result.ok) {
        return handleFlowResult(ctx, result, logger);
      }

      await answer(ctx);
      return editOrReply(
        ctx,
        messages.cancelled,
        { reply_markup: mainKeyboard },
        logger,
      );
    }

    const actions = {
      anonymous: () => userFlow.chooseIdentity(ctx.from.id, "anonymous", guard),
      named: () => userFlow.chooseIdentity(ctx.from.id, "named", guard),
      edit: () => userFlow.openEdit(ctx.from.id, guard),
      edit_pizzeria: () => userFlow.selectEditField(ctx.from.id, "pizzeria", guard),
      edit_identity: () => userFlow.selectEditField(ctx.from.id, "identity", guard),
      edit_message: () => userFlow.selectEditField(ctx.from.id, "message", guard),
      back: () => userFlow.back(ctx.from.id, guard),
    };
    const actionHandler = actions[action];

    if (!actionHandler) {
      await answer(ctx, messages.staleAction, true);
      return undefined;
    }

    return handleFlowResult(ctx, actionHandler(), logger);
  };
}

export function registerUserCallbacks(bot, dependencies) {
  const handler = createUserCallbackHandler(dependencies);
  bot.on("callback_query:data", handler);
  return handler;
}
