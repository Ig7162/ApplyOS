import { hostname } from "node:os";
import pino from "pino";

/** Structured logger. Redacts personal data and secrets; never log resume/EEO/message bodies or tokens. */
export const logger = pino({
  level: process.env.LOG_LEVEL ?? "info",
  // Every line says which build wrote it (set by scripts/apply-patch.sh); `base` replaces pino's pid/hostname default.
  base: { pid: process.pid, hostname: hostname(), build: process.env.BUILD_ID || "dev" },
  redact: {
    paths: [
      "resumeData", "eeoDefaults", "preferences", "generatedMessage", "editedMessage",
      "*.resumeData", "*.eeoDefaults", "*.preferences", "*.generatedMessage", "*.editedMessage",
      "password", "*.password", "*.*.password", "credentials", "*.credentials", "applyosPassword", "*.applyosPassword",
      "VAULT_ENCRYPTION_KEY", "*.VAULT_ENCRYPTION_KEY",
      "token", "*.token", "authorization", "*.authorization", "headers.authorization",
      "secret", "*.secret", "RUNNER_SECRET", "CDP_GUARD_SECRET", "RUNNER_SECRET_KEY",
      "RESET_MAIL_APP_PASSWORD", "*.RESET_MAIL_APP_PASSWORD",
      "GROQ_API_KEY", "GEMINI_API_KEY", "OPENROUTER_API_KEY", "*.GROQ_API_KEY", "*.GEMINI_API_KEY", "*.OPENROUTER_API_KEY", "apiKey", "*.apiKey",
      "VAPID_PRIVATE_KEY", "*.VAPID_PRIVATE_KEY", "endpoint", "*.endpoint", "p256dh", "*.p256dh",
    ],
    censor: "[redacted]",
  },
});
