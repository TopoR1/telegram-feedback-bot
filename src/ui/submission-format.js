import { escapeHtml } from "../utils/escape-html.js";

function authorLine(submission) {
  if (submission.identityMode === "anonymous") {
    return "👤 <b>Автор:</b> Анонимно";
  }

  if (submission.identityMode === "named" && submission.fio) {
    return `👤 <b>ФИО:</b> ${escapeHtml(submission.fio)}`;
  }

  throw new TypeError("Submission identity data is inconsistent");
}

function body(submission) {
  if (!submission.pizzeria || !submission.message) {
    throw new TypeError("Submission is missing required fields");
  }

  return [
    `🏪 <b>Пиццерия:</b> ${escapeHtml(submission.pizzeria)}`,
    authorLine(submission),
    "",
    "💬 <b>Обращение:</b>",
    escapeHtml(submission.message),
  ].join("\n");
}

export function formatSubmissionPreview(submission) {
  return `<b>Проверьте обращение</b>\n\n${body(submission)}`;
}

export function formatSubmissionForChat(submission) {
  if (!Number.isSafeInteger(submission.id) || submission.id <= 0) {
    throw new TypeError("Submission id must be a positive safe integer");
  }

  return `📩 <b>Новое обращение #${submission.id}</b>\n\n${body(submission)}`;
}
