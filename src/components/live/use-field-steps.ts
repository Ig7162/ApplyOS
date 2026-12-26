"use client";

import { useRef, useState } from "react";
import { focusFieldAction, getFocusResultAction } from "@/app/applications/[id]/live/focus-actions";
import { FOCUS_NOTES } from "@/domain/field-focus";
import type { Rect } from "@/lib/live-gestures";

const POLLS = 25;
const POLL_MS = 300;

/** Previous / Next over the fields waiting for the user. Each step is a tap of theirs. */
export function useFieldSteps(applicationId: string, needs: readonly string[]) {
  const [label, setLabel] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [found, setFound] = useState<{ seq: number; rect: Rect; password: boolean } | null>(null);
  const request = useRef(0);
  const place = useRef(-1);

  async function go(index: number) {
    const next = needs[index];
    if (next === undefined) return;
    const seq = (request.current += 1);
    place.current = index;
    setLabel(next);
    setNote("Looking…");
    const answer = (text: string | null) => seq === request.current && setNote(text);
    try {
      const sent = await focusFieldAction(applicationId, next);
      if (!sent.ok) return answer(FOCUS_NOTES.REFUSED);
      for (let i = 0; i < POLLS && seq === request.current; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, POLL_MS));
        const result = await getFocusResultAction(applicationId, sent.at);
        if (!result) continue;
        if (seq !== request.current) return;
        if (result.status !== "FOUND") return answer(FOCUS_NOTES[result.status]);
        setFound({ seq, rect: result.rect, password: result.password });
        return answer(null);
      }
      answer(FOCUS_NOTES.NO_ANSWER);
    } catch {
      answer(FOCUS_NOTES.NO_ANSWER);
    }
  }

  /** A field that was answered leaves the list; stepping carries on from where it was. */
  function step(by: 1 | -1) {
    const n = needs.length;
    if (n === 0) return;
    const at = label === null ? -1 : needs.indexOf(label);
    const from = at >= 0 ? at : by === 1 ? place.current - 1 : place.current;
    void go(label === null ? (by === 1 ? 0 : n - 1) : (((from + by) % n) + n) % n);
  }

  const at = label === null ? -1 : needs.indexOf(label);
  const line = needs.length === 0 ? null : at >= 0 ? `${at + 1} of ${needs.length} · ${label}` : `${needs.length} ${needs.length === 1 ? "field needs" : "fields need"} you`;
  return { line, note: at >= 0 ? note : null, found, step, first: () => void go(0), to: (field: string) => void go(Math.max(needs.indexOf(field), 0)), current: () => void go(Math.max(at, 0)) };
}
