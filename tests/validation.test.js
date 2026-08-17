import assert from "node:assert/strict";
import test from "node:test";

import {
  INPUT_LIMITS,
  VALIDATION_ERROR,
  validateFio,
  validateMessage,
  validatePizzeria,
} from "../src/utils/validation.js";

test("validates and normalizes pizzeria names", () => {
  assert.deepEqual(validatePizzeria("  Москва   0-27  "), {
    ok: true,
    value: "Москва 0-27",
  });
  assert.equal(validatePizzeria("   ").code, VALIDATION_ERROR.EMPTY);
  assert.equal(validatePizzeria("🏪🏪").code, VALIDATION_ERROR.INVALID_CHARACTERS);
  assert.equal(validatePizzeria("А\nБ").code, VALIDATION_ERROR.MULTILINE);
  assert.equal(validatePizzeria({}).code, VALIDATION_ERROR.NOT_TEXT);
});

test("enforces pizzeria length using Unicode code points", () => {
  assert.equal(validatePizzeria("Я").code, VALIDATION_ERROR.TOO_SHORT);
  assert.deepEqual(
    validatePizzeria("А".repeat(INPUT_LIMITS.pizzeria.max)).ok,
    true,
  );
  assert.equal(
    validatePizzeria("А".repeat(INPUT_LIMITS.pizzeria.max + 1)).code,
    VALIDATION_ERROR.TOO_LONG,
  );
});

test("accepts realistic names and rejects clearly invalid FIO", () => {
  assert.deepEqual(validateFio("  Иванов-Петров   Иван И.  "), {
    ok: true,
    value: "Иванов-Петров Иван И.",
  });
  assert.equal(validateFio("Иванов123").code, VALIDATION_ERROR.INVALID_CHARACTERS);
  assert.equal(validateFio("--").code, VALIDATION_ERROR.INVALID_CHARACTERS);
  assert.equal(validateFio("И\u0000ван").code, VALIDATION_ERROR.INVALID_CHARACTERS);
});

test("normalizes multiline messages and rejects unsupported values", () => {
  assert.deepEqual(validateMessage("  Первая\r\nвторая  "), {
    ok: true,
    value: "Первая\nвторая",
  });
  assert.equal(validateMessage(" ").code, VALIDATION_ERROR.EMPTY);
  assert.equal(validateMessage(null).code, VALIDATION_ERROR.NOT_TEXT);
  assert.equal(validateMessage("А").code, VALIDATION_ERROR.TOO_SHORT);
  assert.equal(
    validateMessage("А".repeat(INPUT_LIMITS.message.max + 1)).code,
    VALIDATION_ERROR.TOO_LONG,
  );
});
