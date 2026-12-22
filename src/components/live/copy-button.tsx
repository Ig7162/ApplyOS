"use client";

import { useState } from "react";

export function CopyButton({ text, label }: { text: string; label: string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setState("copied");
    } catch {
      // No clipboard access (plain http, permissions): say so, the text is on screen to select.
      setState("failed");
    }
  }

  return (
    <button type="button" onClick={copy} aria-label={`Copy answer: ${label}`} className="self-start rounded-md border border-zinc-300 px-3 py-1 text-xs dark:border-zinc-700">
      <span aria-live="polite">{state === "copied" ? "Copied" : state === "failed" ? "Copy failed" : "Copy"}</span>
    </button>
  );
}
