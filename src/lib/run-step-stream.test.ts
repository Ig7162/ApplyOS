import { describe, expect, it, vi } from "vitest";
import { parseStepMessage, runStepStream, type StepSubscriber } from "./run-step-stream";

const id = "11111111-1111-4111-8111-111111111111";
const event = { v: 1 as const, applicationId: id, attempt: 1, seq: 1, at: "2026-01-01T00:00:00.000Z", kind: "FIELD_FILLED" as const, label: "Email" };

describe("parseStepMessage", () => {
  it("accepts a step of this application and drops unknown keys such as values", () => {
    expect(parseStepMessage(JSON.stringify({ ...event, value: "secret@example.com" }), id)).toEqual(event);
  });
  it("rejects other applications, bad JSON and bad shapes", () => {
    expect(parseStepMessage(JSON.stringify({ ...event, applicationId: "22222222-2222-4222-8222-222222222222" }), id)).toBeNull();
    expect(parseStepMessage("nope", id)).toBeNull();
    expect(parseStepMessage(JSON.stringify({ ...event, kind: "OTHER" }), id)).toBeNull();
  });
});

describe("runStepStream", () => {
  it("sends the backlog, then live steps, and disconnects when the client goes", async () => {
    let listener: (channel: string, message: string) => void = () => undefined;
    const subscriber: StepSubscriber = {
      subscribe: vi.fn(async () => undefined),
      on: (name: string, fn: never) => {
        if (name === "message") listener = fn;
      },
      disconnect: vi.fn(),
    };
    const abort = new AbortController();
    const stream = runStepStream({ applicationId: id, subscriber, backlog: async () => [event], signal: abort.signal });
    const reader = stream.getReader();
    const read = async () => new TextDecoder().decode((await reader.read()).value);
    expect(await read()).toContain("retry:");
    expect(await read()).toContain('"seq":1');
    listener(`applyos:run:${id}:steps`, JSON.stringify({ ...event, seq: 2 }));
    expect(await read()).toContain('"seq":2');
    listener("applyos:run:other:steps", JSON.stringify({ ...event, seq: 3 }));
    abort.abort();
    expect((await reader.read()).done).toBe(true);
    expect(subscriber.disconnect).toHaveBeenCalledTimes(1);
  });
});
