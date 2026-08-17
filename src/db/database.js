import { mkdirSync } from "node:fs";
import path from "node:path";

import Database from "better-sqlite3";

import { runMigrations } from "./migrations.js";

function ensureParentDirectory(databasePath) {
  if (databasePath !== ":memory:") {
    mkdirSync(path.dirname(databasePath), { recursive: true });
  }
}

export function openDatabase(databasePath) {
  ensureParentDirectory(databasePath);

  const database = new Database(databasePath);

  try {
    database.pragma("foreign_keys = ON");
    database.pragma("busy_timeout = 5000");

    if (databasePath !== ":memory:") {
      database.pragma("journal_mode = WAL");
    }

    runMigrations(database);
    return database;
  } catch (error) {
    database.close();
    throw error;
  }
}

export function closeDatabase(database) {
  if (database?.open) {
    database.close();
  }
}
