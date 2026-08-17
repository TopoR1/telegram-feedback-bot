import assert from "node:assert/strict";
import test from "node:test";

import { createBot } from "../src/bot.js";
import { closeDatabase, openDatabase } from "../src/db/database.js";
import { createAdminsRepository } from "../src/db/repositories/admins.js";
import { createSessionStore } from "../src/flows/session-store.js";
import { createUserFlow } from "../src/flows/user-flow.js";
import { createAdminHandlers } from "../src/handlers/admin.js";
import {
  ADMIN_RESULT,
  createAdminService,
} from "../src/services/admin-service.js";

const SUPERADMIN_ID = "100";
const SECOND_SUPERADMIN_ID = "200";

function createFixture() {
  const database = openDatabase(":memory:");
  const adminsRepository = createAdminsRepository(database, {
    now: () => new Date("2026-08-17T12:00:00.000Z"),
  });
  const adminService = createAdminService({
    adminsRepository,
    superadminIds: [SUPERADMIN_ID, SECOND_SUPERADMIN_ID, "0100"],
  });

  return { database, adminsRepository, adminService };
}

function createContext({ fromId = 100, match = "" } = {}) {
  const calls = [];

  return {
    calls,
    ctx: {
      from: { id: fromId },
      match,
      async reply(text, extra = {}) {
        calls.push({ text, extra });
        return { message_id: calls.length };
      },
    },
  };
}

test("superadmins have rights without database rows", () => {
  const { database, adminsRepository, adminService } = createFixture();

  try {
    assert.equal(adminService.isSuperadmin("0100"), true);
    assert.equal(adminService.isAdmin(SUPERADMIN_ID), true);
    assert.equal(adminService.isAdmin("999"), false);
    assert.equal(adminsRepository.count(), 0);
    assert.equal(adminService.countAdmins(), 2);
  } finally {
    closeDatabase(database);
  }
});

test("an unauthorized user cannot add, remove or list admins", () => {
  const { database, adminsRepository, adminService } = createFixture();

  try {
    assert.equal(
      adminService.addAdmin("999", "300").status,
      ADMIN_RESULT.UNAUTHORIZED,
    );
    assert.equal(
      adminService.removeAdmin("999", SUPERADMIN_ID).status,
      ADMIN_RESULT.UNAUTHORIZED,
    );
    assert.equal(
      adminService.listAdmins("999").status,
      ADMIN_RESULT.UNAUTHORIZED,
    );
    assert.equal(adminsRepository.count(), 0);
  } finally {
    closeDatabase(database);
  }
});

test("an admin can add another admin idempotently", () => {
  const { database, adminsRepository, adminService } = createFixture();

  try {
    const added = adminService.addAdmin(SUPERADMIN_ID, "00300");
    const duplicate = adminService.addAdmin(SECOND_SUPERADMIN_ID, "300");
    const existingSuperadmin = adminService.addAdmin(SUPERADMIN_ID, "0200");

    assert.deepEqual(added, { status: ADMIN_RESULT.ADDED, telegramId: "300" });
    assert.equal(duplicate.status, ADMIN_RESULT.ALREADY_ADMIN);
    assert.equal(existingSuperadmin.status, ADMIN_RESULT.ALREADY_ADMIN);
    assert.deepEqual(adminsRepository.findById("300"), {
      telegramId: "300",
      addedBy: SUPERADMIN_ID,
      createdAt: "2026-08-17T12:00:00.000Z",
    });

    assert.equal(
      adminService.addAdmin("300", "400").status,
      ADMIN_RESULT.ADDED,
    );
    assert.equal(adminService.isAdmin("400"), true);
  } finally {
    closeDatabase(database);
  }
});

