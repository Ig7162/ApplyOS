"use client";

import { useState } from "react";
import { buttonClass } from "@/components/ui/button";
import { fieldClass } from "@/components/ui/field";
import { appendOwnWords } from "@/domain/draft-apply";
import { hasNumber } from "@/domain/resume-numbers";

/** A suggestion that needs something only the user knows: their words go into the bullet as their own text. */
export function OwnFact({ question, example, needsNumber, initial = "", bullet, disabled, onApply }: {
  question: string;
  example: string;
  needsNumber?: boolean;
  initial?: string;
  bullet: string;
  disabled: boolean;
  onApply(words: string): void;
}) {
  const [words, setWords] = useState(initial);
  const ready = words.trim() !== "" && (!needsNumber || hasNumber(words));
  return (
    <div className="flex flex-col gap-1 pt-1">
      <label className="flex flex-col gap-1 text-xs font-medium">
        {question}
        <input value={words} maxLength={200} placeholder={`e.g. ${example}`} className={fieldClass} onChange={(e) => setWords(e.target.value)} />
      </label>
      {words.trim() ? <p className="text-muted">Becomes: {appendOwnWords(bullet, words)}</p> : null}
      <button type="button" className={buttonClass("secondary", "self-start")} disabled={disabled || !ready} onClick={() => onApply(words)}>
        Apply it
      </button>
    </div>
  );
}
