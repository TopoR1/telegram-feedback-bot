import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";

import { ConfigError, loadConfig } from "../src/config.js";

const VALID_TOKEN = "123456789:abcdefghijklmnopqrstuvwxyz_123456789";

function validEnv(overrides = {}) {
  return {
    BOT_TOKEN: VALID_TOKEN,
    SUPERADMIN_IDS: "123456789,987654321",
    DATABASE_PATH: "./data/test.sqlite",
    ...overrides,
  };
}

test("loads and normalizes valid configuration", () => {
  const cwd = path.resolve("workspace");
  const config = loadConfig(
    validEnv({ SUPERADMIN_IDS: "00123, 456,123" }),
    { cwd },
  );

  assert.equal(config.botToken, VALID_TOKEN);
  assert.deepEqual(config.superadminIds, ["123", "456"]);
  assert.equal(config.databasePath, path.resolve(cwd, "data/test.sqlite"));
  assert.ok(Object.isFrozen(config));
  assert.ok(Object.isFrozen(config.superadminIds));
});

test("uses the default database path when DATABASE_PATH is absent", () => {
  const cwd = path.resolve("workspace");
  const env = validEnv();
  delete env.DATABASE_PATH;

  const config = loadConfig(env, { cwd });

  assert.equal(config.databasePath, path.resolve(cwd, "data/bot.sqlite"));
});

test("rejects a missing bot token without exposing configuration values", () => {
  assert.throws(
    () => loadConfig(validEnv({ BOT_TOKEN: "" })),
    (error) => {
      assert.ok(error instanceof ConfigError);
      assert.match(error.message, /BOT_TOKEN is required/);
      assert.doesNotMatch(error.message, /SUPERADMIN_IDS|123456789,987654321/);
      return true;
    },
  );
});

test("rejects an obviously malformed bot token", () => {
  assert.throws(
    () => loadConfig(validEnv({ BOT_TOKEN: "not-a-bot-token" })),
    /BOT_TOKEN has an invalid format/,
  );
});

test("requires at least one superadmin", () => {
  assert.throws(
    () => loadConfig(validEnv({ SUPERADMIN_IDS: "  " })),
    /SUPERADMIN_IDS must contain at least one Telegram ID/,
  );
});

test("rejects invalid superadmin IDs", () => {
  for (const value of ["123,abc", "123,-5", "123,", "0"]) {
    assert.throws(
      () => loadConfig(validEnv({ SUPERADMIN_IDS: value })),
      /SUPERADMIN_IDS must be a comma-separated list of positive integers/,
    );
  }
});

test("rejects a null byte in the database path", () => {
  assert.throws(
    () => loadConfig(validEnv({ DATABASE_PATH: "data/\0bot.sqlite" })),
    /DATABASE_PATH contains an invalid character/,
  );
});
