import { formatSubmissionForChat } from "../ui/submission-format.js";

export const SUBMISSION_RESULT = Object.freeze({
  SENT: "sent",
  ALREADY_SENT: "already_sent",
  IN_PROGRESS: "in_progress",
  NO_CHAT: "no_chat",
  RATE_LIMITED: "rate_limited",
  SEND_FAILED: "send_failed",
  PERSISTENCE_FAILED: "persistence_failed",
});

function result(status, extra = {}) {
  return Object.freeze({ status, ...extra });
}

function technicalErrorCode(error) {
  if (typeof error?.error_code === "number") {
    return `TELEGRAM_${error.error_code}`;
  }

  if (typeof error?.code === "string" && /^[A-Za-z0-9_-]+$/u.test(error.code)) {
    return error.code.slice(0, 100).toUpperCase();
  }

  return "TELEGRAM_SEND_FAILED";
}

export function createSubmissionService({
  submissionsRepository,
  settingsRepository,
  logger,
}) {
  if (!submissionsRepository) {
    throw new TypeError("submissionsRepository is required");
  }

  if (!settingsRepository) {
    throw new TypeError("settingsRepository is required");
  }

  return Object.freeze({
    async deliver({ submission, sendMessage, beforeSend }) {
      const destination = settingsRepository.getConnectedChat();

      if (!destination) {
        return result(SUBMISSION_RESULT.NO_CHAT);
      }

      let stored = submissionsRepository.findByRequestKey(submission.requestKey);

      if (stored?.status === "sent") {
        return result(SUBMISSION_RESULT.ALREADY_SENT, { submission: stored });
      }

      if (stored?.status === "pending") {
        return result(SUBMISSION_RESULT.IN_PROGRESS, { submission: stored });
      }

      const rateLimit = beforeSend?.();

      if (rateLimit && !rateLimit.allowed) {
        return result(SUBMISSION_RESULT.RATE_LIMITED, {
          retryAfterMs: rateLimit.retryAfterMs,
        });
      }

      if (typeof sendMessage !== "function") {
        throw new TypeError("sendMessage is required");
      }

      if (stored?.status === "failed") {
        stored = submissionsRepository.markPending(stored.id);
      } else {
        stored = submissionsRepository.create(submission);
      }

      let telegramMessage;

      try {
        telegramMessage = await sendMessage(
          destination.destinationChatId,
          formatSubmissionForChat(stored),
          { parse_mode: "HTML" },
        );

        if (!Number.isSafeInteger(telegramMessage?.message_id)) {
          throw Object.assign(new Error("Telegram response has no message_id"), {
            code: "INVALID_TELEGRAM_RESPONSE",
          });
        }
      } catch (error) {
        const errorCode = technicalErrorCode(error);
        const failed = submissionsRepository.markFailed(stored.id, { errorCode });

        logger?.error("submission.send_failed", {
          operation: "send_submission",
          submissionId: stored.id,
          chatId: destination.destinationChatId,
          retryable: true,
          error,
          errorCode,
        });

        return result(SUBMISSION_RESULT.SEND_FAILED, {
          submission: failed,
          errorCode,
        });
      }

      try {
        const sent = submissionsRepository.markSent(stored.id, {
          telegramMessageId: telegramMessage.message_id,
        });

        return result(SUBMISSION_RESULT.SENT, { submission: sent });
      } catch (error) {
        logger?.error("submission.persistence_failed", {
          operation: "mark_submission_sent",
          submissionId: stored.id,
          chatId: destination.destinationChatId,
          retryable: false,
          error,
        });

        return result(SUBMISSION_RESULT.PERSISTENCE_FAILED, {
          submission: stored,
        });
      }
    },
  });
}
