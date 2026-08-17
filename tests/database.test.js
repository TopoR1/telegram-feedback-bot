import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { closeDatabase, openDatabase } from "../src/db/database.js";
import { runMigrations } from "../src/db/migrations.js";
import { createAdminsRepository } from "../src/db/repositories/admins.js";
import { createSettingsRepository } from "../src/db/repositories/settings.js";
import { createSubmissionsRepository } from "../src/db/repositories/submissions.js";

const FIXED_DATE = new Date("2026-08-17T12:00:00.000Z");
const clock = () => FIXED_DATE;

function createTestDatabase() {
  return openDatabase(":memory:");
}

test("migrations are idempotent and create the expected tables", () => {
  const database = createTestDatabase();

  try {
    runMigrations(database);
    runMigrations(database);

    const tables = database
      .prepare(`
        SELECT name
        FROM sqlite_master
        WHERE type = 'table' AND name NOT LIKE 'sqlite_%'
        ORDER BY name
      `)
      .all()
      .map(({ name }) => name);

    assert.deepEqual(tables, [
      "admins",
      "schema_migrations",
      "settings",
      "submissions",
    ]);
    assert.deepEqual(
      database.prepare("SELECT version FROM schema_migrations").all(),
      [{ version: 1 }],
    );
  } finally {
    closeDatabase(database);
  }
});

test("submissions schema contains no Telegram author identity columns", () => {
  const database = createTestDatabase();

  try {
    const columns = database
      .prepare("PRAGMA table_info(submissions)")
      .all()
      .map(({ name }) => name);

    assert.deepEqual(columns, [
      "id",
      "request_key",
      "pizzeria",
      "identity_mode",
      "fio",
      "message",
      "created_at",
      "status",
      "sent_at",
      "telegram_message_id",
      "last_error_code",
    ]);

    for (const forbidden of [
      "telegram_id",
      "user_id",
      "username",
      "first_name",
      "last_name",
      "profile_url",
    ]) {
      assert.ok(!columns.includes(forbidden));
    }
  } finally {
    closeDatabase(database);
  }
});

test("data persists after reopening a file database", (t) => {
  const directory = mkdtempSync(path.join(tmpdir(), "dodo-feedback-db-"));
  const databasePath = path.join(directory, "bot.sqlite");
  t.after(() => rmSync(directory, { recursive: true, force: true }));

  let database = openDatabase(databasePath);
  createAdminsRepository(database, { now: clock }).add({
    telegramId: "123",
    addedBy: "456",
  });
  closeDatabase(database);

  database = openDatabase(databasePath);

  try {
    assert.equal(createAdminsRepository(database).has("123"), true);
  } finally {
    closeDatabase(database);
  }
});

test("admins repository adds, lists and removes admins idempotently", () => {
  const database = createTestDatabase();
  const admins = createAdminsRepository(database, { now: clock });

  try {
    const first = admins.add({ telegramId: "00123", addedBy: "00456" });
    const duplicate = admins.add({ telegramId: "123", addedBy: "999" });

    assert.equal(first.created, true);
    assert.deepEqual(first.admin, {
      telegramId: "123",
      addedBy: "456",
      createdAt: FIXED_DATE.toISOString(),
    });
    assert.equal(duplicate.created, false);
    assert.equal(duplicate.admin.addedBy, "456");
    assert.equal(admins.has("123"), true);
    assert.equal(admins.count(), 1);
    assert.deepEqual(admins.list(), [first.admin]);
    assert.equal(admins.remove("123"), true);
    assert.equal(admins.remove("123"), false);
  } finally {
    closeDatabase(database);
  }
});

test("admins repository rejects invalid IDs", () => {
  const database = createTestDatabase();
  const admins = createAdminsRepository(database);

  try {
    assert.throws(
      () => admins.add({ telegramId: "abc", addedBy: "123" }),
      /telegramId must be a positive integer/,
    );
    assert.throws(
      () => admins.add({ telegramId: "123", addedBy: "-1" }),
      /addedBy must be a positive integer/,
    );
  } finally {
    closeDatabase(database);
  }
});

