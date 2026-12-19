import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { accounts, sessions, users } from "@/db/schema";
import { createTestDb, type TestDb } from "@/test/pglite";
import { createAuth, type Auth } from "./auth-factory";
import { loadAuthEnv } from "./auth-env";

let ctx: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDb;
let auth: Auth;
const PASSWORD = "correct horse battery staple";

beforeAll(async () => {
  ctx = await createTestDb();
  db = ctx.db;
  auth = createAuth({ db, secret: "s".repeat(40), baseURL: "http://localhost:3000" });
});
afterAll(async () => ctx.close());

const email = () => `user-${crypto.randomUUID()}@Example.com`;

describe("Better Auth on our schema", () => {
  it("signs up into users with a uuid id and a hashed password", async () => {
    const e = email();
    const res = await auth.api.signUpEmail({ body: { email: e, password: PASSWORD, name: "Ada" } });
    expect(res.user.id).toMatch(/^[0-9a-f-]{36}$/);
    const [row] = await db.select().from(users).where(eq(users.id, res.user.id));
    expect(row).toMatchObject({ name: "Ada", emailVerified: false });
    const [acct] = await db.select().from(accounts).where(eq(accounts.userId, row.id));
    expect(acct.providerId).toBe("credential");
    expect(acct.password).toBeTruthy();
    expect(acct.password).not.toContain(PASSWORD);
  });

  it("signs in, creates a session row, and resolves the session from the cookie", async () => {
    const e = email();
    const up = await auth.api.signUpEmail({ body: { email: e, password: PASSWORD, name: "Bo" } });
    const res = await auth.api.signInEmail({ body: { email: e, password: PASSWORD }, returnHeaders: true });
    const cookie = res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
    expect(cookie).toContain("session_token");

    const rows = await db.select().from(sessions).where(eq(sessions.userId, up.user.id));
    expect(rows.length).toBeGreaterThan(0);

    const session = await auth.api.getSession({ headers: new Headers({ cookie }) });
    expect(session?.user.id).toBe(up.user.id);
    expect(await auth.api.getSession({ headers: new Headers() })).toBeNull();
    expect(await auth.api.getSession({ headers: new Headers({ cookie: "x=y" }) })).toBeNull();
  });

  it("rejects a wrong password, a short password and a duplicate email (case-insensitive)", async () => {
    const e = email();
    await auth.api.signUpEmail({ body: { email: e, password: PASSWORD, name: "Cy" } });
    await expect(auth.api.signInEmail({ body: { email: e, password: "wrong wrong wrong" } })).rejects.toThrow();
    await expect(auth.api.signUpEmail({ body: { email: email(), password: "short", name: "X" } })).rejects.toThrow();
    await expect(auth.api.signUpEmail({ body: { email: e.toUpperCase(), password: PASSWORD, name: "Dup" } })).rejects.toThrow();
  });

  it("signing out invalidates the session", async () => {
    const e = email();
    await auth.api.signUpEmail({ body: { email: e, password: PASSWORD, name: "Di" } });
    const res = await auth.api.signInEmail({ body: { email: e, password: PASSWORD }, returnHeaders: true });
    const headers = new Headers({ cookie: res.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ") });
    expect(await auth.api.getSession({ headers })).not.toBeNull();
    await auth.api.signOut({ headers });
    expect(await auth.api.getSession({ headers })).toBeNull();
  });

  it("deleting a user cascades to sessions and accounts", async () => {
    const e = email();
    const up = await auth.api.signUpEmail({ body: { email: e, password: PASSWORD, name: "Ed" } });
    await db.delete(users).where(eq(users.id, up.user.id));
    expect(await db.select().from(sessions).where(eq(sessions.userId, up.user.id))).toHaveLength(0);
    expect(await db.select().from(accounts).where(eq(accounts.userId, up.user.id))).toHaveLength(0);
  });
});

describe("loadAuthEnv", () => {
  it("requires a 32+ char secret and defaults the URL", () => {
    expect(() => loadAuthEnv({ BETTER_AUTH_SECRET: "short" } as never)).toThrow();
    expect(loadAuthEnv({ BETTER_AUTH_SECRET: "x".repeat(32) } as never).BETTER_AUTH_URL).toBe("http://localhost:3000");
  });
});
