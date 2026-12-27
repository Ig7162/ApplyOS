"use client";

import { useEffect, useState } from "react";
import { addKeywordAction, applyToBulletAction, confirmClaimsAction, undoApplyAction, resolveRewriteAction, rewriteBulletAction, saveTailoredEditsAction, type BulletApply, type DraftResult } from "@/app/resume-tailor/actions";
import type { ClaimRef } from "@/domain/resume-lint";
import type { Proposal } from "@/lib/rewrite-proposals";
import type { DraftView } from "@/lib/tailor-view";
import type { BulletActions } from "./bullet-row";

export const AUTOSAVE_MS = 800;

export interface DraftEditor {
  draft: DraftView;
  pending: Record<string, string>;
  proposals: Record<string, Proposal>;
  busy: boolean;
  /** Something typed or in flight: approval waits. */
  unsaved: boolean;
  error: string | null;
  retry(): void;
  undo(): void;
  actions: BulletActions & { rewriteWith(at: string, keyword: string): void; addSkill(keyword: string): void };
}

/**
 * The draft on screen: inline edits save themselves after a pause, one save at a time. `proposals` is kept by the card,
 * which also polls for them.
 */
export function useDraft(
  applicationId: string,
  server: DraftView | null,
  proposals: Record<string, Proposal>,
  setProposal: (at: string, proposal: Proposal | null) => void,
): DraftEditor | null {
  const [local, setLocal] = useState(server);
  if (server && (!local || server.rowId !== local.rowId || server.version > local.version)) setLocal(server);
  const draft = server ? local : null;
  const [pending, setPending] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run(call: () => Promise<DraftResult>, sent: Record<string, string> = {}) {
    setBusy(true);
    setError(null);
    try {
      const result = await call();
      if (result.draft) setLocal(result.draft);
      if (result.error) setError(result.error);
      // Anything typed while this was saving stays pending and is saved next.
      else setPending((now) => Object.fromEntries(Object.entries(now).filter(([k, v]) => sent[k] !== v)));
    } catch {
      setError("Could not save. Check your connection.");
    }
    setBusy(false);
  }

  const rowId = draft?.rowId;
  const version = draft?.version;
  useEffect(() => {
    if (busy || error || !rowId || version === undefined) return;
    const edits = Object.fromEntries(Object.entries(pending).filter(([, v]) => v.trim() !== ""));
    if (Object.keys(edits).length === 0) return;
    const timer = setTimeout(() => void run(() => saveTailoredEditsAction(applicationId, rowId, version, edits), edits), AUTOSAVE_MS);
    return () => clearTimeout(timer);
  }, [applicationId, rowId, version, pending, busy, error]);

  const unsaved = busy || Object.keys(pending).length > 0;
  useEffect(() => {
    if (!unsaved) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [unsaved]);

  if (!draft) return null;

  async function rewrite(at: string, keyword?: string) {
    setProposal(at, { status: "PENDING", at: Date.now() });
    const result = await rewriteBulletAction(applicationId, draft!.rowId, at, keyword).catch(() => ({ error: "Could not ask for a rewrite." }));
    if (result.error) setProposal(at, { status: "FAILED", at: Date.now(), reason: result.error });
  }

  return {
    draft,
    pending,
    proposals,
    busy,
    unsaved,
    error,
    retry: () => setError(null),
    undo: () => void run(() => undoApplyAction(applicationId, draft.rowId, draft.version)),
    actions: {
      edit: (at, text) => {
        setError(null);
        setPending((now) => {
          const next = { ...now, [at]: text };
          const saved = [...draft.content.experience, ...draft.content.projects].flatMap((e) => e.bullets.map((b) => [`${e.id}:${b.source}`, b.text] as const));
          if (saved.some(([k, v]) => k === at && v === text)) delete next[at];
          return next;
        });
      },
      remove: (at) => {
        setPending((now) => Object.fromEntries(Object.entries(now).filter(([k]) => k !== at)));
        void run(() => saveTailoredEditsAction(applicationId, draft.rowId, draft.version, { [at]: "" }));
      },
      rewrite: (at) => void rewrite(at),
      rewriteWith: (at, keyword) => void rewrite(at, keyword),
      resolve: (at, accept) => {
        setProposal(at, null);
        void run(() => resolveRewriteAction(applicationId, draft.rowId, at, accept, draft.version));
      },
      keep: (claim: ClaimRef) => void run(() => confirmClaimsAction(applicationId, draft.rowId, draft.version, [claim], true)),
      apply: (change: BulletApply) => void run(() => applyToBulletAction(applicationId, draft.rowId, draft.version, change)),
      addSkill: (keyword) => void run(() => addKeywordAction(applicationId, draft.rowId, keyword, draft.version)),
    },
  };
}
