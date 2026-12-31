import type { IncomingHttpHeaders } from "node:http";
import { pressDeviceName } from "@/domain/submit-press";
import type { Auth } from "@/lib/auth-factory";
import type { Authenticate } from "./server";

/** Validate the Better Auth session cookie on a WebSocket upgrade request. Only the cookie is forwarded. */
export function createSessionAuthenticator(auth: Auth): Authenticate {
  return async (headers: IncomingHttpHeaders) => {
    const cookie = headers.cookie;
    if (!cookie) return null;
    try {
      const session = await auth.api.getSession({ headers: new Headers({ cookie }) });
      if (!session) return null;
      return {
        userId: session.user.id,
        device: { sessionId: session.session.id, signedInAt: session.session.createdAt, device: pressDeviceName(headers["user-agent"]) },
      };
    } catch {
      return null; // fail closed
    }
  };
}
