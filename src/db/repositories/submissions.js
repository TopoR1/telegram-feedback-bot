function mapSubmission(row) {
  return row
    ? {
        id: row.id,
        requestKey: row.request_key,
        pizzeria: row.pizzeria,
        identityMode: row.identity_mode,
        fio: row.fio,
        message: row.message,
        createdAt: row.created_at,
        status: row.status,
        sentAt: row.sent_at,
        telegramMessageId: row.telegram_message_id,
        lastErrorCode: row.last_error_code,
      }
    : null;
}

export function createSubmissionsRepository(database, options = {}) {
  const now = options.now ?? (() => new Date());
  const insert = database.prepare(`
    INSERT INTO submissions (
      request_key,
      pizzeria,
      identity_mode,
      fio,
      message,
      created_at
    )
    VALUES (
      @requestKey,
      @pizzeria,
      @identityMode,
      @fio,
      @message,
      @createdAt
    )
  `);
  const findById = database.prepare("SELECT * FROM submissions WHERE id = ?");
  const findByRequestKey = database.prepare(
    "SELECT * FROM submissions WHERE request_key = ?",
  );
  const markPending = database.prepare(`
    UPDATE submissions
    SET status = 'pending', last_error_code = NULL
    WHERE id = ? AND status = 'failed'
  `);
  const markSent = database.prepare(`
    UPDATE submissions
    SET
      status = 'sent',
      sent_at = @sentAt,
      telegram_message_id = @telegramMessageId,
      last_error_code = NULL
    WHERE id = @id AND status IN ('pending', 'failed')
  `);
  const markFailed = database.prepare(`
    UPDATE submissions
    SET status = 'failed', last_error_code = @errorCode
    WHERE id = @id AND status <> 'sent'
  `);
  const count = database.prepare("SELECT count(*) AS count FROM submissions");

  return Object.freeze({
    create({ requestKey, pizzeria, identityMode, fio = null, message }) {
      const result = insert.run({
        requestKey,
        pizzeria,
        identityMode,
        fio,
        message,
        createdAt: now().toISOString(),
      });

      return mapSubmission(findById.get(result.lastInsertRowid));
    },

    findById(id) {
      return mapSubmission(findById.get(id));
    },

    findByRequestKey(requestKey) {
      return mapSubmission(findByRequestKey.get(requestKey));
    },

    markPending(id) {
      markPending.run(id);
      return mapSubmission(findById.get(id));
    },

    markSent(id, { telegramMessageId }) {
      markSent.run({
        id,
        sentAt: now().toISOString(),
        telegramMessageId,
      });
      return mapSubmission(findById.get(id));
    },

    markFailed(id, { errorCode }) {
      if (!String(errorCode).trim()) {
        throw new TypeError("errorCode must not be empty");
      }

      markFailed.run({ id, errorCode: String(errorCode).trim() });
      return mapSubmission(findById.get(id));
    },

    count() {
      return count.get().count;
    },
  });
}
