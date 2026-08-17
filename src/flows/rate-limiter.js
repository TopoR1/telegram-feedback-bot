const DEFAULT_LIMIT = 3;
const DEFAULT_WINDOW_MS = 10 * 60 * 1000;

function normalizeUserId(value) {
  const id = String(value).trim();

  if (!/^\d+$/u.test(id) || BigInt(id) <= 0n) {
    throw new TypeError("userId must be a positive integer");
  }

  return BigInt(id).toString();
}

export function createRateLimiter(options = {}) {
  const limit = options.limit ?? DEFAULT_LIMIT;
  const windowMs = options.windowMs ?? DEFAULT_WINDOW_MS;
  const now = options.now ?? Date.now;
  const attempts = new Map();

  if (!Number.isSafeInteger(limit) || limit <= 0) {
    throw new TypeError("limit must be a positive safe integer");
  }

  if (!Number.isFinite(windowMs) || windowMs <= 0) {
    throw new TypeError("windowMs must be a positive number");
  }

  function activeAttempts(userId, currentTime) {
    const normalizedId = normalizeUserId(userId);
    const cutoff = currentTime - windowMs;
    const active = (attempts.get(normalizedId) ?? []).filter(
      (timestamp) => timestamp > cutoff,
    );

    if (active.length === 0) {
      attempts.delete(normalizedId);
    } else {
      attempts.set(normalizedId, active);
    }

    return { normalizedId, active };
  }

  function resultFor(active, currentTime) {
    const allowed = active.length < limit;
    const retryAfterMs = allowed
      ? 0
      : Math.max(1, active[0] + windowMs - currentTime + 1);

    return Object.freeze({
      allowed,
      remaining: Math.max(0, limit - active.length),
      retryAfterMs,
    });
  }

  function cleanupExpired() {
    const currentTime = now();
    const initialSize = attempts.size;

    for (const userId of attempts.keys()) {
      activeAttempts(userId, currentTime);
    }

    return initialSize - attempts.size;
  }

  return Object.freeze({
    check(userId) {
      const currentTime = now();
      const { active } = activeAttempts(userId, currentTime);
      return resultFor(active, currentTime);
    },

    consume(userId) {
      const currentTime = now();
      const { normalizedId, active } = activeAttempts(userId, currentTime);
      const currentResult = resultFor(active, currentTime);

      if (!currentResult.allowed) {
        return currentResult;
      }

      active.push(currentTime);
      attempts.set(normalizedId, active);

      return Object.freeze({
        allowed: true,
        remaining: limit - active.length,
        retryAfterMs: 0,
      });
    },

    reset(userId) {
      return attempts.delete(normalizeUserId(userId));
    },

    cleanupExpired,

    size() {
      cleanupExpired();
      return attempts.size;
    },

    clear() {
      attempts.clear();
    },
  });
}
