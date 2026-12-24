"use client";

import { useState } from "react";
import { buttonClass } from "@/components/ui/button";

export function CopyText({ text, label }: { text: string; label: string }) {
  const [result, setResult] = useState<string | null>(null);
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setResult("Copied");
    } catch {
      setResult("Copy failed: select the text instead");
    }
  }
  return (
    <button type="button" onClick={copy} className={buttonClass("secondary", "self-start")}>
      <span aria-live="polite">{result ?? label}</span>
    </button>
  );
}
