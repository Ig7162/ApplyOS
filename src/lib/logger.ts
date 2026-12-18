import pino from "pino";

/** Structured logger. Redacts personal data and secrets; never log resume/EEO/message bodies or tokens. */
export const logger = pino({
  level: process.env.LOG_LEVEL ?? "info",
  redact: {
    paths: [
      "resumeData", "eeoDefaults", "preferences", "generatedMessage", "editedMessage",
      "*.resumeData", "*.eeoDefaults", "*.preferences", "*.generatedMessage", "*.editedMessage",
      "token", "*.token", "authorization", "*.authorization", "headers.authorization",
      "secret", "*.secret", "RUNNER_SECRET", "CDP_GUARD_SECRET", "RUNNER_SECRET_KEY",
    ],
    censor: "[redacted]",
  },
});
