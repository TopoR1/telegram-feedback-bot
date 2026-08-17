export const ADMIN_RESULT = Object.freeze({
  ADDED: "added",
  ALREADY_ADMIN: "already_admin",
  REMOVED: "removed",
  NOT_FOUND: "not_found",
  PROTECTED_SUPERADMIN: "protected_superadmin",
  UNAUTHORIZED: "unauthorized",
  INVALID_TARGET: "invalid_target",
});

function normalizePositiveId(value) {
  const id = String(value ?? "").trim();

  if (!/^\d+$/u.test(id) || BigInt(id) <= 0n) {
    return null;
  }

  return BigInt(id).toString();
}

function result(status, extra = {}) {
  return Object.freeze({ status, ...extra });
}

function compareIds(left, right) {
  const leftId = BigInt(left.telegramId);
  const rightId = BigInt(right.telegramId);
  return leftId < rightId ? -1 : leftId > rightId ? 1 : 0;
}

export function createAdminService({ adminsRepository, superadminIds }) {
  if (!adminsRepository) {
    throw new TypeError("adminsRepository is required");
  }

  if (!Array.isArray(superadminIds) || superadminIds.length === 0) {
    throw new TypeError("superadminIds must contain at least one Telegram ID");
  }

  const normalizedSuperadminIds = superadminIds.map(normalizePositiveId);

  if (normalizedSuperadminIds.some((id) => id === null)) {
    throw new TypeError("superadminIds must contain only positive integers");
  }

  const superadmins = new Set(normalizedSuperadminIds);

  function isSuperadmin(telegramId) {
    const normalizedId = normalizePositiveId(telegramId);
    return normalizedId !== null && superadmins.has(normalizedId);
  }

  function isAdmin(telegramId) {
    const normalizedId = normalizePositiveId(telegramId);

    return normalizedId !== null
      && (superadmins.has(normalizedId) || adminsRepository.has(normalizedId));
  }

  function listAll() {
    const entries = [...superadmins].map((telegramId) => ({
      telegramId,
      role: "superadmin",
    }));

    for (const admin of adminsRepository.list()) {
      if (!superadmins.has(admin.telegramId)) {
        entries.push({ telegramId: admin.telegramId, role: "admin" });
      }
    }

    return Object.freeze(
      entries.sort(compareIds).map((entry) => Object.freeze(entry)),
    );
  }

  return Object.freeze({
    isSuperadmin,
    isAdmin,

    addAdmin(actorId, targetId) {
      const normalizedActorId = normalizePositiveId(actorId);

      if (!isAdmin(normalizedActorId)) {
        return result(ADMIN_RESULT.UNAUTHORIZED);
      }

      const normalizedTargetId = normalizePositiveId(targetId);

      if (normalizedTargetId === null) {
        return result(ADMIN_RESULT.INVALID_TARGET);
      }

      if (
        superadmins.has(normalizedTargetId)
        || adminsRepository.has(normalizedTargetId)
      ) {
        return result(ADMIN_RESULT.ALREADY_ADMIN, {
          telegramId: normalizedTargetId,
        });
      }

      adminsRepository.add({
        telegramId: normalizedTargetId,
        addedBy: normalizedActorId,
      });

      return result(ADMIN_RESULT.ADDED, { telegramId: normalizedTargetId });
    },

    removeAdmin(actorId, targetId) {
      const normalizedActorId = normalizePositiveId(actorId);

      if (!isAdmin(normalizedActorId)) {
        return result(ADMIN_RESULT.UNAUTHORIZED);
      }

      const normalizedTargetId = normalizePositiveId(targetId);

      if (normalizedTargetId === null) {
        return result(ADMIN_RESULT.INVALID_TARGET);
      }

      if (superadmins.has(normalizedTargetId)) {
        return result(ADMIN_RESULT.PROTECTED_SUPERADMIN, {
          telegramId: normalizedTargetId,
        });
      }

      if (!adminsRepository.remove(normalizedTargetId)) {
        return result(ADMIN_RESULT.NOT_FOUND, {
          telegramId: normalizedTargetId,
        });
      }

      return result(ADMIN_RESULT.REMOVED, { telegramId: normalizedTargetId });
    },

    listAdmins(actorId) {
      if (!isAdmin(actorId)) {
        return result(ADMIN_RESULT.UNAUTHORIZED);
      }

      return result("ok", { admins: listAll() });
    },

    countAdmins() {
      return listAll().length;
    },
  });
}
