import { createDraftToken, createRequestKey } from "../utils/ids.js";
import {
  validateFio,
  validateMessage,
  validatePizzeria,
} from "../utils/validation.js";

export const FORM_STATE = Object.freeze({
  WAITING_PIZZERIA: "waiting_pizzeria",
  WAITING_IDENTITY: "waiting_identity",
  WAITING_FIO: "waiting_fio",
  WAITING_MESSAGE: "waiting_message",
  PREVIEW: "preview",
  EDIT_MENU: "edit_menu",
  EDITING_PIZZERIA: "editing_pizzeria",
  EDITING_IDENTITY: "editing_identity",
  EDITING_FIO: "editing_fio",
  EDITING_MESSAGE: "editing_message",
  SENDING: "sending",
  SEND_FAILED: "send_failed",
  COMPLETED: "completed",
});

export const FLOW_FAILURE = Object.freeze({
  NO_SESSION: "no_session",
  STALE: "stale",
  INVALID_STATE: "invalid_state",
  INVALID_CHOICE: "invalid_choice",
  VALIDATION: "validation",
});

const EDIT_STATES = new Set([
  FORM_STATE.EDITING_PIZZERIA,
  FORM_STATE.EDITING_IDENTITY,
  FORM_STATE.EDITING_FIO,
  FORM_STATE.EDITING_MESSAGE,
]);

function freezeSession(session) {
  return Object.freeze({
    ...session,
    draft: Object.freeze({ ...session.draft }),
  });
}

function success(session, extra = {}) {
  return Object.freeze({ ok: true, session, ...extra });
}

function failure(reason, extra = {}) {
  return Object.freeze({ ok: false, reason, ...extra });
}

function submissionFromSession(session) {
  const { pizzeria, identityMode, fio, message } = session.draft;

  if (
    !pizzeria
    || !identityMode
    || !message
    || (identityMode === "named" && !fio)
  ) {
    throw new Error("Cannot create a submission from an incomplete form");
  }

  return Object.freeze({
    requestKey: session.requestKey,
    pizzeria,
    identityMode,
    fio: identityMode === "anonymous" ? null : fio,
    message,
  });
}

