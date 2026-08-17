import { Bot } from "grammy";

import { registerAdminHandlers } from "./handlers/admin.js";
import { registerUserCallbacks } from "./handlers/callbacks.js";
import {
  registerAdminCallbacks,
  registerChatAdminHandlers,
} from "./handlers/chat-admin.js";
import { createSubmissionHandler } from "./handlers/submission.js";
import { registerUserHandlers } from "./handlers/user.js";

export function createBot({
  token,
  userFlow,
  adminService,
  chatService,
  submissionService,
  rateLimiter,
  logger,
  onSendAction,
}) {
  if (!token) {
    throw new TypeError("token is required");
  }

  const bot = new Bot(token);

  if (adminService) {
    registerAdminHandlers(bot, { adminService });
  }

  if (chatService) {
    registerChatAdminHandlers(bot, { chatService, logger });
  }

  registerUserHandlers(bot, { userFlow, logger });

  if (chatService) {
    registerAdminCallbacks(bot, { chatService, logger });
  }

  const submissionHandler = onSendAction ?? (
    submissionService && rateLimiter
      ? createSubmissionHandler({
          userFlow,
          submissionService,
          rateLimiter,
          logger,
        })
      : undefined
  );

  registerUserCallbacks(bot, {
    userFlow,
    logger,
    onSendAction: submissionHandler,
  });

  return bot;
}
