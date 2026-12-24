"use client";

import { buttonClass } from "@/components/ui/button";
import { createContext, useState, type ReactNode } from "react";

/** True once the preview has been opened since this component mounted. */
export const PreviewedContext = createContext(false);

/**
 * "Preview PDF" button and inline panel. `version` changes when the resume is saved, which reloads the frame.
 * Key it by resume id (not by version), so saving does not close the panel or forget that it was opened.
 */
export function PdfPreview({ rowId, version, children }: { rowId: string; version: number; children?: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [previewed, setPreviewed] = useState(false);
  const src = `/api/tailored-resumes/${rowId}/preview?v=${version}`;
  return (
    <div className="flex flex-col gap-3">
      <button
        type="button"
        className={buttonClass("secondary", "self-start")}
        aria-expanded={open}
        onClick={() => {
          setOpen(!open);
          setPreviewed(true);
        }}
      >
        {open ? "Close preview" : "Preview PDF"}
      </button>
      {open ? (
        <div className="flex flex-col gap-2">
          <div className="flex gap-4 text-sm">
            <a className="underline" href={src} target="_blank" rel="noopener noreferrer">Open in new tab</a>
            <button type="button" className="underline" onClick={() => setOpen(false)}>Close</button>
          </div>
          <iframe key={src} src={src} title="Resume PDF preview" className="h-[800px] w-full max-sm:h-[60vh] rounded-md border border-line-strong" />
        </div>
      ) : null}
      <PreviewedContext value={previewed}>{children}</PreviewedContext>
    </div>
  );
}
