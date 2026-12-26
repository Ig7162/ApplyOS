"use client";

import { useState, type RefObject } from "react";
import { buttonClass } from "@/components/ui/button";
import { fieldClass } from "@/components/ui/field";
import { KEYSYM, textToKeysyms } from "@/lib/keysym";
import { typedText } from "@/lib/live-view-state";

const key = buttonClass("secondary", "min-w-0 flex-1 px-1! text-[0.8125rem] whitespace-nowrap");

/**
 * A phone has no keyboard for a picture of a browser: type here and it goes, as keystrokes, to the field selected there.
 * The gateway still decides whether input is forwarded. Nothing typed is kept or logged. Enter is only ever its own button.
 */
export function TypingBar({ inputRef, send, secret, onClose }: {
  inputRef: RefObject<HTMLInputElement | null>;
  send: (keysym: number, down?: boolean) => void;
  /** Start hidden: a password field, or a sign-in. */
  secret: boolean;
  onClose: () => void;
}) {
  const [text, setText] = useState("");
  const [choice, setChoice] = useState<boolean | null>(null);
  const hidden = choice ?? secret;

  /** Selects what the focused field holds, then deletes it. */
  function clear() {
    send(KEYSYM.control, true);
    send(KEYSYM.a);
    send(KEYSYM.control, false);
    send(KEYSYM.backspace);
    setText("");
  }

  return (
    <form
      className="flex flex-col gap-2"
      // Keeps the keyboard open when a key below is tapped.
      onPointerDown={(e) => {
        if ((e.target as HTMLElement).closest("button")) e.preventDefault();
      }}
      onSubmit={(e) => {
        e.preventDefault();
        textToKeysyms(typedText(text)).forEach((k) => send(k));
        setText("");
      }}
    >
      <div className="flex gap-2">
        <input
          ref={inputRef}
          aria-label="Text to type into the selected field"
          placeholder="Tap a field, then type here"
          type={hidden ? "password" : "text"}
          value={text}
          onChange={(e) => setText(e.target.value)}
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          enterKeyHint="send"
          className={`${fieldClass} min-w-0 flex-1 text-base`}
        />
        <button type="submit" className={buttonClass("primary")}>Send</button>
      </div>
      <div className="flex gap-1.5">
        <button type="button" className={key} aria-label="Backspace" onClick={() => send(KEYSYM.backspace)}>⌫</button>
        <button type="button" className={key} onClick={() => send(KEYSYM.tab)}>Tab</button>
        <button type="button" className={key} onClick={clear}>Clear</button>
        <button type="button" className={key} onClick={() => send(KEYSYM.enter)}>Enter</button>
        <button type="button" className={key} aria-pressed={hidden} onClick={() => setChoice(!hidden)}>{hidden ? "Show" : "Hide"}</button>
        <button type="button" className={key} onClick={onClose}>Close</button>
      </div>
    </form>
  );
}
