import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { saveDemoSettings } from "@/db/demo-mode";
import { candidateProfiles } from "@/db/schema";
import { resumeDataSchema } from "@/db/types";
import { extractPdf } from "@/lib/ats-extract";
import { createTestDb, seedApplication } from "@/test/pglite";
import { GET } from "./route";

const state = vi.hoisted(() => ({ userId: "", db: undefined as unknown }));
vi.mock("@/db", () => ({
  get db() {
    return state.db;
  },
}));
vi.mock("@/lib/session", () => ({ verifySession: async () => ({ userId: state.userId }) }));

let t: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  t = await createTestDb();
  state.db = t.db;
});
afterAll(() => t.close());

const text = async (res: Response) =>
  (await extractPdf(new Uint8Array(await res.arrayBuffer()))).pages.flatMap((p) => p.items.map((i) => i.text)).join(" ");

describe("profile resume download", () => {
  it("downloads the owner's profile as written, masked in demo mode, and nothing without a profile", async () => {
    const { user } = await seedApplication(t.db);
    const resume = resumeDataSchema.parse({
      schemaVersion: 1,
      basics: { fullName: "Zoë Quinn", email: "zoe@real.test", location: { city: "Wilmington", region: "NC", country: "US" }, links: [] },
      work: [{ company: "Acme", title: "Intern", location: "Durham", startDate: "2025-06", endDate: "2025-08", highlights: ["Cut build time by 40% with caching"] }],
      education: [{ institution: "State University", degree: "BS", endDate: "2026-12", gpa: "3.21" }],
      skills: [{ name: "Languages", keywords: ["TypeScript"] }],
    });
    await t.db.update(candidateProfiles).set({ resumeData: resume }).where(eq(candidateProfiles.userId, user.id));
    state.userId = user.id;

    const res = await GET();
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Disposition")).toBe('attachment; filename="Zoe-Quinn-Resume.pdf"');
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
    const pdf = await text(res);
    for (const kept of ["Zoë Quinn", "zoe@real.test", "Acme", "Cut build time by 40% with caching", "State University", "TypeScript"]) expect(pdf).toContain(kept);
    expect(pdf).not.toMatch(/Wilmington|Durham|3\.21/);

    await saveDemoSettings(t.db, user.id, { on: true });
    const demo = await GET();
    expect(demo.headers.get("Content-Disposition")).toBe('attachment; filename="Alex-Rivera-Resume.pdf"');
    expect(await text(demo)).not.toMatch(/Quinn|zoe@/);

    state.userId = "00000000-0000-4000-8000-000000000000";
    expect((await GET()).status).toBe(404);
  });
});
