import path from "node:path";

export class ConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = "ConfigError";
  }
}

function requireBotToken(value) {
  const token = value?.trim();

  if (!token) {
    throw new ConfigError("BOT_TOKEN is required");
  }

  if (!/^\d+:[A-Za-z0-9_-]+$/.test(token)) {
    throw new ConfigError("BOT_TOKEN has an invalid format");
  }

  return token;
}

function parseSuperadminIds(value) {
  const rawValue = value?.trim();

  if (!rawValue) {
    throw new ConfigError("SUPERADMIN_IDS must contain at least one Telegram ID");
  }

  const ids = rawValue.split(",").map((id) => id.trim());

  if (ids.some((id) => !/^\d+$/.test(id) || BigInt(id) <= 0n)) {
    throw new ConfigError(
      "SUPERADMIN_IDS must be a comma-separated list of positive integers",
    );
  }

  return Object.freeze([...new Set(ids.map((id) => BigInt(id).toString()))]);
}

function resolveDatabasePath(value, cwd) {
  const databasePath = value?.trim() || "./data/bot.sqlite";

  if (databasePath.includes("\0")) {
    throw new ConfigError("DATABASE_PATH contains an invalid character");
  }

  return path.resolve(cwd, databasePath);
}

export function loadConfig(env = process.env, options = {}) {
  const cwd = options.cwd ?? process.cwd();

  return Object.freeze({
    botToken: requireBotToken(env.BOT_TOKEN),
    superadminIds: parseSuperadminIds(env.SUPERADMIN_IDS),
    databasePath: resolveDatabasePath(env.DATABASE_PATH, cwd),
  });
}
