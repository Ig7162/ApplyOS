import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Logger } from "pino";
import * as schema from "@/db/schema";
import {
  buildFindMessages, linkedinSearchUrl, namedInPosting, noteRequestSchema, peoplePageUrls, preparePosting, verifyPerson,
  type SourceText,
} from "@/domain/hiring-manager";
import { createTestDb, seedApplication, type TestDb } from "@/test/pglite";
import type { AiRuntime } from "@/worker/ai/session";
import { processHiringFind, processHiringNote } from "@/worker/processors/hiring-manager";
import { getHiringView, requestNote } from "./hiring-manager-service";
import { PEOPLE_TTL_S, readFind } from "./hiring-manager-store";

const job = { company: "Acme", role: "Software Engineer" };
const posting = (text: string): SourceText => ({ source: "job posting", kind: "posting", text });
const team: SourceText = { source: "acme.com/team", kind: "team", text: "Our team\nSam Rivera\nDesigner\nPriya Shah\nEngineering Manager\n" };

describe("verifyPerson", () => {
  it("keeps only a name and title that stand together verbatim", () => {
    expect(verifyPerson({ name: "Priya Shah", title: "Engineering Manager" }, team, job)).toMatchObject({ confidence: "medium", source: "acme.com/team" });
    expect(verifyPerson({ name: "Priya Shaw", title: "Engineering Manager" }, team, job)).toBeNull();
    expect(verifyPerson({ name: "Priya Shah", title: "Head of Platform" }, team, job)).toBeNull();
    // The next card's title is not this person's.
    expect(verifyPerson({ name: "Sam Rivera", title: "Engineering Manager" }, team, job)).toBeNull();
    expect(verifyPerson({ name: "Jo Park", title: "Engineering Manager" }, { ...team, text: "Great tool. Jo Park, Engineering Manager at Globex" }, job)).toBeNull();
  });

  it("finds people the posting names, quotes at most 15 words and drops addresses", () => {
    const text = preparePosting("You will build APIs with a small group. This role reports to our Engineering Manager, Priya Shah, on the platform side of the company every day.\nRecruiter: Dana Cole (dana.cole@acme.com)");
    const found = namedInPosting(posting(text), job);
    expect(found.map((p) => [p.name, p.title, p.confidence])).toEqual([["Priya Shah", "Engineering Manager", "high"], ["Dana Cole", "Recruiter", "high"]]);
    for (const p of found) expect(p.why.split(/\s+/).length).toBeLessThanOrEqual(15);
    expect(JSON.stringify([found, buildFindMessages(job, [posting(text)])])).not.toContain("dana.cole@");
  });
});

describe("source limits", () => {
  it("reads only the company's own pages through the reader", () => {
    expect(peoplePageUrls("acme.com").map((p) => p.url)).toEqual(
      ["", "about", "team", "careers"].map((p) => `https://r.jina.ai/https://acme.com/${p}`),
    );
    for (const host of ["linkedin.com", "www.linkedin.com", "indeed.com", "glassdoor.com", "google.com", "bing.com", "duckduckgo.com", "hunter.io", "rocketreach.co"]) {
      expect(peoplePageUrls(host)).toEqual([]);
    }
  });

  it("links a LinkedIn search from company and role, and takes only what the user gives", () => {
    expect(linkedinSearchUrl("Acme", "Software Engineer")).toBe("https://www.linkedin.com/search/results/people/?keywords=Acme+Software+Engineer");
    expect(noteRequestSchema.safeParse({ channel: "EMAIL", name: "Priya Shah" }).success).toBe(false);
    expect(noteRequestSchema.safeParse({ channel: "LINKEDIN", name: "Priya Shah", linkedinUrl: "https://www.linkedin.com/search/results/people/" }).success).toBe(false);
  });
});

describe("finder and draft", () => {
  let db: TestDb;
  let close: () => Promise<void>;
  beforeAll(async () => ({ db, close } = await createTestDb()));
  afterAll(async () => close());

  it("caches per user for 7 days, drafts through approval, and logs no names", async () => {
    const data = new Map<string, string>();
    const ttls = new Map<string, number>();
    const redis = {
      get: async (k: string) => data.get(k) ?? null,
      set: async (k: string, v: string, _m: "EX", s: number) => void (data.set(k, v), ttls.set(k, s)),
      incr: async () => 1,
      expire: async () => 1,
    };
    const log = { warn: vi.fn(), error: vi.fn(), info: vi.fn() };
    const { user, app } = await seedApplication(db, { jobUrl: "https://acme.com/jobs/1", jobUrlNormalized: "acme.com/jobs/hm1" });
    const other = await seedApplication(db);
    const replies = [
      JSON.stringify({ people: [{ name: "Priya Shah", title: "Engineering Manager", source: "team" }, { name: "Made Up", title: "CTO", source: "team" }] }),
      // A claim the candidate's data does not back: refused twice, then the template.
      JSON.stringify({ message: "Hi Priya, I have run Kubernetes for 9 years and would love to talk." }),
      JSON.stringify({ message: "Hi Priya, I have run Kubernetes for 9 years and would love to talk." }),
    ];
    const ai = { createSession: () => ({ ask: async () => ({ ok: true, provider: "gemini", text: replies.shift()! }) }) } as unknown as AiRuntime;
    const fetcher = { fetchText: vi.fn(async (url: string) => (url.endsWith("/team") ? `${team.text}${"We build things together. ".repeat(6)}` : "")) };
    const deps = { db, redis, ai, fetcher, log: log as unknown as Logger };

    await processHiringFind({ data: { userId: user.id, applicationId: app.id } }, deps);
    expect(await readFind(redis, user.id, app.id)).toMatchObject({ state: "DONE", people: [{ name: "Priya Shah" }] });
    expect([...ttls.values()]).toEqual([PEOPLE_TTL_S]);
    expect(await getHiringView(db, redis, other.user.id, app.id)).toBeNull();

    const request = { channel: "LINKEDIN" as const, name: "Priya Shah", linkedinUrl: "https://www.linkedin.com/in/priya" };
    const enqueue = vi.fn(async () => {});
    await requestNote({ db, redis, enqueue }, user.id, app.id, { ...request, name: "Somebody Else" });
    expect(enqueue).not.toHaveBeenCalled();
    await processHiringNote({ data: { userId: user.id, applicationId: app.id, request } }, deps);

    const drafts = await db.select().from(schema.outreachDrafts);
    expect(drafts).toHaveLength(1);
    expect(drafts[0]).toMatchObject({ userId: user.id, status: "DRAFT", approvedAt: null, recruiterName: "Priya Shah" });
    expect(drafts[0]!.generatedMessage).not.toContain("Kubernetes");
    expect(drafts[0]!.generatedMessage).not.toMatch(/applied/i);
    const logged = JSON.stringify([log.info.mock.calls, log.warn.mock.calls, log.error.mock.calls]);
    expect(logged).not.toMatch(/Priya|Engineering Manager|linkedin|We build/);
  });
});
