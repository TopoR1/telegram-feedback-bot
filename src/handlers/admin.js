import { ADMIN_RESULT } from "../services/admin-service.js";

const ADMIN_MESSAGES = Object.freeze({
  unauthorized: "⛔ Команда доступна только администраторам.",
  addUsage: "Использование: <code>/admin_add TELEGRAM_ID</code>",
  removeUsage: "Использование: <code>/admin_remove TELEGRAM_ID</code>",
  protectedSuperadmin:
    "⚠️ Нельзя удалить администратора, заданного через SUPERADMIN_IDS.",
});

function commandArgument(ctx) {
  return typeof ctx.match === "string" ? ctx.match.trim() : "";
}

function htmlReply(ctx, text) {
  return ctx.reply(text, { parse_mode: "HTML" });
}

function resultMessage(action, result) {
  switch (result.status) {
    case ADMIN_RESULT.UNAUTHORIZED:
      return ADMIN_MESSAGES.unauthorized;
    case ADMIN_RESULT.INVALID_TARGET:
      return action === "add"
        ? ADMIN_MESSAGES.addUsage
        : ADMIN_MESSAGES.removeUsage;
    case ADMIN_RESULT.ADDED:
      return `✅ Пользователь <code>${result.telegramId}</code> назначен администратором.`;
    case ADMIN_RESULT.ALREADY_ADMIN:
      return `ℹ️ Пользователь <code>${result.telegramId}</code> уже является администратором.`;
    case ADMIN_RESULT.REMOVED:
      return `✅ Администратор <code>${result.telegramId}</code> удалён.`;
    case ADMIN_RESULT.NOT_FOUND:
      return `ℹ️ Пользователь <code>${result.telegramId}</code> не является администратором.`;
    case ADMIN_RESULT.PROTECTED_SUPERADMIN:
      return ADMIN_MESSAGES.protectedSuperadmin;
    default:
      throw new Error(`Unsupported admin result: ${result.status}`);
  }
}

export function createAdminHandlers({ adminService }) {
  if (!adminService) {
    throw new TypeError("adminService is required");
  }

  return Object.freeze({
    async onAdminAdd(ctx) {
      const result = adminService.addAdmin(
        ctx.from?.id,
        commandArgument(ctx),
      );
      return htmlReply(ctx, resultMessage("add", result));
    },

    async onAdminRemove(ctx) {
      const result = adminService.removeAdmin(
        ctx.from?.id,
        commandArgument(ctx),
      );
      return htmlReply(ctx, resultMessage("remove", result));
    },

    async onAdmins(ctx) {
      const result = adminService.listAdmins(ctx.from?.id);

      if (result.status === ADMIN_RESULT.UNAUTHORIZED) {
        return htmlReply(ctx, ADMIN_MESSAGES.unauthorized);
      }

      const lines = result.admins.map(
        ({ telegramId, role }) => `• <code>${telegramId}</code> — ${role}`,
      );

      return htmlReply(ctx, `<b>Администраторы:</b>\n\n${lines.join("\n")}`);
    },
  });
}

export function registerAdminHandlers(bot, dependencies) {
  const handlers = createAdminHandlers(dependencies);

  bot.command("admin_add", handlers.onAdminAdd);
  bot.command("admin_remove", handlers.onAdminRemove);
  bot.command("admins", handlers.onAdmins);

  return handlers;
}
