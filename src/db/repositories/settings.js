function normalizeIntegerId(value, fieldName, { positive = false } = {}) {
  const id = String(value).trim();

  if (!/^-?\d+$/.test(id)) {
    throw new TypeError(`${fieldName} must be an integer`);
  }

  const normalized = BigInt(id);

  if (normalized === 0n || (positive && normalized < 0n)) {
    throw new TypeError(`${fieldName} must be ${positive ? "a positive" : "a non-zero"} integer`);
  }

  return normalized.toString();
}

function mapSettings(row) {
  return Object.freeze({
    destinationChatId: row.destination_chat_id,
    destinationChatTitle: row.destination_chat_title,
    connectedAt: row.connected_at,
    connectedBy: row.connected_by,
  });
}

export function createSettingsRepository(database, options = {}) {
  const now = options.now ?? (() => new Date());
  const get = database.prepare(`
    SELECT destination_chat_id, destination_chat_title, connected_at, connected_by
    FROM settings
    WHERE id = 1
  `);
  const connect = database.prepare(`
    UPDATE settings
    SET
      destination_chat_id = @chatId,
      destination_chat_title = @title,
      connected_at = @connectedAt,
      connected_by = @connectedBy
    WHERE id = 1
  `);
  const disconnect = database.prepare(`
    UPDATE settings
    SET
      destination_chat_id = NULL,
      destination_chat_title = NULL,
      connected_at = NULL,
      connected_by = NULL
    WHERE id = 1 AND destination_chat_id IS NOT NULL
  `);

  return Object.freeze({
    get() {
      return mapSettings(get.get());
    },

    getConnectedChat() {
      const settings = mapSettings(get.get());
      return settings.destinationChatId === null ? null : settings;
    },

    connect({ chatId, title, connectedBy }) {
      const normalizedTitle = String(title).trim();

      if (!normalizedTitle) {
        throw new TypeError("title must not be empty");
      }

      connect.run({
        chatId: normalizeIntegerId(chatId, "chatId"),
        title: normalizedTitle,
        connectedAt: now().toISOString(),
        connectedBy: normalizeIntegerId(connectedBy, "connectedBy", {
          positive: true,
        }),
      });

      return mapSettings(get.get());
    },

    disconnect() {
      const result = disconnect.run();
      return result.changes === 1;
    },
  });
}
