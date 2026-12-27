/**
 * "Proof before Ready": a second, independent, read-only look at the page before a run hands off FINAL_REVIEW. It
 * trusts nothing the filler remembers except what it meant to write: every field is enumerated again, twice, about a
 * second apart, with its value, and the page is scanned for errors, a pop-up, a Next still to press and a way to send.
 * The rules are domain/proof.ts. A check that fails or times out is "unchecked", which is never Ready and never loses
 * the filled form. The only writes are one refill of ApplyOS's own answers through the adapter's guarded actor.
 * Logs carry counts only.
 */
import { blocksThePage } from "@/domain/ready-check";
import { reportEntry, type FillReportEntry } from "@/domain/fill-report";
import { reportLabelKey } from "@/domain/fill-recheck";
import { scrubLabel } from "@/domain/label-safety";
import {
  assembleProof, fieldKeys, judgePage, proofDetail, requiredSet, uncheckedProof,
  type Intended, type PageProblem, type PageProof, type ProofField, type ProofResult,
} from "@/domain/proof";
import { withTimeout } from "../abort";
import { ActionError } from "./greenhouse/actions";
import { classifyClick, isSubmitControl } from "./generic/clicks";
import { canSend, scan } from "./generic-filler";
import { withValues, type LocatedField } from "./recheck";
import type { AutomationLog, PageLike, StepResult } from "./types";

export const PROOF_TIMEOUT_MS = 5_000;
export const PROOF_SETTLE_MS = 1_000;

/** One answer ApplyOS wrote, and how to write it once more through the same guarded path. */
export interface Answer extends Intended {
  write(): Promise<void>;
}

export type ProofRead = ProofField & { selector: string };

export interface UserEdits {
  /** The user had the keyboard: what differs from our writing is theirs, so only presence and errors count. */
  formTouched: boolean;
  /** Answers the user gave through ApplyOS, by report label. */
  values: ReadonlyMap<string, readonly string[]>;
}

export interface ProofSource {
  /** A fresh enumeration with current values. Read-only. */
  read(page: PageLike): Promise<readonly ProofRead[]>;
  answers(): readonly Answer[];
  /** The agent loop: what was proven on pages already left, and whether one was left unproven. */
  earlier?(): { pages: readonly PageProof[]; missing: boolean };
  /** The site is about to accept this page (Next): its earlier complaints are not held against it. */
  accepted?: boolean;
  /** The candidate was seen on an earlier page of this run (domain/application-like.ts). */
  identity?(): boolean;
  /** This page's number (1 for a single page). */
  page?(): number;
}

export interface ProofDeps {
  signal: AbortSignal;
  log: AutomationLog;
  sleep(ms: number): Promise<void>;
  edits?: (() => UserEdits) | undefined;
  timeoutMs?: number;
}

/** A label as the proof names it. */
export const proofLabel = (text: string): string => reportLabelKey(scrubLabel(text));

/** Fields of an adapter's enumeration with their values, keeping each selector. EEO values are never read. */
export async function valuedRead(page: PageLike, fields: readonly LocatedField[]): Promise<ProofRead[]> {
  const values = await withValues(page, fields);
  return values.map((v, i) => ({ ...v, selector: fields[i]?.selector ?? "" }));
}

interface PageState {
  problems: PageProblem[];
  flagged: ReadonlySet<string>;
}

async function pageState(page: PageLike): Promise<PageState> {
  const s = await scan(page, false);
  const none = { education: 0, experience: 0 };
  const submit = s.controls.some(isSubmitControl);
  // A greyed Next still counts: the form has a further page.
  const next = s.controls.some((c) => classifyClick({ ...c, disabled: false }, { hasForm: true, entries: none, added: none, workday: false }) === "next") && !(s.reviewPage && submit);
  const problems: PageProblem[] = [];
  if (blocksThePage(s.dialog)) problems.push("DIALOG");
  if (next) problems.push("NEXT");
  if (!s.reviewPage && !s.controls.some((c) => canSend(c, s))) problems.push("NO_SEND");
  if (s.errors.length > 0) problems.push("ERRORS");
  return { problems, flagged: new Set(s.fields.filter((f) => f.invalid === true || Boolean(f.error)).map((f) => reportLabelKey(f.label))) };
}

export interface Checked {
  result: ProofResult;
  /** Selectors of the self-identification fields, for the picture to cover. */
  cover: string[];
  fields: readonly ProofRead[];
}

function withEdits(answers: readonly Answer[], edits: UserEdits | undefined): Intended[] {
  if (edits?.formTouched) return [];
  if (!edits || edits.values.size === 0) return [...answers];
  const mine = new Map(answers.map((a) => [`${a.nth}|${reportLabelKey(a.label)}`, a as Intended]));
  for (const [label, expected] of edits.values) {
    const was = mine.get(`0|${label}`);
    // Only what can be compared is replaced; anything else is checked for presence.
    if (was) mine.set(`0|${label}`, { ...was, expected: [...expected], seen: undefined });
  }
  return [...mine.values()];
}

