import { createDraftToken } from "../utils/ids.js";

export const CHAT_RESULT = Object.freeze({
  CONNECTED: "connected",
  ALREADY_CONNECTED: "already_connected",
  REPLACE_CONFIRMATION_REQUIRED: "replace_confirmation_required",
  DISCONNECT_CONFIRMATION_REQUIRED: "disconnect_confirmation_required",
  REPLACED: "replaced",
  DISCONNECTED: "disconnected",
  NOT_CONNECTED: "not_connected",
  CANCELLED: "cancelled",
  UNAUTHORIZED: "unauthorized",
  INVALID_CHAT_TYPE: "invalid_chat_type",
  BOT_CANNOT_SEND: "bot_cannot_send",
  BOT_CHECK_FAILED: "bot_check_failed",
  STALE_CONFIRMATION: "stale_confirmation",
  FORBIDDEN_CONFIRMATION: "forbidden_confirmation",
});

const CONFIRMATION_TTL_MS = 5 * 60 * 1000;
const ALLOWED_CHAT_TYPES = new Set(["group", "supergroup"]);
const SENDABLE_MEMBER_STATUSES = new Set(["creator", "administrator", "member"]);

function normalizePositiveId(value) {
  const id = String(value ?? "").trim();

  if (!/^\d+$/u.test(id) || BigInt(id) <= 0n) {
    return null;
  }

  return BigInt(id).toString();
}

function normalizeChatId(value) {
  const id = String(value ?? "").trim();

  if (!/^-?\d+$/u.test(id) || BigInt(id) === 0n) {
    return null;
  }

  return BigInt(id).toString();
}

function result(status, extra = {}) {
  return Object.freeze({ status, ...extra });
}

function botMemberCanSend(member) {
  if (SENDABLE_MEMBER_STATUSES.has(member?.status)) {
    return true;
  }

  return member?.status === "restricted" && member.can_send_messages === true;
}

function isPermissionError(error) {
  return error?.error_code === 400 || error?.error_code === 403;
}

