import { describe, expect, it } from "vitest";
import { estimateTokens } from "./ai-pacing";
import { samplePosting, sampleSource } from "./resume-test-data";
import { planTailorCall } from "./tailor-provider";

const source = sampleSource();
const job = (posting: string) => ({ company: "Acme", title: "Engineer", posting });
const cost = (p: ReturnType<typeof planTailorCall>) => estimateTokens(p.prompt.messages.reduce((n, m) => n + m.content.length, 0), p.prompt.maxTokens);
const long = Array.from({ length: 60 }, (_, i) => `Requirement ${i}: build TypeScript services with care.`).join("\n\n");

describe("tailoring provider choice", () => {
  it("uses the fast provider when the request fits its budget", () => {
    expect(planTailorCall(source, job(samplePosting), 6000).task).toBe("FAST");
  });
  it("shortens a long posting to stay on the fast provider", () => {
    const full = planTailorCall(source, job(long), 100_000);
    const squeezed = planTailorCall(source, job(long), cost(full) - 200);
    expect(squeezed.task).toBe("FAST");
    expect(cost(squeezed)).toBeLessThanOrEqual(cost(full) - 200);
  });
  it("uses the writing provider when it cannot fit, or there is no fast one", () => {
    expect(planTailorCall(source, job(samplePosting), 1000).task).toBe("WRITE");
    expect(planTailorCall(source, job(samplePosting), undefined).task).toBe("WRITE");
  });
});
