"use client";

import { useState } from "react";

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
    <button type="button" onClick={copy} className="tap self-start rounded-md border border-zinc-300 px-3 py-1 text-sm dark:border-zinc-700">
      <span aria-live="polite">{result ?? label}</span>
    </button>
  );
}
