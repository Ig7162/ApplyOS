import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { saveFormCopy } from "@/db/form-copies";
import { createTestDb, seedApplication, type TestDb } from "@/test/pglite";
import { readZip } from "@/lib/zip";

const state = vi.hoisted(() => ({ db: undefined as unknown, session: null as null | { userId: string; email: string; name: string } }));
vi.mock("@/db", () => ({ get db() { return state.db; } }));
vi.mock("@/lib/session", () => ({
  verifySession: async () => {
    if (!state.session) throw new Error("redirect:/login");
    return state.session;
  },
}));

let ctx: Awaited<ReturnType<typeof createTestDb>>;
let admin: { id: string; email: string };
let other: { id: string; email: string };
beforeAll(async () => {
  ctx = await createTestDb();
  state.db = ctx.db;
  admin = (await seedApplication(ctx.db as TestDb)).user;
  other = (await seedApplication(ctx.db as TestDb)).user;
  vi.stubEnv("OPS_ADMIN_EMAILS", admin.email);
  for (const [user, signature] of [[admin, "a".repeat(64)], [other, "b".repeat(64)]] as const) {
    await saveFormCopy(ctx.db, user.id, { ats: "other", host: `${signature[0]}.example.test`, hostFamily: "example.test", signature, fields: [], html: "<p>form</p>" });
  }
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await ctx.close();
});

describe("GET /api/system/form-copies", () => {
  const get = async () => (await import("./route")).GET();
  const as = (u: { id: string; email: string } | null) => (state.session = u && { userId: u.id, email: u.email, name: "n" });

  it("needs a session", async () => {
    as(null);
    await expect(get()).rejects.toThrow("redirect:/login");
  });

  it("is not there for anyone but an admin", async () => {
    as(other);
    expect((await get()).status).toBe(404);
  });

  it("gives the admin a zip of their own copies and a manifest", async () => {
    as(admin);
    const res = await get();
    expect(res.headers.get("content-type")).toBe("application/zip");
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    const files = readZip(Buffer.from(await res.arrayBuffer()));
    expect(files.map((f) => f.path)).toEqual(["manifest.json", "copies/1.html"]);
    expect(JSON.parse(files[0]!.content).copies).toMatchObject([{ file: "copies/1.html", host: "a.example.test" }]);
  });
});
