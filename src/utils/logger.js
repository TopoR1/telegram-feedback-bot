const SAFE_METADATA_KEYS = new Set([
  "operation",
  "submissionId",
  "chatId",
  "status",
  "callbackAction",
  "errorName",
  "errorCode",
  "retryable",
  "durationMs",
]);

const EVENT_NAME = /^[a-z0-9][a-z0-9_.-]*$/u;

function sanitizeMetadata(metadata) {
  const sanitized = {};

  for (const [key, value] of Object.entries(metadata ?? {})) {
    if (key === "error" && value instanceof Error) {
      sanitized.errorName = value.name;

      if (typeof value.code === "string" || typeof value.code === "number") {
        sanitized.errorCode = String(value.code).slice(0, 100);
      }

      continue;
    }

    if (
      SAFE_METADATA_KEYS.has(key)
      && ["string", "number", "boolean"].includes(typeof value)
    ) {
      sanitized[key] =
        typeof value === "string" ? value.slice(0, 100) : value;
    }
  }

  return sanitized;
}

export function createLogger(options = {}) {
  const sink = options.sink ?? console;
  const now = options.now ?? (() => new Date());

  function emit(level, event, metadata) {
    const safeEvent = EVENT_NAME.test(event) ? event : "invalid_event";
    const line = JSON.stringify({
      timestamp: now().toISOString(),
      level,
      event: safeEvent,
      ...sanitizeMetadata(metadata),
    });
    const write = sink[level] ?? sink.log;

    write.call(sink, line);
  }

  return Object.freeze({
    info(event, metadata) {
      emit("info", event, metadata);
    },
    warn(event, metadata) {
      emit("warn", event, metadata);
    },
    error(event, metadata) {
      emit("error", event, metadata);
    },
  });
}
