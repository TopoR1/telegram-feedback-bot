import assert from "node:assert/strict";
import test from "node:test";

import { createLogger } from "../src/utils/logger.js";

test("logger keeps technical metadata and drops private or secret values", () => {
  const lines = [];
  const sink = {
    error(line) {
      lines.push(line);
    },
  };
  const error = new Error("Full user message must not be logged");
  error.code = "ETELEGRAM";
  const logger = createLogger({
    sink,
    now: () => new Date("2026-08-17T12:00:00.000Z"),
  });

  logger.error("submission.send_failed", {
    operation: "send_submission",
    submissionId: 42,
    retryable: true,
    error,
    telegramId: "123456789",
    username: "private_user",
    fio: "Иванов Иван",
    message: "Текст обращения",
    botToken: "secret-token",
  });

  assert.equal(lines.length, 1);
  assert.deepEqual(JSON.parse(lines[0]), {
    timestamp: "2026-08-17T12:00:00.000Z",
    level: "error",
    event: "submission.send_failed",
    operation: "send_submission",
    submissionId: 42,
    retryable: true,
    errorName: "Error",
    errorCode: "ETELEGRAM",
  });
  assert.doesNotMatch(
    lines[0],
    /123456789|private_user|Иванов|Текст обращения|secret-token|Full user message/,
  );
});

test("logger replaces unsafe event names", () => {
  const lines = [];
  const sink = { info: (line) => lines.push(line) };
  const logger = createLogger({ sink });

  logger.info("user text with spaces", { status: "ignored" });

  assert.equal(JSON.parse(lines[0]).event, "invalid_event");
});
