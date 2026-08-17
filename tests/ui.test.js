import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import test from "node:test";

import { escapeHtml } from "../src/utils/escape-html.js";
import { createDraftToken, createRequestKey } from "../src/utils/ids.js";
import {
  adminConfirmationKeyboard,
  editKeyboard,
  formCallback,
  identityKeyboard,
  mainKeyboard,
  previewKeyboard,
} from "../src/ui/keyboards.js";
import { validationErrorMessage } from "../src/ui/messages.js";
import {
  formatSubmissionForChat,
  formatSubmissionPreview,
} from "../src/ui/submission-format.js";
import { VALIDATION_ERROR } from "../src/utils/validation.js";

function allCallbackData(keyboard) {
  return keyboard.inline_keyboard.flat().map((button) => button.callback_data);
}

test("escapes all HTML-sensitive characters", () => {
  assert.equal(
    escapeHtml(`<b>Tom & "Jerry's"</b>`),
    "&lt;b&gt;Tom &amp; &quot;Jerry&#39;s&quot;&lt;/b&gt;",
  );
});

test("submission preview escapes user input and ignores Telegram profile fields", () => {
  const preview = formatSubmissionPreview({
    pizzeria: "<b>Апатиты</b>",
    identityMode: "named",
    fio: "Иванов & Петров",
    message: "Проверка <script>alert('x')</script>",
    telegramId: "123456789",
    username: "private_username",
    firstName: "Секрет",
  });

  assert.match(preview, /&lt;b&gt;Апатиты&lt;\/b&gt;/);
  assert.match(preview, /Иванов &amp; Петров/);
  assert.match(preview, /&lt;script&gt;alert\(&#39;x&#39;\)&lt;\/script&gt;/);
  assert.doesNotMatch(preview, /123456789|private_username|Секрет/);
});

test("formats anonymous HR message with an internal number", () => {
  const message = formatSubmissionForChat({
    id: 125,
    pizzeria: "Апатиты-1",
    identityMode: "anonymous",
    fio: null,
    message: "Не хватает сотрудников.",
  });

  assert.match(message, /Новое обращение #125/);
  assert.match(message, /Автор:<\/b> Анонимно/);
  assert.doesNotMatch(message, /ФИО:/);
});

test("rejects inconsistent submission identity data", () => {
  assert.throws(
    () => formatSubmissionPreview({
      pizzeria: "Апатиты",
      identityMode: "named",
      fio: null,
      message: "Сообщение",
    }),
    /identity data is inconsistent/,
  );
});

test("all generated callback data stays within Telegram's 64-byte limit", () => {
  const token = createDraftToken();
  const keyboards = [
    mainKeyboard,
    identityKeyboard(token, 10),
    previewKeyboard(token, 10),
    editKeyboard(token, 10),
    adminConfirmationKeyboard(token, "✅ Заменить"),
  ];

  for (const callbackData of keyboards.flatMap(allCallbackData)) {
    assert.ok(Buffer.byteLength(callbackData, "utf8") <= 64);
  }

  assert.throws(
    () => formCallback("send", "token with spaces", 0),
    /draftToken has an invalid format/,
  );
});

test("generated IDs are opaque and have the expected format", () => {
  const draftToken = createDraftToken();
  const requestKey = createRequestKey();

  assert.match(draftToken, /^[A-Za-z0-9_-]{16}$/u);
  assert.match(
    requestKey,
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u,
  );
  assert.notEqual(createDraftToken(), draftToken);
  assert.notEqual(createRequestKey(), requestKey);
});

test("turns validation errors into short user-facing messages", () => {
  assert.equal(
    validationErrorMessage("pizzeria", {
      code: VALIDATION_ERROR.TOO_LONG,
      max: 100,
    }),
    "Название пиццерии должно содержать не более 100 символов.",
  );
});
