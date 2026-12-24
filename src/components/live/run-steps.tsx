"use client";

import { createContext, use, useEffect, useState, type ReactNode } from "react";
import { runStepEventSchema } from "@/domain/run-timeline";
import { mergeSteps, viewStep, type ViewStep } from "@/domain/run-view";

interface RunSteps {
  steps: readonly ViewStep[];
  /** Signed screenshot links by step `seq`, for the attempt the server rendered. */
  snapshots: Readonly<Record<number, string>>;
}

const Context = createContext<RunSteps>({ steps: [], snapshots: {} });
export const useRunSteps = () => use(Context);

export function RunStepsProvider({ applicationId, initial, live, snapshots, children }: {
  applicationId: string;
  initial: readonly ViewStep[];
  /** Whether new steps can still arrive. */
  live: boolean;
  snapshots: Readonly<Record<number, string>>;
  children: ReactNode;
}) {
  const [streamed, setStreamed] = useState<readonly ViewStep[]>(initial);

  // A server refresh may bring steps the stream missed (adjusted during render, not in an effect).
  const steps = mergeSteps(streamed, initial);
  if (steps !== streamed) setStreamed(steps);

  useEffect(() => {
    if (!live) return;
    const source = new EventSource(`/api/applications/${encodeURIComponent(applicationId)}/steps`);
    source.onmessage = (message: MessageEvent<string>) => {
      let data: unknown;
      try {
        data = JSON.parse(message.data);
      } catch {
        return;
      }
      const event = runStepEventSchema.safeParse(data);
      if (event.success) setStreamed((current) => mergeSteps(current, [viewStep(event.data)]));
    };
    return () => source.close();
  }, [applicationId, live]);

  return <Context value={{ steps, snapshots }}>{children}</Context>;
}
