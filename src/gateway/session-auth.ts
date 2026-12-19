import type { IncomingHttpHeaders } from "node:http";
import type { Auth } from "@/lib/auth-factory";
import type { Authenticate } from "./server";

/** Validate the Better Auth session cookie on a WebSocket upgrade request. Only the cookie is forwarded. */
export function createSessionAuthenticator(auth: Auth): Authenticate {
  return async (headers: IncomingHttpHeaders) => {
    const cookie = headers.cookie;
    if (!cookie) return null;
    try {
      const session = await auth.api.getSession({ headers: new Headers({ cookie }) });
      return session ? { userId: session.user.id } : null;
    } catch {
      return null; // fail closed
    }
  };
}
