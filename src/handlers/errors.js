export function createBotErrorHandler({ logger }) {
  if (!logger) {
    throw new TypeError("logger is required");
  }

  return function botErrorHandler(botError) {
    logger.error("telegram.update_failed", {
      operation: "process_update",
      error: botError?.error ?? botError,
    });
  };
}
