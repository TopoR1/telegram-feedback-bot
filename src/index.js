import "dotenv/config";

import { runApplication } from "./application.js";
import { ConfigError, loadConfig } from "./config.js";
import { createLogger } from "./utils/logger.js";

const logger = createLogger();

try {
  const config = loadConfig();
  await runApplication(config, { logger });
} catch (error) {
  if (error instanceof ConfigError) {
    console.error(`Configuration error: ${error.message}`);
  } else {
    logger.error("application.fatal", {
      operation: "run_application",
      error,
    });
  }

  process.exitCode = 1;
}
