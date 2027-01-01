import { NextResponse, type NextRequest } from "next/server";
import { getSessionCookie } from "better-auth/cookies";

/**
 * Optimistic gate only: it checks that a session cookie exists, not that it is valid.
 * Real authorization happens in verifySession() next to the data (see src/lib/session.ts).
 */
export function proxy(request: NextRequest) {
  if (!getSessionCookie(request)) {
    const url = new URL("/login", request.url);
    url.searchParams.set("next", request.nextUrl.pathname + request.nextUrl.search);
    return NextResponse.redirect(url);
  }
  return NextResponse.next();
}

export const config = {
  matcher: ["/dashboard/:path*", "/profile/:path*", "/applications/:path*", "/outreach/:path*", "/jobs/:path*", "/review/:path*", "/system/:path*", "/network/:path*", "/portfolio/:path*", "/insights/:path*", "/ats-mirror/:path*", "/skills/:path*", "/your-data/:path*", "/my-details/:path*"],
};
