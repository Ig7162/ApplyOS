"use client";

import { useRef } from "react";
import { buttonClass } from "@/components/ui/button";
import { cardClass } from "@/components/ui/card";
import type { ClaimRef, LintIssue } from "@/domain/resume-lint";

/** The finding's name, as the server matches it. */
export const claimRef = (issue: LintIssue): ClaimRef => ({ at: issue.at ?? "", code: issue.code as ClaimRef["code"], message: issue.message });

const dialogClass = `${cardClass} m-auto w-[min(32rem,calc(100vw-2rem))] text-sm backdrop:bg-black/50`;

/** "This is true — keep it", behind an explicit confirmation. */
export function KeepClaim({ message, disabled, onConfirm }: { message: string; disabled?: boolean; onConfirm(): void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  return (
    <>
      <button type="button" className={buttonClass("secondary")} disabled={disabled} onClick={() => dialog.current?.showModal()}>
        This is true — keep it
      </button>
      <dialog ref={dialog} className={dialogClass} aria-label="Confirm this claim">
        <div className="flex flex-col gap-3">
          <p>{message}. It will be printed as your own claim.</p>
          <button
            type="button"
            className={buttonClass("primary")}
            onClick={() => {
              dialog.current?.close();
              onConfirm();
            }}
          >
            I confirm I can back this claim up in an interview
          </button>
          <button type="button" className={buttonClass("ghost")} onClick={() => dialog.current?.close()}>
            Cancel
          </button>
        </div>
      </dialog>
    </>
  );
}

/** Confirms every remaining flagged claim and approves, after listing them all. `action` is the review form's. */
export function ApproveAnyway({ action, version, claims, labels, disabled }: {
  action: (formData: FormData) => void;
  version: number;
  claims: LintIssue[];
  /** Bullet key to a short description of the bullet. */
  labels: Record<string, string>;
  disabled: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  return (
    <>
      <button type="button" className={buttonClass("secondary")} disabled={disabled} onClick={() => dialog.current?.showModal()}>
        Approve anyway
      </button>
      <dialog ref={dialog} className={dialogClass} aria-label="Approve with your own claims">
        <form action={action} onSubmit={() => dialog.current?.close()} className="flex flex-col gap-3">
          <p>These will be printed as your own claims:</p>
          <ul className="flex max-h-[50vh] list-disc flex-col gap-2 overflow-y-auto pl-5">
            {claims.map((c, i) => (
              <li key={i}>
                {c.message}
                <span className="block text-muted">{c.at === "skills" ? "Skills" : labels[c.at ?? ""]}</span>
                <input type="hidden" name="confirm" value={JSON.stringify(claimRef(c))} />
              </li>
            ))}
          </ul>
          <input type="hidden" name="intent" value="approve" />
          <input type="hidden" name="version" value={version} />
          <input type="hidden" name="acknowledged" value="yes" />
          <button type="submit" className={buttonClass("primary")}>
            I confirm I can back these claims up in an interview
          </button>
          <button type="button" className={buttonClass("ghost")} onClick={() => dialog.current?.close()}>
            Cancel
          </button>
        </form>
      </dialog>
    </>
  );
}
