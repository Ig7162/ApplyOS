import { betterAuth, type BetterAuthPlugin } from "better-auth";
import { APIError } from "better-auth/api";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { eq } from "drizzle-orm";
import type { Db } from "@/db/application-transitions";
import { accounts, sessions, users, verifications } from "@/db/schema";
import { RESET_LINK_MINUTES } from "@/domain/reset-link";
import { TERMS_REQUIRED, TERMS_VERSION } from "@/domain/terms";

export interface AuthConfig {
  db: Db;
  /** >= 32 chars. Used to sign cookies and encrypt tokens. */
  secret: string;
  /** Public origin of the Next app, e.g. http://localhost:3000. */
  baseURL: string;
  trustedOrigins?: string[];
  plugins?: BetterAuthPlugin[];
  /** Left out = password reset is off. Must return at once and never throw, or its timing would show which emails exist. */
  sendResetPassword?: (request: { userId: string; email: string; token: string }) => void;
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
    user: {
      modelName: "users",
      fields: { image: "imageUrl" },
      // Set only by the hook below: a request can neither send them nor read them back.
      additionalFields: {
        termsAcceptedAt: { type: "date", required: false, input: false, returned: false },
        termsVersion: { type: "string", required: false, input: false, returned: false },
      },
    },
    // On the account itself rather than on one page: every way of making one through Better Auth comes here, the
    // /api/auth route handler included. The sign-up body must name the version being agreed to.
    databaseHooks: {
      user: {
        create: {
          before: async (user, context) => {
            const body = context?.body as { acceptedTerms?: unknown } | undefined;
            if (body?.acceptedTerms !== TERMS_VERSION) throw new APIError("BAD_REQUEST", { message: TERMS_REQUIRED });
            return { data: { ...user, termsAcceptedAt: new Date(), termsVersion: TERMS_VERSION } };
          },
        },
      },
    },
    session: {
      modelName: "sessions",
      expiresIn: 60 * 60 * 24 * 30,
      updateAge: 60 * 60 * 24,
    },
    account: { modelName: "accounts" },
    // Hashed: a copy of the database holds no working reset link.
    verification: { modelName: "verifications", storeIdentifier: "hashed" },
    advanced: { database: { generateId: "uuid" } },
    emailAndPassword: {
      enabled: true,
      minPasswordLength: 12,
      maxPasswordLength: 128,
      autoSignIn: true,
      // Reset mail exists only where the server's owner set it up, so signing in cannot depend on a mail arriving.
      requireEmailVerification: false,
      resetPasswordTokenExpiresIn: RESET_LINK_MINUTES * 60,
      // Whoever knew the old password is signed out everywhere.
      revokeSessionsOnPasswordReset: true,
      ...(cfg.sendResetPassword
        ? {
            sendResetPassword: async ({ user, token }: { user: { id: string; email: string }; token: string }) => cfg.sendResetPassword?.({ userId: user.id, email: user.email, token }),
            // Earlier links for the same account stop working too. The new password is already saved, so this must not throw.
            onPasswordReset: async ({ user }: { user: { id: string } }) => {
              await cfg.db.delete(verifications).where(eq(verifications.value, user.id)).catch(() => undefined);
            },
          }
        : {}),
    },
    plugins: cfg.plugins ?? [],
  });
}

export type Auth = ReturnType<typeof createAuth>;
