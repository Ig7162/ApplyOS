"use client";

/** The choices of a short list as tall buttons: one tap picks, and nothing is sent until Save. */

import { showsNumbers } from "@/domain/answer-chips";

/** More than this is a menu. */
export const BUTTONS_MAX = 8;

const base = "flex !min-h-12 w-full items-center rounded-lg border px-4 py-2.5 text-left text-base disabled:opacity-60";

/** The key that picks a choice, shown only where there is a mouse and so, likely, a keyboard. */
export function KeyHint({ n }: { n: number }) {
  return <kbd aria-hidden className="mr-2 hidden font-mono text-xs opacity-60 [@media(pointer:fine)]:inline">{n}</kbd>;
}

export function OptionButtons({ options, value, onPick, labelledBy, disabled }: {
  options: readonly string[];
  value: string | undefined;
  onPick: (option: string) => void;
  labelledBy: string;
  disabled: boolean;
}) {
  const longest = Math.max(...options.map((o) => o.length));
  const inRow = options.length === 2 && longest <= 12 ? "grid grid-cols-2 gap-2" : options.length === 5 && longest <= 2 ? "grid grid-cols-5 gap-2" : null;
  return (
    <div role="group" aria-labelledby={labelledBy} className={inRow ?? "flex flex-col gap-2"}>
      {options.map((o, i) => (
        <button
          key={`${i}-${o}`}
          type="button"
          aria-pressed={value === o}
          disabled={disabled}
          onClick={() => onPick(o)}
          className={`${base} ${inRow ? "justify-center !px-2" : ""} ${value === o ? "border-accent bg-indigo font-semibold text-indigo-ink" : "border-line-strong bg-card"}`}
        >
          {showsNumbers(options) ? <KeyHint n={i + 1} /> : null}
          {o}
        </button>
      ))}
    </div>
  );
}