test("settings repository connects, replaces and disconnects one chat", () => {
  const database = createTestDatabase();
  const settings = createSettingsRepository(database, { now: clock });

  try {
    assert.equal(settings.getConnectedChat(), null);

    assert.deepEqual(settings.connect({
      chatId: "-1001234567890",
      title: " HR / ТУ ",
      connectedBy: "123",
    }), {
      destinationChatId: "-1001234567890",
      destinationChatTitle: "HR / ТУ",
      connectedAt: FIXED_DATE.toISOString(),
      connectedBy: "123",
    });

    assert.equal(
      settings.connect({ chatId: "-200", title: "Новый чат", connectedBy: "456" })
        .destinationChatId,
      "-200",
    );
    assert.equal(settings.disconnect(), true);
    assert.equal(settings.disconnect(), false);
    assert.equal(settings.getConnectedChat(), null);
  } finally {
    closeDatabase(database);
  }
});

test("submissions repository creates anonymous and named submissions", () => {
  const database = createTestDatabase();
  const submissions = createSubmissionsRepository(database, { now: clock });

  try {
    const anonymous = submissions.create({
      requestKey: "draft-1",
      pizzeria: "Апатиты-1",
      identityMode: "anonymous",
      message: "Текст обращения",
    });
    const named = submissions.create({
      requestKey: "draft-2",
      pizzeria: "Москва 0-27",
      identityMode: "named",
      fio: "Иванов Иван Иванович",
      message: "Другой текст",
    });

    assert.equal(anonymous.id, 1);
    assert.equal(anonymous.fio, null);
    assert.equal(anonymous.status, "pending");
    assert.equal(anonymous.createdAt, FIXED_DATE.toISOString());
    assert.equal(named.id, 2);
    assert.equal(named.fio, "Иванов Иван Иванович");
    assert.equal(submissions.count(), 2);
    assert.deepEqual(submissions.findByRequestKey("draft-1"), anonymous);
  } finally {
    closeDatabase(database);
  }
});

test("submissions constraints reject inconsistent identity data and duplicates", () => {
  const database = createTestDatabase();
  const submissions = createSubmissionsRepository(database, { now: clock });
  const base = {
    requestKey: "unique-draft",
    pizzeria: "Апатиты",
    identityMode: "anonymous",
    message: "Сообщение",
  };

  try {
    submissions.create(base);

    assert.throws(() => submissions.create(base), /UNIQUE constraint failed/);
    assert.throws(
      () => submissions.create({ ...base, requestKey: "named", identityMode: "named" }),
      /CHECK constraint failed/,
    );
    assert.throws(
      () => submissions.create({ ...base, requestKey: "anonymous-fio", fio: "Иван" }),
      /CHECK constraint failed/,
    );
  } finally {
    closeDatabase(database);
  }
});

test("submission delivery statuses transition without overwriting sent records", () => {
  let currentDate = new Date("2026-08-17T12:00:00.000Z");
  const database = createTestDatabase();
  const submissions = createSubmissionsRepository(database, {
    now: () => currentDate,
  });

  try {
    const created = submissions.create({
      requestKey: "status-draft",
      pizzeria: "Апатиты",
      identityMode: "anonymous",
      message: "Сообщение",
    });

    assert.equal(
      submissions.markFailed(created.id, { errorCode: "TELEGRAM_UNAVAILABLE" }).status,
      "failed",
    );
    assert.equal(submissions.markPending(created.id).status, "pending");

    currentDate = new Date("2026-08-17T12:01:00.000Z");
    const sent = submissions.markSent(created.id, { telegramMessageId: 77 });

    assert.equal(sent.status, "sent");
    assert.equal(sent.sentAt, currentDate.toISOString());
    assert.equal(sent.telegramMessageId, 77);
    assert.equal(sent.lastErrorCode, null);

    const unchanged = submissions.markFailed(created.id, {
      errorCode: "LATE_ERROR",
    });
    assert.deepEqual(unchanged, sent);
  } finally {
    closeDatabase(database);
  }
});
