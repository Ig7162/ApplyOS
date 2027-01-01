import { describe, expect, it } from "vitest";
import { buildSprint, sprintProgress, SPRINT_MINUTES, type SprintSources } from "./sprint";

const card = (id: string, finishes: number, jobs = 1) => ({ id, finishes, jobs });
const job = (id: string, over: Partial<SprintSources["ready"][number]> = {}) => ({
  applicationId: id, company: id, role: "Engineer", closingSoon: false, urgency: null, since: 0, ...over,
});
const none: SprintSources = { cards: [], ready: [], closing: [] };

describe("buildSprint", () => {
  it("is empty when nothing waits", () => {
    expect(buildSprint(none)).toEqual([]);
  });

  it("starts with the questions that finish the most jobs, then ready forms, then what closes soon", () => {
    const steps = buildSprint({
      cards: [card("a", 1), card("b", 3), card("c", 0, 5)],
      ready: [job("old", { since: 1 }), job("soon", { closingSoon: true, urgency: 90, since: 2 })],
      closing: [{ ...job("wall", { closingSoon: true }), ending: "SIGN_IN" }],
    });
    expect(steps.map((s) => s.kind)).toEqual(["questions", "ready", "ready", "closing"]);
    expect(steps[0]).toMatchObject({ title: "Answer 3 questions", detail: "Finishes 4 jobs", href: "/review/questions?only=b,a,c", refs: ["b", "a", "c"] });
    expect(steps[1]).toMatchObject({ href: "/applications/soon/ready", detail: "Engineer · closing soon" });
    expect(steps[3]).toMatchObject({ href: "/applications/wall/live", detail: "Engineer · needs a sign-in or check · closing soon" });
  });

  it("stays within ten minutes", () => {
    const steps = buildSprint({ ...none, cards: Array.from({ length: 30 }, (_, i) => card(`c${i}`, 1)), ready: Array.from({ length: 20 }, (_, i) => job(`r${i}`)) });
    expect(steps.reduce((n, s) => n + s.minutes, 0)).toBeLessThanOrEqual(SPRINT_MINUTES);
    expect(steps[0]!.refs).toHaveLength(4);
    expect(steps.length).toBeGreaterThan(1);
  });

  it("offers each job once", () => {
    const steps = buildSprint({ ...none, ready: [job("x")], closing: [{ ...job("x", { closingSoon: true }), ending: "CHECK" }] });
    expect(steps).toHaveLength(1);
  });
});

describe("sprintProgress", () => {
  const steps = buildSprint({ ...none, cards: [card("a", 1)], ready: [job("r1"), job("r2", { since: 5 })] });

  it("goes to the first step still open", () => {
    expect(sprintProgress(steps, { cards: ["a"], apps: ["r1", "r2"] }, [])).toEqual({ current: 0, done: 0, left: 0, finished: [] });
  });

  it("counts a step done only when what it pointed at is gone, and left when passed over", () => {
    const p = sprintProgress(steps, { cards: [], apps: ["r1", "r2"] }, ["ready:r1"]);
    expect(p).toEqual({ current: 2, done: 1, left: 1, finished: ["questions"] });
  });

  it("ends when every step is done or passed", () => {
    expect(sprintProgress(steps, { cards: ["a"], apps: [] }, ["questions"]).current).toBeNull();
  });
});
