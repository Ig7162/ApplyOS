import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TransitionConflictError, transitionApplication } from "@/db/application-transitions";
import { jobPostings, jobSources, users } from "@/db/schema";
import { createTestDb, seedApplication, type TestDb } from "@/test/pglite";
import { cancelQueuedApplication, createApplication, listApplications, retryApplication } from "./applications";

let ctx: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDb;
beforeAll(async () => {
  ctx = await createTestDb();
  db = ctx.db;
});
afterAll(async () => ctx.close());

const input = (over: Partial<{ jobUrl: string; company: string; role: string }> = {}) => ({
  jobUrl: "https://boards.greenhouse.io/acme/jobs/1",
  company: "Acme",
  role: "Engineer",
  ...over,
});

describe("createApplication", () => {
  it("needs a default profile", async () => {
    const [u] = await db.insert(users).values({ email: `${crypto.randomUUID()}@example.com` }).returning();
    expect(await createApplication(db, u.id, input())).toEqual({ kind: "no_profile" });
  });

  it("queues a normalized application with the detected ATS", async () => {
    const { user } = await seedApplication(db);
    const r = await createApplication(db, user.id, input({ jobUrl: "https://boards.greenhouse.io/acme/jobs/9?gh_src=x#apply" }));
    expect(r.kind).toBe("created");
    const [row] = await listApplications(db, user.id);
    expect(row).toMatchObject({ status: "QUEUED", company: "Acme" });
  });

  it("returns the existing row for the same posting, however it is tracked", async () => {
    const { user } = await seedApplication(db);
    const a = await createApplication(db, user.id, input());
    const b = await createApplication(db, user.id, input({ jobUrl: "https://boards.greenhouse.io/acme/jobs/1/?utm_source=x" }));
    expect(a.kind).toBe("created");
    expect(b).toMatchObject({ kind: "duplicate", id: a.kind === "created" ? a.id : "" });
  });

  it("rejects non-public and malformed URLs", async () => {
    const { user } = await seedApplication(db);
    expect((await createApplication(db, user.id, input({ jobUrl: "http://169.254.169.254/x" }))).kind).toBe("invalid");
    expect((await createApplication(db, user.id, input({ jobUrl: "nope" }))).kind).toBe("invalid");
  });

  it("rejects LinkedIn and Indeed links without inserting a row, but accepts a Greenhouse link", async () => {
    const { user } = await seedApplication(db);
    const before = (await listApplications(db, user.id)).length;
    for (const jobUrl of [
      "https://linkedin.com/jobs/view/123",
      "https://www.linkedin.com/jobs/view/123",
      "https://uk.linkedin.com/jobs/view/123",
      "https://indeed.com/viewjob?jk=abc",
      "https://www.indeed.com/viewjob?jk=abc",
      "https://uk.indeed.com/viewjob?jk=abc",
      "https://www.indeed.co.uk/viewjob?jk=abc",
    ]) {
      const r = await createApplication(db, user.id, input({ jobUrl }));
      expect(r, jobUrl).toMatchObject({ kind: "invalid", error: expect.stringContaining("company's own application link") });
    }
    expect(await listApplications(db, user.id)).toHaveLength(before);
    expect((await createApplication(db, user.id, input({ jobUrl: "https://boards.greenhouse.io/acme/jobs/777" }))).kind).toBe("created");
  });

  it("allows two users to queue the same posting", async () => {
    const a = await seedApplication(db);
    const b = await seedApplication(db);
    expect((await createApplication(db, a.user.id, input())).kind).toBe("created");
    expect((await createApplication(db, b.user.id, input())).kind).toBe("created");
  });
});

describe("listApplications", () => {
  it("lists only the caller's applications", async () => {
    const a = await seedApplication(db);
    const b = await seedApplication(db);
    const ids = (await listApplications(db, a.user.id)).map((r) => r.id);
    expect(ids).toContain(a.app.id);
    expect(ids).not.toContain(b.app.id);
  });
});

describe("cancel and retry", () => {
  it("cancels a queued application, and only for its owner", async () => {
    const { app, user } = await seedApplication(db);
    const other = await seedApplication(db);
    expect(await cancelQueuedApplication(db, other.user.id, app.id)).toBeNull();
    const done = await cancelQueuedApplication(db, user.id, app.id);
    expect(done).toMatchObject({ status: "FAILED", failureCode: "CANCELLED" });
    await expect(cancelQueuedApplication(db, user.id, app.id)).rejects.toBeInstanceOf(TransitionConflictError);
  });

  it("retries a failed application, bumping the attempt, and refuses a non-failed one", async () => {
    const { app, user } = await seedApplication(db);
    await expect(retryApplication(db, user.id, app.id)).rejects.toBeInstanceOf(TransitionConflictError);
    await transitionApplication(db, { id: app.id, from: "QUEUED", to: "FAILED", actor: "SYSTEM", failureCode: "AUTOMATION_ERROR", failureReason: "x" });
    const other = await seedApplication(db);
    expect(await retryApplication(db, other.user.id, app.id)).toBeNull();
    const again = await retryApplication(db, user.id, app.id);
    expect(again).toMatchObject({ status: "QUEUED", attemptCount: 1 });
  });
});

describe("listApplications location", () => {
  it("takes the place from the posting the link came from, else null", async () => {
    const { user } = await seedApplication(db);
    const made = await createApplication(db, user.id, input({ jobUrl: "https://boards.greenhouse.io/acme/jobs/555" }));
    const [source] = await db.insert(jobSources).values({ ats: "GREENHOUSE", slug: "acme-loc", label: "Acme" }).returning();
    await db.insert(jobPostings).values({ sourceId: source.id, externalId: "555", title: "Engineer", location: "Raleigh, NC", url: "https://boards.greenhouse.io/acme/jobs/555", urlNormalized: (await listApplications(db, user.id)).find((r) => r.id === (made.kind === "created" ? made.id : ""))!.jobUrlNormalized });
    const rows = await listApplications(db, user.id);
    expect(rows.find((r) => r.jobUrl.endsWith("/555"))?.location).toBe("Raleigh, NC");
    expect(rows.find((r) => !r.jobUrl.endsWith("/555"))?.location).toBeNull();
  });
});
