import assert from "node:assert/strict";
import test from "node:test";

import { createRateLimiter } from "../src/flows/rate-limiter.js";
import { createSessionStore } from "../src/flows/session-store.js";
import {
  FLOW_FAILURE,
  FORM_STATE,
  createUserFlow,
} from "../src/flows/user-flow.js";

const USER_ID = "123456789";
const FIXED_DATE = new Date("2026-08-17T12:00:00.000Z");

function guard(session) {
  return {
    draftToken: session.draftToken,
    revision: session.revision,
  };
}

function createFixture(options = {}) {
  let tokenNumber = 0;
  let requestNumber = 0;
  const sessionStore = options.sessionStore ?? createSessionStore({
    cleanupIntervalMs: 0,
  });
  const flow = createUserFlow({
    sessionStore,
    tokenFactory: () => `drafttoken${String(++tokenNumber).padStart(6, "0")}`,
    requestKeyFactory: () => `request-${++requestNumber}`,
    now: () => FIXED_DATE,
  });

  return { flow, sessionStore };
}

function reachPreview(flow, { named = false } = {}) {
  let session = flow.start(USER_ID).session;
  session = flow.handleText(USER_ID, "  Апатиты-1 ").session;
  session = flow.chooseIdentity(
    USER_ID,
    named ? "named" : "anonymous",
    guard(session),
  ).session;

  if (named) {
    session = flow.handleText(USER_ID, " Иванов Иван Иванович ").session;
  }

  return flow.handleText(USER_ID, " Текст обращения ").session;
}

test("starts a new ephemeral form without embedding the Telegram user ID", () => {
  const { flow, sessionStore } = createFixture();

  try {
    const session = flow.start(USER_ID).session;

    assert.equal(session.state, FORM_STATE.WAITING_PIZZERIA);
    assert.equal(session.revision, 0);
    assert.equal(session.updatedAt, FIXED_DATE.toISOString());
    assert.deepEqual(session.draft, {
      pizzeria: null,
      identityMode: null,
      fio: null,
      message: null,
    });
    assert.ok(!Object.hasOwn(session, "userId"));
    assert.ok(!Object.hasOwn(session, "telegramId"));
  } finally {
    sessionStore.close();
  }
});

test("completes the anonymous path and exposes only submission fields", () => {
  const { flow, sessionStore } = createFixture();

  try {
    const preview = reachPreview(flow);
    const sending = flow.beginSending(USER_ID, guard(preview));

    assert.equal(sending.ok, true);
    assert.equal(sending.session.state, FORM_STATE.SENDING);
    assert.deepEqual(sending.submission, {
      requestKey: "request-1",
      pizzeria: "Апатиты-1",
      identityMode: "anonymous",
      fio: null,
      message: "Текст обращения",
    });
    assert.ok(!Object.hasOwn(sending.submission, "userId"));
    assert.ok(!Object.hasOwn(sending.submission, "telegramId"));

    const completed = flow.completeSending(USER_ID, guard(sending.session));
    assert.equal(completed.state, FORM_STATE.COMPLETED);
    assert.equal(flow.getSession(USER_ID), null);
  } finally {
    sessionStore.close();
  }
});

test("completes the named path with only the manually entered FIO", () => {
  const { flow, sessionStore } = createFixture();

  try {
    const preview = reachPreview(flow, { named: true });
    const sending = flow.beginSending(USER_ID, guard(preview));

    assert.equal(sending.submission.identityMode, "named");
    assert.equal(sending.submission.fio, "Иванов Иван Иванович");
  } finally {
    sessionStore.close();
  }
});

test("invalid field input keeps the current state and revision", () => {
  const { flow, sessionStore } = createFixture();

  try {
    const started = flow.start(USER_ID).session;
    const invalidPizzeria = flow.handleText(USER_ID, " ");

    assert.equal(invalidPizzeria.reason, FLOW_FAILURE.VALIDATION);
    assert.equal(invalidPizzeria.field, "pizzeria");
    assert.equal(invalidPizzeria.session, started);

    let session = flow.handleText(USER_ID, "Апатиты").session;
    session = flow.chooseIdentity(USER_ID, "named", guard(session)).session;
    const invalidFio = flow.handleText(USER_ID, "12345");

    assert.equal(invalidFio.reason, FLOW_FAILURE.VALIDATION);
    assert.equal(invalidFio.field, "fio");
    assert.equal(invalidFio.session.revision, session.revision);
  } finally {
    sessionStore.close();
  }
});