/** The check itself. `quick` = one read, no log: for polling while the user works. */
export async function checkForm(page: PageLike, source: ProofSource, deps: ProofDeps, quick = false): Promise<Checked> {
  const started = Date.now();
  const earlier = source.earlier?.() ?? { pages: [], missing: false };
  let checked: Checked;
  try {
    checked = await withTimeout(
      (async (): Promise<Checked> => {
        const first = await source.read(page);
        let fields = first;
        if (!quick) {
          await deps.sleep(PROOF_SETTLE_MS);
          deps.signal.throwIfAborted();
          fields = await source.read(page);
        }
        const state = await pageState(page);
        const read = fields.map((f) => (!source.accepted && state.flagged.has(reportLabelKey(f.label)) ? { ...f, invalid: true } : f));
        const problems: PageProblem[] = [...state.problems];
        if (requiredSet(first) !== requiredSet(fields)) problems.push("CHANGING");
        if (earlier.missing) problems.push("EARLIER_PAGE");
        const current = judgePage(read, withEdits(source.answers(), deps.edits?.()), source.page?.() ?? 1);
        const pages = [...earlier.pages.filter((p) => p.page !== current.page), current];
        return { result: assembleProof(pages, problems, new Date(), source.identity?.()), cover: read.filter((f) => f.eeo && f.selector).map((f) => f.selector), fields: read };
      })(),
      deps.timeoutMs ?? PROOF_TIMEOUT_MS,
      "proof check",
    );
  } catch {
    // Never the error itself: it can quote the page.
    deps.signal.throwIfAborted();
    checked = { result: uncheckedProof(new Date(), earlier.pages), cover: [], fields: [] };
  }
  if (!quick) logProof(deps.log, checked.result, Date.now() - started);
  return checked;
}

export function logProof(log: AutomationLog, p: ProofResult, ms: number): void {
  const outcome = p.problems.includes("UNCHECKED") ? "UNCHECKED" : p.unproven.length === 0 && p.problems.length === 0 ? "PROVEN" : "UNPROVEN";
  log("proof.check", { required: p.required, proven: p.proven, unproven: p.unproven.length, ms, outcome });
}

/** What goes with a FINAL_REVIEW handoff. */
export interface StepProof {
  result: ProofResult;
  cover: string[];
  /** Check again, read-only (after the user changed something, when parking, before a press). */
  again(page: PageLike): Promise<{ result: ProofResult; cover: string[] }>;
  /** Pictures of pages already left (the agent loop). Personal data. */
  pictures: Buffer[];
  /** A field was asked about on the way, so the page should be looked at again. */
  askedUser: boolean;
}

export interface ProveOptions extends ProofDeps {
  page: PageLike;
  source: ProofSource;
  report?: ((entry: FillReportEntry) => void) | undefined;
  /** Report labels already put to the user in this run: they are not asked about a second time. Added to here. */
  asked?: Set<string>;
  detail?: string | undefined;
  pictures?: Buffer[];
}

/**
 * Before FINAL_REVIEW: check; write once more any answer of ours that did not hold; check again; and if fields are
 * still unproven, ask about exactly those. Returns the proof to hand off with, proven or not.
 */
export async function* proveBeforeReady(o: ProveOptions): AsyncGenerator<StepResult, StepProof> {
  const check = (page: PageLike, quick = false) => checkForm(page, o.source, o, quick);
  let askedUser = false;
  const done = (c: Checked): StepProof => ({
    askedUser,
    result: c.result,
    cover: c.cover,
    pictures: o.pictures ?? [],
    again: async (page) => {
      const next = await check(page);
      return { result: next.result, cover: next.cover };
    },
  });

  let now = await check(o.page);
  if (now.result.unproven.length === 0) return done(now);

  if (!o.edits?.().formTouched) {
    const keys = fieldKeys(now.fields);
    const answers = new Map(o.source.answers().map((a) => [`${a.nth}|${reportLabelKey(a.label)}`, a]));
    // judgePage over one field at a time says which positions fell short.
    const intended = withEdits(o.source.answers(), o.edits?.());
    let tried = 0;
    for (const [i, field] of now.fields.entries()) {
      const answer = answers.get(keys[i] ?? "");
      if (!answer || judgePage([field], intended.filter((a) => `${a.nth}|${reportLabelKey(a.label)}` === keys[i]).map((a) => ({ ...a, nth: 0 })), 1).unproven.length === 0) continue;
      o.signal.throwIfAborted();
      try {
        await answer.write();
      } catch (e) {
        o.signal.throwIfAborted();
        if (!(e instanceof ActionError)) throw e;
      }
      tried += 1;
    }
    if (tried > 0) now = await check(o.page);
  }

  const open = now.result.unproven.filter((u) => !o.asked?.has(u.label));
  if (open.length === 0) return done(now);

  const labels = new Set(open.map((u) => u.label));
  for (const label of labels) o.asked?.add(label);
  askedUser = true;
  for (const u of open) {
    const field = now.fields.find((f) => reportLabelKey(f.label) === u.label);
    if (field && !field.eeo) o.report?.(reportEntry({ label: field.label, kind: field.kind, required: field.required, outcome: "FAILED", source: "none" }));
  }
  yield {
    kind: "NEEDS_HUMAN",
    reason: "UNKNOWN_FIELD",
    detail: proofDetail(now.result) ?? undefined,
    isResolved: async (page) => !(await check(page, true)).result.unproven.some((u) => labels.has(u.label)),
  };
  return done(await check(o.page));
}
