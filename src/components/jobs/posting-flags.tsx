import { GHOST_TAG } from "@/domain/ghost-job";
import type { PostingFlags } from "@/domain/posting-caution";

/** The two warnings, one short line each, with the reason. */
export function FlagLines({ flags }: { flags: PostingFlags | null | undefined }) {
  if (!flags) return null;
  return (
    <>
      {flags.ghost ? <p className="text-xs text-muted">{GHOST_TAG}. {flags.ghost}</p> : null}
      {flags.caution ? <p className="text-xs text-warn-ink">{flags.caution}</p> : null}
    </>
  );
}
