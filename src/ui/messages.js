import { VALIDATION_ERROR } from "../utils/validation.js";

export const messages = Object.freeze({
  welcome:
    "Здесь вы можете оставить обратную связь. Обращение можно отправить анонимно или указать своё ФИО.",
  howItWorks:
    "Ответьте на несколько коротких вопросов, проверьте обращение и нажмите «Отправить». Telegram-профиль автора не передаётся получателям.",
  askPizzeria: "🏪 Укажите вашу пиццерию",
  askIdentity: "Как вы хотите отправить обращение?",
  askFio: "Введите ваше ФИО",
  askMessage: "💬 Напишите ваше обращение",
  previewTitle: "Проверьте обращение",
  editField: "Что вы хотите изменить?",
  textOnly: "Пожалуйста, отправьте обращение текстовым сообщением.",
  cancelled: "❌ Заполнение отменено.",
  sent: "✅ Обращение отправлено. Спасибо за обратную связь.",
  unavailable:
    "⚠️ Сейчас отправка обращений временно недоступна. Попробуйте немного позже.",
  sendFailed: "⚠️ Не удалось отправить обращение. Попробуйте ещё раз.",
  staleAction: "Эта кнопка уже неактуальна. Начните новое обращение.",
  rateLimited: "Слишком много попыток. Пожалуйста, попробуйте немного позже.",
  privateOnly:
    "Пожалуйста, откройте бота в личном чате, чтобы оставить обращение.",
  useButtons: "Пожалуйста, используйте кнопки под сообщением.",
  sending: "⏳ Обращение отправляется…",
});

const FIELD_LABELS = Object.freeze({
  pizzeria: "Название пиццерии",
  fio: "ФИО",
  message: "Обращение",
});

export function validationErrorMessage(field, result) {
  const label = FIELD_LABELS[field] ?? "Значение";

  switch (result.code) {
    case VALIDATION_ERROR.NOT_TEXT:
      return `${label} нужно отправить текстом.`;
    case VALIDATION_ERROR.EMPTY:
      return `${label} не может быть пустым.`;
    case VALIDATION_ERROR.TOO_SHORT:
      return `${label} должно содержать не менее ${result.min} символов.`;
    case VALIDATION_ERROR.TOO_LONG:
      return `${label} должно содержать не более ${result.max} символов.`;
    case VALIDATION_ERROR.MULTILINE:
      return `${label} нужно указать одной строкой.`;
    case VALIDATION_ERROR.INVALID_CHARACTERS:
      return `${label} содержит недопустимые символы.`;
    default:
      return "Проверьте введённое значение и попробуйте ещё раз.";
  }
}
