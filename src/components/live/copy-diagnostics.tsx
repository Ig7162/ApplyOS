"use client";

import { buttonClass } from "@/components/ui/button";
import { useState } from "react";
import { getDiagnosticsAction } from "@/app/applications/[id]/live/diagnostics-action";

export function CopyDiagnostics({ applicationId }: { applicationId: string }) {
  const [state, setState] = useState<"idle" | "busy" | "copied" | "manual" | "failed">("idle");
  const [text, setText] = useState("");

  async function copy() {
    setState("busy");
    const result = await getDiagnosticsAction(applicationId).catch(() => null);
    if (!result?.ok) {
      setState("failed");
      return;
    }
    setText(result.text);
    try {
      await navigator.clipboard.writeText(result.text);
      setState("copied");
    } catch {
      // Some browsers refuse the clipboard after a wait: show the text to select by hand.
      setState("manual");
    }
  }

  const note = { idle: "", busy: "Collecting…", copied: "Copied to the clipboard.", manual: "Select the text below and copy it.", failed: "Could not collect the details." }[state];
  return (
    <section className="flex flex-col gap-2 p-1">
      <div className="flex flex-col items-start gap-1">
        <button type="button" onClick={copy} disabled={state === "busy"} className={buttonClass("secondary")}>
          Copy details for support
        </button>
        <span aria-live="polite" className="text-xs text-muted">{note}</span>
      </div>
      {state === "manual" ? (
        <textarea readOnly value={text} rows={10} aria-label="Details for support" onFocus={(e) => e.currentTarget.select()} className="w-full rounded-md border border-line-strong p-2 font-mono text-xs" />
      ) : null}
    </section>
  );
}