test("a second text message after a transition cannot overwrite another field", () => {
  const { flow, sessionStore } = createFixture();

  try {
    flow.start(USER_ID);
    const accepted = flow.handleText(USER_ID, "Апатиты");
    const extra = flow.handleText(USER_ID, "Москва");

    assert.equal(accepted.session.state, FORM_STATE.WAITING_IDENTITY);
    assert.equal(extra.reason, FLOW_FAILURE.INVALID_STATE);
    assert.equal(extra.session.draft.pizzeria, "Апатиты");
  } finally {
    sessionStore.close();
  }
});

test("edits one field without restarting the complete form", () => {
  const { flow, sessionStore } = createFixture();

  try {
    const original = reachPreview(flow, { named: true });
    const menu = flow.openEdit(USER_ID, guard(original)).session;
    const editing = flow.selectEditField(
      USER_ID,
      "pizzeria",
      guard(menu),
    ).session;
    const updated = flow.handleText(USER_ID, "Москва 0-27").session;

    assert.equal(editing.state, FORM_STATE.EDITING_PIZZERIA);
    assert.equal(updated.state, FORM_STATE.PREVIEW);
    assert.equal(updated.draft.pizzeria, "Москва 0-27");
    assert.equal(updated.draft.fio, "Иванов Иван Иванович");
    assert.equal(updated.draft.message, "Текст обращения");
  } finally {
    sessionStore.close();
  }
});

test("changing identity to anonymous clears previously entered FIO", () => {
  const { flow, sessionStore } = createFixture();

  try {
    const original = reachPreview(flow, { named: true });
    const menu = flow.openEdit(USER_ID, guard(original)).session;
    const identity = flow.selectEditField(
      USER_ID,
      "identity",
      guard(menu),
    ).session;
    const updated = flow.chooseIdentity(
      USER_ID,
      "anonymous",
      guard(identity),
    ).session;

    assert.equal(updated.state, FORM_STATE.PREVIEW);
    assert.equal(updated.draft.identityMode, "anonymous");
    assert.equal(updated.draft.fio, null);
  } finally {
    sessionStore.close();
  }
});

test("editing message and changing anonymous identity to named preserve other fields", () => {
  const { flow, sessionStore } = createFixture();

  try {
    let preview = reachPreview(flow);
    let menu = flow.openEdit(USER_ID, guard(preview)).session;
    let editing = flow.selectEditField(
      USER_ID,
      "message",
      guard(menu),
    ).session;
    preview = flow.handleText(USER_ID, "Обновлённый текст").session;

    menu = flow.openEdit(USER_ID, guard(preview)).session;
    editing = flow.selectEditField(
      USER_ID,
      "identity",
      guard(menu),
    ).session;
    const waitingFio = flow.chooseIdentity(
      USER_ID,
      "named",
      guard(editing),
    ).session;
    const updated = flow.handleText(USER_ID, "Петров Пётр").session;

    assert.equal(waitingFio.state, FORM_STATE.EDITING_FIO);
    assert.equal(updated.state, FORM_STATE.PREVIEW);
    assert.equal(updated.draft.pizzeria, "Апатиты-1");
    assert.equal(updated.draft.message, "Обновлённый текст");
    assert.equal(updated.draft.identityMode, "named");
    assert.equal(updated.draft.fio, "Петров Пётр");
  } finally {
    sessionStore.close();
  }
});

test("back navigation returns from field input to edit menu and then preview", () => {
  const { flow, sessionStore } = createFixture();

  try {
    const preview = reachPreview(flow);
    const menu = flow.openEdit(USER_ID, guard(preview)).session;
    const editing = flow.selectEditField(
      USER_ID,
      "message",
      guard(menu),
    ).session;
    const backToMenu = flow.back(USER_ID, guard(editing)).session;
    const backToPreview = flow.back(USER_ID, guard(backToMenu)).session;

    assert.equal(backToMenu.state, FORM_STATE.EDIT_MENU);
    assert.equal(backToPreview.state, FORM_STATE.PREVIEW);
  } finally {
    sessionStore.close();
  }
});

