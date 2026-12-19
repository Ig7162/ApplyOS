import "server-only";
import { nextCookies } from "better-auth/next-js";
import { db } from "@/db";
import { createAuth, type Auth } from "./auth-factory";
import { loadAuthEnv } from "./auth-env";

const globalForAuth = globalThis as unknown as { applyosAuth?: Auth };

/** Lazy singleton so importing this module never requires auth env (e.g. during type generation). */
export function getAuth(): Auth {
  if (!globalForAuth.applyosAuth) {
    const e = loadAuthEnv();
    globalForAuth.applyosAuth = createAuth({
      db,
      secret: e.BETTER_AUTH_SECRET,
      baseURL: e.BETTER_AUTH_URL,
      // nextCookies must be the last plugin: it lets Server Actions set the session cookie.
      plugins: [nextCookies()],
    });
  }
  return globalForAuth.applyosAuth;
}
