"use client";

import { useEffect, useRef } from "react";
import { buttonClass } from "@/components/ui/button";
import { cardClass } from "@/components/ui/card";
import { sendLines, type SendFacts } from "@/domain/send-facts";
import { confirmSubmit } from "@/domain/submit-lock";

/** The last question before an application is sent: to whom, with which resume, and how much the AI wrote. */
export function SendSheet({ open, company, facts, onSend, onClose }: {
  open: boolean;
  company?: string | null | undefined;
  facts?: SendFacts | undefined;
  onSend(): void;
  onClose(): void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = dialog.current;
    if (!el) return;
    if (open && !el.open) el.showModal();
    if (!open && el.open) el.close();
  }, [open]);
  return (
    <dialog
      ref={dialog}
      aria-labelledby="send-title"
      onClose={onClose}
      className={`${cardClass} m-auto w-[min(28rem,calc(100vw-2rem))] text-sm text-ink backdrop:bg-black/50 max-sm:mb-0 max-sm:w-full max-sm:max-w-full max-sm:rounded-b-none max-sm:pb-[max(1rem,env(safe-area-inset-bottom))]`}
    >
      <div className="flex flex-col gap-4">
        <h2 id="send-title" className="text-base font-semibold">{confirmSubmit(company)}</h2>
        {facts ? <ul className="flex flex-col gap-1.5">{sendLines(facts).map((line) => <li key={line} className="break-words">{line}</li>)}</ul> : null}
        <div className="flex gap-2">
          <button type="button" className={buttonClass("secondary", "min-h-12 flex-1")} onClick={onClose}>Not yet</button>
          <button type="button" className={buttonClass("primary", "min-h-12 flex-1")} onClick={onSend}>Send</button>
        </div>
      </div>
    </dialog>
  );
}
