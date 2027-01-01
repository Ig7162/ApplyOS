import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createAuth, type Auth } from "@/lib/auth-factory";
import { createTestDb, type TestDb } from "@/test/pglite";
import { createSessionAuthenticator } from "./session-auth";
import { loadGatewayEnv } from "./env";
import { TERMS_VERSION } from "@/domain/terms";

let ctx: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDb;
let auth: Auth;
beforeAll(async () => {
  ctx = await createTestDb();
  db = ctx.db;
  auth = createAuth({ db, secret: "s".repeat(40), baseURL: "http://localhost:3000" });
});
afterAll(async () => ctx.close());

describe("createSessionAuthenticator (real Better Auth on PGlite)", () => {
  it("maps a valid session cookie to its user and rejects everything else", async () => {
    const email = `gw-${crypto.randomUUID()}@example.com`;
    const up = await auth.api.signUpEmail({ body: { ...{ acceptedTerms: TERMS_VERSION }, email, password: "correct horse battery staple", name: "G" } });
    const res = await auth.api.signInEmail({ body: { email, password: "correct horse battery staple" }, returnHeaders: true });
    const cookie = res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");

    const authenticate = createSessionAuthenticator(auth);
    expect(await authenticate({ cookie, "user-agent": "Mozilla/5.0 (Macintosh) Chrome/143.0.0.0 Safari/537.36" })).toEqual({
      userId: up.user.id,
      device: { sessionId: expect.stringMatching(/^[0-9a-f-]{36}$/), signedInAt: expect.any(Date), device: "Chrome on a Mac" },
    });
    expect(await authenticate({})).toBeNull();
    expect(await authenticate({ cookie: "x=y" })).toBeNull();
    // Always change the first token character (a fixed replacement is a no-op when the token starts with it).
    const tampered = cookie.replace(/=(.)/, (_m, c: string) => `=${c === "Z" ? "Y" : "Z"}`);
    expect(tampered).not.toBe(cookie);
    expect(await authenticate({ cookie: tampered })).toBeNull();
  });
});

describe("loadGatewayEnv session settings", () => {
  const base = { DATABASE_URL: "postgres://a:b@localhost/db", REDIS_URL: "redis://localhost:6379", RUNNER_SECRET_KEY: "k".repeat(32) };
  const secret = { BETTER_AUTH_SECRET: "s".repeat(32) };

  it("requires the auth secret while the session check is on (default)", () => {
    expect(() => loadGatewayEnv(base as never)).toThrow();
    expect(loadGatewayEnv({ ...base, ...secret } as never).GATEWAY_REQUIRE_SESSION).toBe(true);
  });
  it("allows turning the check off in development only", () => {
    const off = { ...base, GATEWAY_REQUIRE_SESSION: "false" };
    expect(loadGatewayEnv({ ...off, NODE_ENV: "development" } as never).GATEWAY_REQUIRE_SESSION).toBe(false);
    expect(() => loadGatewayEnv({ ...off, NODE_ENV: "production" } as never)).toThrow();
  });
});
