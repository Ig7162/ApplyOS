/**
 * Server-sent events for one run's steps. The caller MUST have checked that the signed-in user owns the application
 * before calling `runStepStream`: the Redis channel has no access control.
 */
import { runStepEventSchema, runStepsChannel, type RunStepEvent } from "@/domain/run-timeline";

/** A message from the channel, or null if it is not a step of this application. Unknown keys are dropped. */
export function parseStepMessage(raw: string, applicationId: string): RunStepEvent | null {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return null;
  }
  const parsed = runStepEventSchema.safeParse(data);
  return parsed.success && parsed.data.applicationId === applicationId ? parsed.data : null;
}

export const sseData = (event: RunStepEvent): string => `data: ${JSON.stringify(event)}\n\n`;

/** The part of an ioredis connection in subscriber mode that is used here. */
export interface StepSubscriber {
  subscribe(channel: string): Promise<unknown>;
  on(event: "message", listener: (channel: string, message: string) => void): unknown;
  on(event: "error", listener: (err: Error) => void): unknown;
  disconnect(): void;
}

export interface StepStreamOptions {
  applicationId: string;
  /** A dedicated connection: the stream disconnects it when it ends. */
  subscriber: StepSubscriber;
  /** Steps already stored, read AFTER subscribing so none fall between. */
  backlog: () => Promise<RunStepEvent[]>;
  signal: AbortSignal;
  /** What each step looks like on screen (demo mode). */
  view?: (event: RunStepEvent) => RunStepEvent;
  heartbeatMs?: number;
  /** The stream closes after this, so the browser reconnects and the session is checked again. */
  maxMs?: number;
}

export function runStepStream({ applicationId, subscriber, backlog, signal, view = (event) => event, heartbeatMs = 25_000, maxMs = 15 * 60_000 }: StepStreamOptions): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  const channel = runStepsChannel(applicationId);
  let stop: () => void = () => undefined;

  return new ReadableStream<Uint8Array>({
    async start(controller) {
      let open = true;
      const timers: { heartbeat?: ReturnType<typeof setInterval>; limit?: ReturnType<typeof setTimeout> } = {};
      const release = () => {
        if (!open) return false;
        open = false;
        clearInterval(timers.heartbeat);
        clearTimeout(timers.limit);
        signal.removeEventListener("abort", end);
        subscriber.disconnect();
        return true;
      };
      const end = () => {
        if (release()) controller.close();
      };
      stop = () => void release();
      const send = (text: string) => {
        if (open) controller.enqueue(encoder.encode(text));
      };

      if (signal.aborted) return end();
      signal.addEventListener("abort", end);
      subscriber.on("error", end);
      subscriber.on("message", (from, message) => {
        const event = from === channel ? parseStepMessage(message, applicationId) : null;
        if (event) send(sseData(view(event)));
      });
      send("retry: 3000\n\n");
      try {
        await subscriber.subscribe(channel);
        for (const event of await backlog()) send(sseData(view(event)));
      } catch {
        return end();
      }
      if (!open) return;
      timers.heartbeat = setInterval(() => send(": ping\n\n"), heartbeatMs);
      timers.limit = setTimeout(end, maxMs);
    },
    cancel() {
      stop();
    },
  });
}
