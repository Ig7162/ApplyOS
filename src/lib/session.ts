import "server-only";
import { cache } from "react";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getAuth } from "./auth";

export interface VerifiedSession {
  userId: string;
  email: string;
  name: string;
}

/** Resolve the session for this request (deduplicated per render). Returns null when signed out. */
export const getSession = cache(async (): Promise<VerifiedSession | null> => {
  const s = await getAuth().api.getSession({ headers: await headers() });
  return s ? { userId: s.user.id, email: s.user.email, name: s.user.name } : null;
});

/**
 * Data Access Layer entry point. Call this inside every page, route handler and Server Action
 * that touches user data; layouts and the proxy are not security boundaries.
 */
export const verifySession = cache(async (): Promise<VerifiedSession> => {
  const s = await getSession();
  if (!s) redirect("/login");
  return s;
});