export function createChatService({
  adminService,
  settingsRepository,
  submissionCounter = () => 0,
  tokenFactory = createDraftToken,
  now = Date.now,
}) {
  if (!adminService) {
    throw new TypeError("adminService is required");
  }

  if (!settingsRepository) {
    throw new TypeError("settingsRepository is required");
  }

  const confirmations = new Map();

  function cleanupExpired() {
    const currentTime = now();
    let removed = 0;

    for (const [token, confirmation] of confirmations) {
      if (confirmation.expiresAt <= currentTime) {
        confirmations.delete(token);
        removed += 1;
      }
    }

    return removed;
  }

  function createConfirmation(confirmation) {
    cleanupExpired();

    let token = tokenFactory();

    while (confirmations.has(token)) {
      token = tokenFactory();
    }

    confirmations.set(token, {
      ...confirmation,
      expiresAt: now() + CONFIRMATION_TTL_MS,
    });

    return token;
  }

  async function verifyBotCanSend({
    chatId,
    botId,
    getChatMember,
    probeSend,
  }) {
    if (
      normalizePositiveId(botId) === null
      || typeof getChatMember !== "function"
      || typeof probeSend !== "function"
    ) {
      return result(CHAT_RESULT.BOT_CHECK_FAILED);
    }

    try {
      const member = await getChatMember(chatId, botId);

      if (!botMemberCanSend(member)) {
        return result(CHAT_RESULT.BOT_CANNOT_SEND);
      }

      await probeSend(chatId);
      return result("ok");
    } catch (error) {
      return result(
        isPermissionError(error)
          ? CHAT_RESULT.BOT_CANNOT_SEND
          : CHAT_RESULT.BOT_CHECK_FAILED,
        { error },
      );
    }
  }

  async function prepareConnect({
    actorId,
    chatId,
    chatTitle,
    chatType,
    botId,
    getChatMember,
    probeSend,
  }) {
    if (!adminService.isAdmin(actorId)) {
      return result(CHAT_RESULT.UNAUTHORIZED);
    }

    if (!ALLOWED_CHAT_TYPES.has(chatType)) {
      return result(CHAT_RESULT.INVALID_CHAT_TYPE);
    }

    const normalizedActorId = normalizePositiveId(actorId);
    const normalizedChatId = normalizeChatId(chatId);
    const normalizedTitle = String(chatTitle ?? "").trim();

    if (normalizedChatId === null || !normalizedTitle) {
      return result(CHAT_RESULT.INVALID_CHAT_TYPE);
    }

    const access = await verifyBotCanSend({
      chatId: normalizedChatId,
      botId,
      getChatMember,
      probeSend,
    });

    if (access.status !== "ok") {
      return access;
    }

    const current = settingsRepository.getConnectedChat();

    if (current?.destinationChatId === normalizedChatId) {
      return result(CHAT_RESULT.ALREADY_CONNECTED, { chat: current });
    }

    if (!current) {
      const chat = settingsRepository.connect({
        chatId: normalizedChatId,
        title: normalizedTitle,
        connectedBy: normalizedActorId,
      });
      return result(CHAT_RESULT.CONNECTED, { chat });
    }

    const token = createConfirmation({
      type: "replace",
      actorId: normalizedActorId,
      expectedChatId: current.destinationChatId,
      chatId: normalizedChatId,
      chatTitle: normalizedTitle,
    });

    return result(CHAT_RESULT.REPLACE_CONFIRMATION_REQUIRED, {
      token,
      currentChat: current,
      nextChat: Object.freeze({
        destinationChatId: normalizedChatId,
        destinationChatTitle: normalizedTitle,
      }),
    });
  }

  function prepareDisconnect(actorId) {
    if (!adminService.isAdmin(actorId)) {
      return result(CHAT_RESULT.UNAUTHORIZED);
    }

    const current = settingsRepository.getConnectedChat();

    if (!current) {
      return result(CHAT_RESULT.NOT_CONNECTED);
    }

    const token = createConfirmation({
      type: "disconnect",
      actorId: normalizePositiveId(actorId),
      expectedChatId: current.destinationChatId,
    });

    return result(CHAT_RESULT.DISCONNECT_CONFIRMATION_REQUIRED, {
      token,
      chat: current,
    });
  }

  async function confirm(actorId, token, botAccess = {}) {
    cleanupExpired();
    const confirmation = confirmations.get(token);

    if (!confirmation) {
      return result(CHAT_RESULT.STALE_CONFIRMATION);
    }

    const normalizedActorId = normalizePositiveId(actorId);

    if (confirmation.actorId !== normalizedActorId) {
      return result(CHAT_RESULT.FORBIDDEN_CONFIRMATION);
    }

    if (!adminService.isAdmin(normalizedActorId)) {
      return result(CHAT_RESULT.UNAUTHORIZED);
    }

    const current = settingsRepository.getConnectedChat();

    if (current?.destinationChatId !== confirmation.expectedChatId) {
      confirmations.delete(token);
      return result(CHAT_RESULT.STALE_CONFIRMATION);
    }

    if (confirmation.type === "replace") {
      const access = await verifyBotCanSend({
        chatId: confirmation.chatId,
        ...botAccess,
      });

      if (access.status !== "ok") {
        return access;
      }

      const chat = settingsRepository.connect({
        chatId: confirmation.chatId,
        title: confirmation.chatTitle,
        connectedBy: normalizedActorId,
      });
      confirmations.delete(token);
      return result(CHAT_RESULT.REPLACED, { chat });
    }

    settingsRepository.disconnect();
    confirmations.delete(token);
    return result(CHAT_RESULT.DISCONNECTED);
  }

  function cancel(actorId, token) {
    cleanupExpired();
    const confirmation = confirmations.get(token);

    if (!confirmation) {
      return result(CHAT_RESULT.STALE_CONFIRMATION);
    }

    if (confirmation.actorId !== normalizePositiveId(actorId)) {
      return result(CHAT_RESULT.FORBIDDEN_CONFIRMATION);
    }

    confirmations.delete(token);
    return result(CHAT_RESULT.CANCELLED);
  }

  function status(actorId) {
    if (!adminService.isAdmin(actorId)) {
      return result(CHAT_RESULT.UNAUTHORIZED);
    }

    return result("ok", {
      chat: settingsRepository.getConnectedChat(),
      adminCount: adminService.countAdmins(),
      submissionCount: submissionCounter(),
    });
  }

  return Object.freeze({
    prepareConnect,
    prepareDisconnect,
    confirm,
    cancel,
    status,
    cleanupExpired,
    close() {
      confirmations.clear();
    },
  });
}
