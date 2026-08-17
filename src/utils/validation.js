export const INPUT_LIMITS = Object.freeze({
  pizzeria: Object.freeze({ min: 2, max: 100 }),
  fio: Object.freeze({ min: 2, max: 150 }),
  message: Object.freeze({ min: 2, max: 3000 }),
});

export const VALIDATION_ERROR = Object.freeze({
  NOT_TEXT: "not_text",
  EMPTY: "empty",
  TOO_SHORT: "too_short",
  TOO_LONG: "too_long",
  MULTILINE: "multiline",
  INVALID_CHARACTERS: "invalid_characters",
});

const CONTROL_CHARACTERS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/u;
const LINE_BREAK = /[\r\n\u2028\u2029]/u;

function valid(value) {
  return Object.freeze({ ok: true, value });
}

function invalid(code, details = {}) {
  return Object.freeze({ ok: false, code, ...details });
}

function codePointLength(value) {
  return [...value].length;
}

function validateLength(value, limits) {
  const length = codePointLength(value);

  if (length === 0) {
    return invalid(VALIDATION_ERROR.EMPTY);
  }

  if (length < limits.min) {
    return invalid(VALIDATION_ERROR.TOO_SHORT, { min: limits.min });
  }

  if (length > limits.max) {
    return invalid(VALIDATION_ERROR.TOO_LONG, { max: limits.max });
  }

  return null;
}

function prepareSingleLine(value, limits) {
  if (typeof value !== "string") {
    return invalid(VALIDATION_ERROR.NOT_TEXT);
  }

  if (LINE_BREAK.test(value)) {
    return invalid(VALIDATION_ERROR.MULTILINE);
  }

  if (CONTROL_CHARACTERS.test(value)) {
    return invalid(VALIDATION_ERROR.INVALID_CHARACTERS);
  }

  const normalized = value.normalize("NFC").trim().replace(/[\t ]+/gu, " ");
  const lengthError = validateLength(normalized, limits);

  return lengthError ?? normalized;
}

export function validatePizzeria(value) {
  const prepared = prepareSingleLine(value, INPUT_LIMITS.pizzeria);

  if (typeof prepared !== "string") {
    return prepared;
  }

  if (!/[\p{L}\p{N}]/u.test(prepared)) {
    return invalid(VALIDATION_ERROR.INVALID_CHARACTERS);
  }

  return valid(prepared);
}

export function validateFio(value) {
  const prepared = prepareSingleLine(value, INPUT_LIMITS.fio);

  if (typeof prepared !== "string") {
    return prepared;
  }

  if (
    !/\p{L}/u.test(prepared)
    || !/^[\p{L}\p{M}\s.'’‘-]+$/u.test(prepared)
  ) {
    return invalid(VALIDATION_ERROR.INVALID_CHARACTERS);
  }

  return valid(prepared);
}

export function validateMessage(value) {
  if (typeof value !== "string") {
    return invalid(VALIDATION_ERROR.NOT_TEXT);
  }

  if (CONTROL_CHARACTERS.test(value)) {
    return invalid(VALIDATION_ERROR.INVALID_CHARACTERS);
  }

  const normalized = value.normalize("NFC").replace(/\r\n?/gu, "\n").trim();
  const lengthError = validateLength(normalized, INPUT_LIMITS.message);

  return lengthError ?? valid(normalized);
}