test("ordinary admins are removable but env superadmins are protected", () => {
  const { database, adminService } = createFixture();

  try {
    adminService.addAdmin(SUPERADMIN_ID, "300");

    assert.equal(
      adminService.removeAdmin("300", SUPERADMIN_ID).status,
      ADMIN_RESULT.PROTECTED_SUPERADMIN,
    );
    assert.equal(
      adminService.removeAdmin(SUPERADMIN_ID, "300").status,
      ADMIN_RESULT.REMOVED,
    );
    assert.equal(adminService.isAdmin("300"), false);
    assert.equal(
      adminService.removeAdmin(SUPERADMIN_ID, "300").status,
      ADMIN_RESULT.NOT_FOUND,
    );
  } finally {
    closeDatabase(database);
  }
});

test("admin list contains only IDs and roles without duplicate superadmins", () => {
  const { database, adminsRepository, adminService } = createFixture();

  try {
    adminsRepository.add({ telegramId: SUPERADMIN_ID, addedBy: SUPERADMIN_ID });
    adminService.addAdmin(SUPERADMIN_ID, "350");

    assert.deepEqual(adminService.listAdmins(SUPERADMIN_ID), {
      status: "ok",
      admins: [
        { telegramId: "100", role: "superadmin" },
        { telegramId: "200", role: "superadmin" },
        { telegramId: "350", role: "admin" },
      ],
    });
    assert.equal(adminService.countAdmins(), 3);
  } finally {
    closeDatabase(database);
  }
});

test("invalid target IDs are rejected without touching the repository", () => {
  const { database, adminsRepository, adminService } = createFixture();

  try {
    for (const targetId of ["", "abc", "-1", "0", "123 456"]) {
      assert.equal(
        adminService.addAdmin(SUPERADMIN_ID, targetId).status,
        ADMIN_RESULT.INVALID_TARGET,
      );
    }

    assert.equal(adminsRepository.count(), 0);
  } finally {
    closeDatabase(database);
  }
});

test("admin handlers return concise command responses", async () => {
  const { database, adminService } = createFixture();
  const handlers = createAdminHandlers({ adminService });

  try {
    let context = createContext({ match: "300" });
    await handlers.onAdminAdd(context.ctx);
    assert.match(context.calls[0].text, /300.*назначен администратором/u);
    assert.equal(context.calls[0].extra.parse_mode, "HTML");

    context = createContext({ match: "" });
    await handlers.onAdminAdd(context.ctx);
    assert.match(context.calls[0].text, /Использование.*admin_add/u);

    context = createContext({ fromId: 999, match: "400" });
    await handlers.onAdminAdd(context.ctx);
    assert.match(context.calls[0].text, /только администраторам/u);

    context = createContext();
    await handlers.onAdmins(context.ctx);
    assert.match(context.calls[0].text, /<code>100<\/code> — superadmin/u);
    assert.match(context.calls[0].text, /<code>300<\/code> — admin/u);
    assert.doesNotMatch(context.calls[0].text, /addedBy|createdAt/u);
  } finally {
    closeDatabase(database);
  }
});

test("grammY routes admin commands before the user text catch-all", async () => {
  const { database, adminsRepository, adminService } = createFixture();
  const sessionStore = createSessionStore({ cleanupIntervalMs: 0 });
  const userFlow = createUserFlow({ sessionStore });
  const apiCalls = [];

  try {
    const bot = createBot({
      token: "123456789:abcdefghijklmnopqrstuvwxyz_123456789",
      userFlow,
      adminService,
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
          chat: { id: 100, type: "private", first_name: "Admin" },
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
        chat: { id: 100, type: "private", first_name: "Admin" },
        from: { id: 100, is_bot: false, first_name: "Admin" },
        text: "/admin_add 555",
        entities: [{ type: "bot_command", offset: 0, length: 10 }],
      },
    });

    assert.equal(adminsRepository.has("555"), true);
    assert.equal(apiCalls.length, 1);
    assert.match(apiCalls[0].payload.text, /555.*назначен администратором/u);
    assert.equal(userFlow.getSession("100"), null);
  } finally {
    sessionStore.close();
    closeDatabase(database);
  }
});
