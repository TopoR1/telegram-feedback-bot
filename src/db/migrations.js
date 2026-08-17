const migrations = [
  {
    version: 1,
    up: `
      CREATE TABLE admins (
        telegram_id TEXT PRIMARY KEY
          CHECK (
            telegram_id <> ''
            AND telegram_id NOT GLOB '*[^0-9]*'
            AND CAST(telegram_id AS INTEGER) > 0
          ),
        added_by TEXT NOT NULL
          CHECK (
            added_by <> ''
            AND added_by NOT GLOB '*[^0-9]*'
            AND CAST(added_by AS INTEGER) > 0
          ),
        created_at TEXT NOT NULL
      ) STRICT;

      CREATE TABLE settings (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        destination_chat_id TEXT,
        destination_chat_title TEXT,
        connected_at TEXT,
        connected_by TEXT,
        CHECK (
          (
            destination_chat_id IS NULL
            AND destination_chat_title IS NULL
            AND connected_at IS NULL
            AND connected_by IS NULL
          )
          OR
          (
            destination_chat_id IS NOT NULL
            AND length(trim(destination_chat_id)) > 0
            AND destination_chat_title IS NOT NULL
            AND length(trim(destination_chat_title)) > 0
            AND connected_at IS NOT NULL
            AND connected_by IS NOT NULL
          )
        )
      ) STRICT;

      INSERT INTO settings (id) VALUES (1);

      CREATE TABLE submissions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        request_key TEXT NOT NULL UNIQUE CHECK (length(trim(request_key)) > 0),
        pizzeria TEXT NOT NULL CHECK (length(trim(pizzeria)) > 0),
        identity_mode TEXT NOT NULL CHECK (identity_mode IN ('anonymous', 'named')),
        fio TEXT,
        message TEXT NOT NULL CHECK (length(trim(message)) > 0),
        created_at TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending'
          CHECK (status IN ('pending', 'sent', 'failed')),
        sent_at TEXT,
        telegram_message_id INTEGER,
        last_error_code TEXT,
        CHECK (
          (identity_mode = 'anonymous' AND fio IS NULL)
          OR
          (identity_mode = 'named' AND fio IS NOT NULL AND length(trim(fio)) > 0)
        ),
        CHECK (
          (status = 'sent' AND sent_at IS NOT NULL AND telegram_message_id IS NOT NULL)
          OR
          (status = 'pending' AND sent_at IS NULL AND telegram_message_id IS NULL AND last_error_code IS NULL)
          OR
          (status = 'failed' AND sent_at IS NULL AND telegram_message_id IS NULL AND last_error_code IS NOT NULL)
        )
      ) STRICT;

      CREATE INDEX submissions_status_created_at_idx
        ON submissions (status, created_at);
    `,
  },
];

function createMigrationsTable(database) {
  database.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version INTEGER PRIMARY KEY,
      applied_at TEXT NOT NULL
    ) STRICT;
  `);
}

export function runMigrations(database, options = {}) {
  const now = options.now ?? (() => new Date());

  createMigrationsTable(database);

  const knownVersions = new Set(migrations.map(({ version }) => version));
  const appliedVersions = database
    .prepare("SELECT version FROM schema_migrations ORDER BY version")
    .all()
    .map(({ version }) => version);

  const unknownVersion = appliedVersions.find(
    (version) => !knownVersions.has(version),
  );

  if (unknownVersion !== undefined) {
    throw new Error(`Database migration ${unknownVersion} is newer than this application`);
  }

  const appliedSet = new Set(appliedVersions);
  const recordMigration = database.prepare(`
    INSERT INTO schema_migrations (version, applied_at)
    VALUES (?, ?)
  `);

  for (const migration of migrations) {
    if (appliedSet.has(migration.version)) {
      continue;
    }

    database.transaction(() => {
      database.exec(migration.up);
      recordMigration.run(migration.version, now().toISOString());
    })();
  }
}
