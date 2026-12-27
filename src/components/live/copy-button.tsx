"use client";

import { buttonClass } from "@/components/ui/button";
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
    <button type="button" onClick={copy} aria-label={`Copy answer: ${label}`} className={buttonClass("secondary", "self-start")}>
      <span aria-live="polite">{state === "copied" ? "Copied" : state === "failed" ? "Copy failed" : "Copy"}</span>
    </button>
  );
}