test("stale and duplicate callbacks cannot start a second send", () => {
  const { flow, sessionStore } = createFixture();

  try {
    const preview = reachPreview(flow);
    const oldGuard = guard(preview);
    const first = flow.beginSending(USER_ID, oldGuard);
    const duplicate = flow.beginSending(USER_ID, oldGuard);

    assert.equal(first.ok, true);
    assert.equal(duplicate.reason, FLOW_FAILURE.STALE);

    const completed = flow.completeSending(USER_ID, guard(first.session));
    const afterCompletion = flow.completeSending(USER_ID, guard(first.session));

    assert.equal(completed.ok, true);
    assert.equal(afterCompletion.reason, FLOW_FAILURE.NO_SESSION);
  } finally {
    sessionStore.close();
  }
});

test("send failure retains the form and supports a guarded retry", () => {
  const { flow, sessionStore } = createFixture();

  try {
    const preview = reachPreview(flow);
    const sending = flow.beginSending(USER_ID, guard(preview)).session;
    const failed = flow.markSendFailed(USER_ID, guard(sending)).session;

    assert.equal(failed.state, FORM_STATE.SEND_FAILED);
    assert.equal(failed.draft.message, "Текст обращения");

    const retry = flow.retrySending(USER_ID, guard(failed));
    assert.equal(retry.session.state, FORM_STATE.SENDING);
    assert.equal(retry.submission.requestKey, "request-1");
  } finally {
    sessionStore.close();
  }
});

test("cancel and repeated start clear or replace temporary data", () => {
  const { flow, sessionStore } = createFixture();

  try {
    const first = flow.start(USER_ID).session;
    flow.handleText(USER_ID, "Апатиты");
    const restarted = flow.start(USER_ID).session;

    assert.notEqual(restarted.draftToken, first.draftToken);
    assert.notEqual(restarted.requestKey, first.requestKey);
    assert.equal(restarted.draft.pizzeria, null);

    const cancelled = flow.cancel(USER_ID, guard(restarted));
    assert.equal(cancelled.ok, true);
    assert.equal(flow.getSession(USER_ID), null);
  } finally {
    sessionStore.close();
  }
});

test("an old cancel button cannot remove a newly started form", () => {
  const { flow, sessionStore } = createFixture();

  try {
    const oldSession = flow.start(USER_ID).session;
    const currentSession = flow.start(USER_ID).session;
    const staleCancel = flow.cancel(USER_ID, guard(oldSession));

    assert.equal(staleCancel.reason, FLOW_FAILURE.STALE);
    assert.equal(flow.getSession(USER_ID), currentSession);
  } finally {
    sessionStore.close();
  }
});

test("session store expires inactive forms and clears its timer", () => {
  let currentTime = 1_000;
  let clearedTimer = null;
  const fakeTimer = { unrefCalled: false, unref() { this.unrefCalled = true; } };
  const store = createSessionStore({
    ttlMs: 100,
    cleanupIntervalMs: 50,
    now: () => currentTime,
    setIntervalFn(callback, interval) {
      assert.equal(typeof callback, "function");
      assert.equal(interval, 50);
      return fakeTimer;
    },
    clearIntervalFn(timer) {
      clearedTimer = timer;
    },
  });

  store.set(USER_ID, { state: "test" });
  assert.deepEqual(store.get(USER_ID), { state: "test" });
  assert.equal(fakeTimer.unrefCalled, true);

  currentTime = 1_100;
  assert.equal(store.get(USER_ID), null);

  store.close();
  assert.equal(clearedTimer, fakeTimer);
});

test("rate limiter allows three attempts per rolling ten-minute window", () => {
  let currentTime = 0;
  const limiter = createRateLimiter({
    limit: 3,
    windowMs: 600_000,
    now: () => currentTime,
  });

  assert.deepEqual(limiter.consume(USER_ID), {
    allowed: true,
    remaining: 2,
    retryAfterMs: 0,
  });
  limiter.consume(USER_ID);
  assert.equal(limiter.consume(USER_ID).allowed, true);

  const blocked = limiter.consume(USER_ID);
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.remaining, 0);
  assert.equal(blocked.retryAfterMs, 600_001);

  currentTime = 600_001;
  assert.equal(limiter.check(USER_ID).allowed, true);
  assert.equal(limiter.size(), 0);
});
