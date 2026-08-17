function normalizePositiveId(value, fieldName) {
  const id = String(value).trim();

  if (!/^\d+$/.test(id) || BigInt(id) <= 0n) {
    throw new TypeError(`${fieldName} must be a positive integer`);
  }

  return BigInt(id).toString();
}

function mapAdmin(row) {
  return row
    ? {
        telegramId: row.telegram_id,
        addedBy: row.added_by,
        createdAt: row.created_at,
      }
    : null;
}

export function createAdminsRepository(database, options = {}) {
  const now = options.now ?? (() => new Date());
  const insert = database.prepare(`
    INSERT OR IGNORE INTO admins (telegram_id, added_by, created_at)
    VALUES (@telegramId, @addedBy, @createdAt)
  `);
  const find = database.prepare(`
    SELECT telegram_id, added_by, created_at
    FROM admins
    WHERE telegram_id = ?
  `);
  const remove = database.prepare("DELETE FROM admins WHERE telegram_id = ?");
  const list = database.prepare(`
    SELECT telegram_id, added_by, created_at
    FROM admins
    ORDER BY created_at, telegram_id
  `);
  const count = database.prepare("SELECT count(*) AS count FROM admins");

  return Object.freeze({
    add({ telegramId, addedBy }) {
      const values = {
        telegramId: normalizePositiveId(telegramId, "telegramId"),
        addedBy: normalizePositiveId(addedBy, "addedBy"),
        createdAt: now().toISOString(),
      };
      const result = insert.run(values);

      return {
        created: result.changes === 1,
        admin: mapAdmin(find.get(values.telegramId)),
      };
    },

    has(telegramId) {
      return find.get(normalizePositiveId(telegramId, "telegramId")) !== undefined;
    },

    findById(telegramId) {
      return mapAdmin(find.get(normalizePositiveId(telegramId, "telegramId")));
    },

    remove(telegramId) {
      return remove.run(normalizePositiveId(telegramId, "telegramId")).changes === 1;
    },

    list() {
      return list.all().map(mapAdmin);
    },

    count() {
      return count.get().count;
    },
  });
}
