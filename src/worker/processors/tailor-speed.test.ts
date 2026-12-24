import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import pino from "pino";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applications, candidateProfiles } from "@/db/schema";
import { getLatestTailored, getTailoringState, saveResumeFacts, setTailoringState } from "@/db/tailored-resumes";
import { sampleFacts, samplePosting, sampleReply, sampleResume } from "@/domain/resume-test-data";
import { readProposal } from "@/lib/rewrite-proposals";
import { LocalDiskStorage } from "@/lib/storage";
import { createTestDb, seedApplication } from "@/test/pglite";
import { createAiRuntime } from "../ai/session";
import { aiEnv, completion, fakeClock, fakeCounters, fakeFetch, type SentRequest } from "../ai/test-fakes";
import { processBulletRewrite, processResumeTailor } from "./resume-tailor";

let t: Awaited<ReturnType<typeof createTestDb>>;
let dir: string;
let storage: LocalDiskStorage;
beforeAll(async () => {
  t = await createTestDb();
  dir = await mkdtemp(path.join(tmpdir(), "tailor-speed-"));
  storage = new LocalDiskStorage(dir);
});
afterAll(async () => {
  await t.close();
  await rm(dir, { recursive: true, force: true });
});

async function seed() {
  const s = await seedApplication(t.db);
  await t.db.update(candidateProfiles).set({ resumeData: sampleResume }).where(eq(candidateProfiles.id, s.profile.id));
  await saveResumeFacts(t.db, s.user.id, sampleFacts);
  await setTailoringState(t.db, s.user.id, s.app.id, { postingText: samplePosting });
  return { userId: s.user.id, applicationId: s.app.id };
}

function deps(handler: (req: SentRequest) => Response | Promise<Response>) {
  const lines: Record<string, unknown>[] = [];
  const log = pino({ level: "info" }, { write: (line: string) => void lines.push(JSON.parse(line) as Record<string, unknown>) });
  const clock = fakeClock();
  const fake = fakeFetch(handler);
  const ai = createAiRuntime(aiEnv(), { fetch: fake.fetch, redis: fakeCounters(), clock });
  return { db: t.db, storage, ai, fetcher: null, log, lines, clock, sent: fake.sent };
}
const good = () => completion(sampleReply("Reduced CI time from 20 to 8 min with Playwright", []));

describe("tailoring speed", () => {
  it("logs durations only, per stage", async () => {
    const ids = await seed();
    const d = deps(good);
    await processResumeTailor({ data: ids, timestamp: Date.now() - 50 }, d);
    const timing = d.lines.find((l) => l.msg === "resume.tailor_timing")!;
    for (const key of ["queueWaitMs", "postingFetchMs", "modelMs", "lintMs", "pdfMs", "totalMs"]) expect(timing[key]).toEqual(expect.any(Number));
    expect(timing.provider).toBe("groq");
    const logged = JSON.stringify(d.lines);
    for (const content of ["Playwright", "Ohana", "Kubernetes", "Jane"]) expect(logged).not.toContain(content);
    expect((await getTailoringState(t.db, ids.userId, ids.applicationId))?.generation).toBeNull();
  });

  it("moves to the next provider at once instead of sleeping on a rate limit", async () => {
    const ids = await seed();
    const d = deps((req) => (req.url.includes("groq") ? new Response("", { status: 429, headers: { "retry-after": "30" } }) : good()));
    await processResumeTailor({ data: ids }, d);
    expect(d.sent).toHaveLength(2);
    expect(d.clock.sleeps).toEqual([]);
    expect(await getLatestTailored(t.db, ids.userId, ids.applicationId)).not.toBeNull();
  });

  it("ends a hung request as a failure the card can show", async () => {
    const ids = await seed();
    const d = deps(() => new Promise<Response>(() => undefined));
    await processResumeTailor({ data: ids }, { ...d, timeoutMs: 50 });
    expect((await getTailoringState(t.db, ids.userId, ids.applicationId))?.generation).toBe("TIMEOUT");
  });
});

describe("rewriting one bullet", () => {
  async function drafted() {
    const ids = await seed();
    await processResumeTailor({ data: ids }, deps(good));
    return { ...ids, rowId: (await getLatestTailored(t.db, ids.userId, ids.applicationId))!.id };
  }
  const store = () => {
    const values = new Map<string, string>();
    return { values, get: async (k: string) => values.get(k) ?? null, set: async (k: string, v: string) => void values.set(k, v), del: async (k: string) => void values.delete(k) };
  };
  const rewrite = async (reply: string) => {
    const ids = await drafted();
    const redis = store();
    const d = deps(() => completion(reply));
    await processBulletRewrite({ data: { ...ids, at: "w0:0" } }, { ...d, redis });
    return { ids, redis, d };
  };

  it("uses the fast provider, suggests, and leaves the draft alone", async () => {
    const { ids, redis, d } = await rewrite('{"text":"Automated CI checks, cutting run time from 20 to 8 min with Playwright"}');
    expect(d.sent).toHaveLength(1);
    expect(d.sent[0]!.url).toContain("groq");
    expect(await readProposal(redis, ids.rowId, "w0:0")).toMatchObject({ status: "READY" });
    expect((await getLatestTailored(t.db, ids.userId, ids.applicationId))!.content.experience[0]!.bullets[0]!.text).toMatch(/^Reduced/);
  });

  it.each(['{"text":"Cut CI time by 75% with Playwright"}', '{"text":"Ran CI on Kubernetes from 20 to 8 min"}'])("discards an invented claim: %s", async (reply) => {
    const { ids, redis } = await rewrite(reply);
    const proposal = await readProposal(redis, ids.rowId, "w0:0");
    expect(proposal?.status).toBe("FAILED");
    expect(proposal?.text).toBeUndefined();
  });

  it("does nothing for a row that is not the owner's", async () => {
    const ids = await drafted();
    const other = await seed();
    const redis = store();
    const d = deps(good);
    await processBulletRewrite({ data: { ...other, rowId: ids.rowId, at: "w0:0" } }, { ...d, redis });
    expect(d.sent).toHaveLength(0);
    expect(redis.values.size).toBe(0);
  });
});

describe("a posting that cannot be read", () => {
  const stored = async (ids: { userId: string; applicationId: string }) => (await getTailoringState(t.db, ids.userId, ids.applicationId))?.postingText;

  it.each([
    ["a hung reader", () => new Promise<string>(() => undefined)],
    ["a sign-in wall", async () => "Acme Careers. Sign In. Search for Jobs. ".repeat(20)],
  ])("writes the draft anyway after %s, and does not read it again", async (_name, fetchText) => {
    const ids = await seed();
    await setTailoringState(t.db, ids.userId, ids.applicationId, { postingText: null });
    const jobUrl = `https://acme.wd1.myworkdayjobs.com/careers/job/${ids.applicationId}`;
    await t.db.update(applications).set({ jobUrl }).where(eq(applications.id, ids.applicationId));
    let reads = 0;
    const d = { ...deps(good), fetcher: { fetchText: () => (reads++, fetchText()) }, fetchTimeoutMs: 20, unreadable: new Map<string, number>() };
    await processResumeTailor({ data: ids }, d);
    expect(await getLatestTailored(t.db, ids.userId, ids.applicationId)).not.toBeNull();
    expect(await stored(ids)).toBeNull();
    await processResumeTailor({ data: ids }, d);
    expect(reads).toBe(1);
  });

  it("asks the fast provider first when the request fits", async () => {
    const ids = await seed();
    const d = deps(good);
    await processResumeTailor({ data: ids }, d);
    expect(d.sent[0]!.url).toContain("groq");
  });
});
