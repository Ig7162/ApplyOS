import { betterAuth, type BetterAuthPlugin } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import type { Db } from "@/db/application-transitions";
import { accounts, sessions, users, verifications } from "@/db/schema";

export interface AuthConfig {
  db: Db;
  /** >= 32 chars. Used to sign cookies and encrypt tokens. */
  secret: string;
  /** Public origin of the Next app, e.g. http://localhost:3000. */
  baseURL: string;
  trustedOrigins?: string[];
  plugins?: BetterAuthPlugin[];
}

/**
 * Framework-neutral Better Auth instance (also used by the gateway and tests).
 * The Next app adds the nextCookies() plugin in src/lib/auth.ts.
 *
 * Mapping onto our schema: Better Auth's user/session/account/verification models live in
 * users/sessions/accounts/verifications with uuid ids; `image` is stored in users.image_url.
 */
export function createAuth(cfg: AuthConfig) {
  return betterAuth({
    database: drizzleAdapter(cfg.db, {
      provider: "pg",
      schema: { users, sessions, accounts, verifications },
    }),
    secret: cfg.secret,
    baseURL: cfg.baseURL,
    trustedOrigins: cfg.trustedOrigins ?? [cfg.baseURL],
    user: { modelName: "users", fields: { image: "imageUrl" } },
    session: {
      modelName: "sessions",
      expiresIn: 60 * 60 * 24 * 30,
      updateAge: 60 * 60 * 24,
    },
    account: { modelName: "accounts" },
    verification: { modelName: "verifications" },
    advanced: { database: { generateId: "uuid" } },
    emailAndPassword: {
      enabled: true,
      minPasswordLength: 12,
      maxPasswordLength: 128,
      autoSignIn: true,
      // No email infrastructure yet; flip this on together with an email sender.
      requireEmailVerification: false,
    },
    plugins: cfg.plugins ?? [],
  });
}

export type Auth = ReturnType<typeof createAuth>;
