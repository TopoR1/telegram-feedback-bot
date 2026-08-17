const DEFAULT_TTL_MS = 30 * 60 * 1000;
const DEFAULT_CLEANUP_INTERVAL_MS = 60 * 1000;

function normalizeUserId(value) {
  const id = String(value).trim();

  if (!/^\d+$/u.test(id) || BigInt(id) <= 0n) {
    throw new TypeError("userId must be a positive integer");
  }

  return BigInt(id).toString();
}

export function createSessionStore(options = {}) {
  const ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
  const cleanupIntervalMs =
    options.cleanupIntervalMs ?? DEFAULT_CLEANUP_INTERVAL_MS;
  const now = options.now ?? Date.now;
  const setIntervalFn = options.setIntervalFn ?? setInterval;
  const clearIntervalFn = options.clearIntervalFn ?? clearInterval;

  if (!Number.isFinite(ttlMs) || ttlMs <= 0) {
    throw new TypeError("ttlMs must be a positive number");
  }

  if (!Number.isFinite(cleanupIntervalMs) || cleanupIntervalMs < 0) {
    throw new TypeError("cleanupIntervalMs must be a non-negative number");
  }

  const sessions = new Map();
  let cleanupTimer = null;

  function cleanupExpired() {
    const currentTime = now();
    let removed = 0;

    for (const [userId, entry] of sessions) {
      if (entry.expiresAt <= currentTime) {
        sessions.delete(userId);
        removed += 1;
      }
    }

    return removed;
  }

  if (cleanupIntervalMs > 0) {
    cleanupTimer = setIntervalFn(cleanupExpired, cleanupIntervalMs);
    cleanupTimer?.unref?.();
  }

  return Object.freeze({
    set(userId, session) {
      sessions.set(normalizeUserId(userId), {
        session,
        expiresAt: now() + ttlMs,
      });
      return session;
    },

    get(userId) {
      const normalizedId = normalizeUserId(userId);
      const entry = sessions.get(normalizedId);

      if (!entry) {
        return null;
      }

      if (entry.expiresAt <= now()) {
        sessions.delete(normalizedId);
        return null;
      }

      return entry.session;
    },

    delete(userId) {
      return sessions.delete(normalizeUserId(userId));
    },

    size() {
      cleanupExpired();
      return sessions.size;
    },

    cleanupExpired,

    close() {
      if (cleanupTimer !== null) {
        clearIntervalFn(cleanupTimer);
        cleanupTimer = null;
      }

      sessions.clear();
    },
  });
}
