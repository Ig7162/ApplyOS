"use client";

import { buttonClass } from "@/components/ui/button";
import { fieldClass } from "@/components/ui/field";
import { useState } from "react";
import { KEYSYM, textToKeysyms } from "@/lib/keysym";

const key = buttonClass("secondary");

/**
 * A phone has no keyboard for a picture of a browser: type here and send it to whatever field is selected there.
 * Shown on touch screens while the user has control; the gateway still decides whether input is forwarded.
 */
export function RemoteKeyboard({ send }: { send: (keysym: number) => void }) {
  const [text, setText] = useState("");
  const [hidden, setHidden] = useState(false);
  return (
    <form
      className="flex flex-col gap-2 [@media(pointer:fine)]:hidden"
      onSubmit={(e) => {
        e.preventDefault();
        textToKeysyms(text).forEach(send);
        setText("");
      }}
    >
      <label className="flex flex-col gap-1 text-sm">
        Tap a field in the browser above, then type here
        <input
          type={hidden ? "password" : "text"}
          value={text}
          onChange={(e) => setText(e.target.value)}
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          className={fieldClass}
        />
      </label>
      <label className="tap flex items-center gap-2 text-sm">
        <input type="checkbox" checked={hidden} onChange={(e) => setHidden(e.target.checked)} /> Hide what I type
      </label>
      <div className="flex flex-wrap gap-2">
        <button type="submit" className={key}>Send text</button>
        <button type="button" className={key} onClick={() => send(KEYSYM.backspace)}>Delete</button>
        <button type="button" className={key} onClick={() => send(KEYSYM.tab)}>Next field</button>
        <button type="button" className={key} onClick={() => send(KEYSYM.enter)}>Enter</button>
      </div>
    </form>
  );
}