export function createUserFlow(options = {}) {
  const sessionStore = options.sessionStore;
  const tokenFactory = options.tokenFactory ?? createDraftToken;
  const requestKeyFactory = options.requestKeyFactory ?? createRequestKey;
  const now = options.now ?? (() => new Date());

  if (!sessionStore) {
    throw new TypeError("sessionStore is required");
  }

  function save(userId, session) {
    const saved = freezeSession({
      ...session,
      updatedAt: now().toISOString(),
    });
    sessionStore.set(userId, saved);
    return saved;
  }

  function transition(userId, session, state, draftPatch = {}) {
    return save(userId, {
      ...session,
      state,
      revision: session.revision + 1,
      draft: { ...session.draft, ...draftPatch },
    });
  }

  function guarded(userId, guard, allowedStates) {
    const session = sessionStore.get(userId);

    if (!session) {
      return failure(FLOW_FAILURE.NO_SESSION);
    }

    if (
      !guard
      || guard.draftToken !== session.draftToken
      || guard.revision !== session.revision
    ) {
      return failure(FLOW_FAILURE.STALE, { session });
    }

    if (!allowedStates.includes(session.state)) {
      return failure(FLOW_FAILURE.INVALID_STATE, { session });
    }

    return success(session);
  }

  return Object.freeze({
    start(userId) {
      const session = save(userId, {
        state: FORM_STATE.WAITING_PIZZERIA,
        draftToken: tokenFactory(),
        requestKey: requestKeyFactory(),
        revision: 0,
        draft: {
          pizzeria: null,
          identityMode: null,
          fio: null,
          message: null,
        },
      });

      return success(session);
    },

    getSession(userId) {
      return sessionStore.get(userId);
    },

    handleText(userId, text) {
      const session = sessionStore.get(userId);

      if (!session) {
        return failure(FLOW_FAILURE.NO_SESSION);
      }

      const handlers = {
        [FORM_STATE.WAITING_PIZZERIA]: {
          validate: validatePizzeria,
          nextState: FORM_STATE.WAITING_IDENTITY,
          field: "pizzeria",
        },
        [FORM_STATE.WAITING_FIO]: {
          validate: validateFio,
          nextState: FORM_STATE.WAITING_MESSAGE,
          field: "fio",
        },
        [FORM_STATE.WAITING_MESSAGE]: {
          validate: validateMessage,
          nextState: FORM_STATE.PREVIEW,
          field: "message",
        },
        [FORM_STATE.EDITING_PIZZERIA]: {
          validate: validatePizzeria,
          nextState: FORM_STATE.PREVIEW,
          field: "pizzeria",
        },
        [FORM_STATE.EDITING_FIO]: {
          validate: validateFio,
          nextState: FORM_STATE.PREVIEW,
          field: "fio",
        },
        [FORM_STATE.EDITING_MESSAGE]: {
          validate: validateMessage,
          nextState: FORM_STATE.PREVIEW,
          field: "message",
        },
      };
      const handler = handlers[session.state];

      if (!handler) {
        return failure(FLOW_FAILURE.INVALID_STATE, { session });
      }

      const validation = handler.validate(text);

      if (!validation.ok) {
        return failure(FLOW_FAILURE.VALIDATION, {
          session,
          field: handler.field,
          validation,
        });
      }

      return success(
        transition(userId, session, handler.nextState, {
          [handler.field]: validation.value,
        }),
      );
    },

    chooseIdentity(userId, identityMode, guard) {
      const checked = guarded(userId, guard, [
        FORM_STATE.WAITING_IDENTITY,
        FORM_STATE.EDITING_IDENTITY,
      ]);

      if (!checked.ok) {
        return checked;
      }

      if (!new Set(["anonymous", "named"]).has(identityMode)) {
        return failure(FLOW_FAILURE.INVALID_CHOICE, { session: checked.session });
      }

      const isEditing = checked.session.state === FORM_STATE.EDITING_IDENTITY;
      const nextState = identityMode === "anonymous"
        ? (isEditing ? FORM_STATE.PREVIEW : FORM_STATE.WAITING_MESSAGE)
        : (isEditing ? FORM_STATE.EDITING_FIO : FORM_STATE.WAITING_FIO);

      return success(
        transition(userId, checked.session, nextState, {
          identityMode,
          fio: null,
        }),
      );
    },

    openEdit(userId, guard) {
      const checked = guarded(userId, guard, [
        FORM_STATE.PREVIEW,
        FORM_STATE.SEND_FAILED,
      ]);

      if (!checked.ok) {
        return checked;
      }

      return success(
        transition(userId, checked.session, FORM_STATE.EDIT_MENU),
      );
    },

    selectEditField(userId, field, guard) {
      const checked = guarded(userId, guard, [FORM_STATE.EDIT_MENU]);

      if (!checked.ok) {
        return checked;
      }

      const states = {
        pizzeria: FORM_STATE.EDITING_PIZZERIA,
        identity: FORM_STATE.EDITING_IDENTITY,
        message: FORM_STATE.EDITING_MESSAGE,
      };
      const nextState = states[field];

      if (!nextState) {
        return failure(FLOW_FAILURE.INVALID_CHOICE, { session: checked.session });
      }

      return success(transition(userId, checked.session, nextState));
    },

    back(userId, guard) {
      const checked = guarded(userId, guard, [
        FORM_STATE.EDIT_MENU,
        ...EDIT_STATES,
      ]);

      if (!checked.ok) {
        return checked;
      }

      const nextState = checked.session.state === FORM_STATE.EDIT_MENU
        ? FORM_STATE.PREVIEW
        : FORM_STATE.EDIT_MENU;

      return success(transition(userId, checked.session, nextState));
    },

    beginSending(userId, guard) {
      const checked = guarded(userId, guard, [FORM_STATE.PREVIEW]);

      if (!checked.ok) {
        return checked;
      }

      return success(
        transition(userId, checked.session, FORM_STATE.SENDING),
        { submission: submissionFromSession(checked.session) },
      );
    },

    retrySending(userId, guard) {
      const checked = guarded(userId, guard, [FORM_STATE.SEND_FAILED]);

      if (!checked.ok) {
        return checked;
      }

      return success(
        transition(userId, checked.session, FORM_STATE.SENDING),
        { submission: submissionFromSession(checked.session) },
      );
    },

    markSendFailed(userId, guard) {
      const checked = guarded(userId, guard, [FORM_STATE.SENDING]);

      if (!checked.ok) {
        return checked;
      }

      return success(
        transition(userId, checked.session, FORM_STATE.SEND_FAILED),
      );
    },

    completeSending(userId, guard) {
      const checked = guarded(userId, guard, [FORM_STATE.SENDING]);

      if (!checked.ok) {
        return checked;
      }

      const submission = submissionFromSession(checked.session);
      sessionStore.delete(userId);

      return Object.freeze({
        ok: true,
        state: FORM_STATE.COMPLETED,
        submission,
      });
    },

    cancel(userId, guard) {
      const session = sessionStore.get(userId);

      if (!session) {
        return failure(FLOW_FAILURE.NO_SESSION);
      }

      if (
        guard
        && (
          guard.draftToken !== session.draftToken
          || guard.revision !== session.revision
        )
      ) {
        return failure(FLOW_FAILURE.STALE, { session });
      }

      sessionStore.delete(userId);
      return Object.freeze({ ok: true });
    },
  });
}
