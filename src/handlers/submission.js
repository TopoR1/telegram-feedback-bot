import { FLOW_FAILURE } from "../flows/user-flow.js";
import { retryKeyboard, sentKeyboard, mainKeyboard } from "../ui/keyboards.js";
import { messages } from "../ui/messages.js";
import { SUBMISSION_RESULT } from "../services/submission-service.js";
import { editOrReply, renderSession } from "./user.js";

async function staleFlow(ctx, result, logger) {
  if (
    result.reason === FLOW_FAILURE.NO_SESSION
    || result.reason === FLOW_FAILURE.STALE
  ) {
    await ctx.answerCallbackQuery({
      text: messages.staleAction,
      show_alert: true,
    });
    return editOrReply(
      ctx,
      messages.welcome,
      { reply_markup: mainKeyboard },
      logger,
    );
  }

  await ctx.answerCallbackQuery({ text: messages.useButtons });

  if (result.session) {
    return renderSession(ctx, result.session, { edit: true, logger });
  }

  return undefined;
}

function failedKeyboard(session) {
  return retryKeyboard(session.draftToken, session.revision);
}

export function createSubmissionHandler({
  userFlow,
  submissionService,
  rateLimiter,
  logger,
}) {
  if (!userFlow || !submissionService || !rateLimiter) {
    throw new TypeError("userFlow, submissionService and rateLimiter are required");
  }

  return async function onSendAction(ctx, { action, guard }) {
    const transition = action === "retry"
      ? userFlow.retrySending(ctx.from.id, guard)
      : userFlow.beginSending(ctx.from.id, guard);

    if (!transition.ok) {
      return staleFlow(ctx, transition, logger);
    }

    const sendingGuard = {
      draftToken: transition.session.draftToken,
      revision: transition.session.revision,
    };

    await ctx.answerCallbackQuery();
    await renderSession(ctx, transition.session, { edit: true, logger });

    const delivery = await submissionService.deliver({
      submission: transition.submission,
      beforeSend: () => rateLimiter.consume(ctx.from.id),
      sendMessage: (chatId, text, options) =>
        ctx.api.sendMessage(chatId, text, options),
    });

    if (
      delivery.status === SUBMISSION_RESULT.SENT
      || delivery.status === SUBMISSION_RESULT.ALREADY_SENT
    ) {
      userFlow.completeSending(ctx.from.id, sendingGuard);
      return editOrReply(
        ctx,
        messages.sent,
        { reply_markup: sentKeyboard },
        logger,
      );
    }

    if (delivery.status === SUBMISSION_RESULT.IN_PROGRESS) {
      return undefined;
    }

    if (delivery.status === SUBMISSION_RESULT.PERSISTENCE_FAILED) {
      return editOrReply(ctx, messages.sendFailed, {}, logger);
    }

    const failed = userFlow.markSendFailed(ctx.from.id, sendingGuard);

    if (!failed.ok) {
      return undefined;
    }

    const text = delivery.status === SUBMISSION_RESULT.NO_CHAT
      ? messages.unavailable
      : delivery.status === SUBMISSION_RESULT.RATE_LIMITED
        ? messages.rateLimited
        : messages.sendFailed;

    return editOrReply(
      ctx,
      text,
      { reply_markup: failedKeyboard(failed.session) },
      logger,
    );
  };
}
