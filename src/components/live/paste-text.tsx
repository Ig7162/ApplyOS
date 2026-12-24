"use client";

import { useState } from "react";
import { buttonClass } from "@/components/ui/button";
import { fieldClass } from "@/components/ui/field";
import { textToKeysyms } from "@/lib/keysym";
import { pasteText } from "@/lib/live-view-state";

const btn = buttonClass("secondary");

/**
 * Types the clipboard into the field selected in the live browser, as keystrokes (no clipboard message; the gateway
 * still decides). A box to paste into stands in where the clipboard cannot be read. The text is never kept or logged.
 */
export function PasteText({ send }: { send: (keysym: number) => void }) {
  const [manual, setManual] = useState(false);
  const [text, setText] = useState("");
  const type = (raw: string) => textToKeysyms(pasteText(raw)).forEach(send);

  async function fromClipboard() {
    try {
      const clip = await navigator.clipboard.readText();
      if (pasteText(clip) === "") return setManual(true);
      type(clip);
    } catch {
      setManual(true);
    }
  }

  return (
    <>
      <button type="button" className={btn} onClick={fromClipboard}>Paste text</button>
      {manual ? (
        <form
          className="flex basis-full flex-col items-start gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            type(text);
            setText("");
            setManual(false);
          }}
        >
          <label className="flex flex-col gap-1 self-stretch text-sm">
            Paste here, then send it to the selected field
            <textarea className={fieldClass} rows={3} value={text} autoFocus autoComplete="off" spellCheck={false} onChange={(e) => setText(e.target.value)} />
          </label>
          <div className="flex gap-2">
            <button type="submit" className={btn}>Type it</button>
            <button type="button" className={btn} onClick={() => { setText(""); setManual(false); }}>Close</button>
          </div>
        </form>
      ) : null}
    </>
  );
}
