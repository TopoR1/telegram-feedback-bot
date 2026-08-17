import { Buffer } from "node:buffer";

export const CALLBACKS = Object.freeze({
  START: "f:new",
  HELP: "f:help",
  MAIN: "f:main",
});

function button(text, callbackData) {
  if (Buffer.byteLength(callbackData, "utf8") > 64) {
    throw new RangeError("Telegram callback_data must not exceed 64 bytes");
  }

  return Object.freeze({ text, callback_data: callbackData });
}

function keyboard(rows) {
  return Object.freeze({
    inline_keyboard: Object.freeze(
      rows.map((row) => Object.freeze([...row])),
    ),
  });
}

export function formCallback(action, draftToken, revision) {
  if (!/^[A-Za-z0-9_-]{8,32}$/u.test(draftToken)) {
    throw new TypeError("draftToken has an invalid format");
  }

  if (!Number.isSafeInteger(revision) || revision < 0) {
    throw new TypeError("revision must be a non-negative safe integer");
  }

  const callbackData = `f:${action}:${draftToken}:${revision}`;

  if (Buffer.byteLength(callbackData, "utf8") > 64) {
    throw new RangeError("Telegram callback_data must not exceed 64 bytes");
  }

  return callbackData;
}

export const mainKeyboard = keyboard([
  [button("📝 Оставить обращение", CALLBACKS.START)],
  [button("❓ Как это работает?", CALLBACKS.HELP)],
]);

export const helpKeyboard = keyboard([
  [button("⬅️ Назад", CALLBACKS.MAIN)],
]);

export function cancelKeyboard(draftToken, revision) {
  return keyboard([
    [button("❌ Отменить", formCallback("cancel", draftToken, revision))],
  ]);
}

export function identityKeyboard(draftToken, revision) {
  return keyboard([
    [
      button("🥷 Анонимно", formCallback("anonymous", draftToken, revision)),
      button("👤 Указать ФИО", formCallback("named", draftToken, revision)),
    ],
    [button("❌ Отменить", formCallback("cancel", draftToken, revision))],
  ]);
}

export function previewKeyboard(draftToken, revision) {
  return keyboard([
    [button("✅ Отправить", formCallback("send", draftToken, revision))],
    [button("✏️ Изменить", formCallback("edit", draftToken, revision))],
    [button("❌ Отменить", formCallback("cancel", draftToken, revision))],
  ]);
}

export function editKeyboard(draftToken, revision) {
  return keyboard([
    [button("🏪 Пиццерия", formCallback("edit_pizzeria", draftToken, revision))],
    [button("👤 Анонимность / ФИО", formCallback("edit_identity", draftToken, revision))],
    [button("💬 Текст обращения", formCallback("edit_message", draftToken, revision))],
    [button("⬅️ Назад", formCallback("back", draftToken, revision))],
    [button("❌ Отменить", formCallback("cancel", draftToken, revision))],
  ]);
}

export function editInputKeyboard(draftToken, revision) {
  return keyboard([
    [button("⬅️ Назад", formCallback("back", draftToken, revision))],
    [button("❌ Отменить", formCallback("cancel", draftToken, revision))],
  ]);
}

export function retryKeyboard(draftToken, revision) {
  return keyboard([
    [button("🔄 Повторить", formCallback("retry", draftToken, revision))],
    [button("✏️ Изменить", formCallback("edit", draftToken, revision))],
    [button("❌ Отменить", formCallback("cancel", draftToken, revision))],
  ]);
}

export const sentKeyboard = keyboard([
  [button("📝 Оставить ещё одно обращение", CALLBACKS.START)],
]);

export function adminConfirmationKeyboard(token, confirmLabel) {
  if (!/^[A-Za-z0-9_-]{8,32}$/u.test(token)) {
    throw new TypeError("confirmation token has an invalid format");
  }

  return keyboard([
    [
      button(confirmLabel, `a:confirm:${token}`),
      button("❌ Отмена", `a:cancel:${token}`),
    ],
  ]);
}
