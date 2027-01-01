"use client";

import Link from "next/link";
import { useActionState } from "react";
import { signInToAllAction, type SignInAllState } from "@/app/applications/workday-actions";
import { buttonClass } from "@/components/ui/button";
import { ConfirmButton } from "@/components/ui/confirm-button";

const employers = (n: number) => (n === 1 ? "1 employer" : `${n} employers`);

/** One confirmed tap for every employer with a saved account. `linked`: point to the list of what is left. */
export function SignInAll({ count, demo, linked = false }: { count: number; demo: boolean; linked?: boolean }) {
  const [state, action, pending] = useActionState<SignInAllState>(signInToAllAction, {});
  const done = state.started !== undefined;
  if (count === 0 && !done) return null;
  return (
    <div className="flex flex-col items-start gap-1.5 py-2 text-sm">
      {done ? (
        <div role="status" className="flex flex-col gap-0.5">
          <p>
            Started {state.started}.
            {state.following ? ` ${state.following} more will follow once their employer’s account signs in.` : ""}
          </p>
          {state.capped ? <p className="text-warn-ink">{employers(state.capped)} not started: today’s run limit is reached.</p> : null}
          {state.failed ? <p className="text-danger-ink">{employers(state.failed)} could not be started. Open them from Today.</p> : null}
          {state.needsUser?.length ? <p>Left for you: {state.needsUser.join(", ")}.</p> : null}
        </div>
      ) : demo ? null : (
        <form action={action}>
          <ConfirmButton
            message={`Sign in with the saved accounts at ${employers(count)}? ApplyOS signs in and fills the forms; submitting follows your usual settings.`}
            className={buttonClass("secondary")}
            disabled={pending}
          >
            Sign in to all ({count})
          </ConfirmButton>
        </form>
      )}
      {state.error ? <p role="alert" className="text-danger-ink">{state.error}</p> : null}
      {linked ? <Link href="/review/workday-accounts" className="tap text-link underline">See which need you to check email or act</Link> : null}
    </div>
  );
}
