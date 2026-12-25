/**
 * "Ask once": the questions of every waiting application, asked one time each. Pure. Same normalization as the handoff
 * groups; a question that names an employer stays with that employer.
 */
import { companyKey } from "./company-match";
import type { ProfileFix } from "./handoff-killer";
import { exactOptionIndex } from "./learned-answers";
import { normalizeLabel } from "./form-field-mapping";
import type { InlineFix } from "./inline-fix";
import type { QuestionStatus, XrayQuestion } from "./xray";

export interface BoardApp {
  applicationId: string;
  company: string;
  role: string;
  /** Oldest first decides ties. */
  requestedAt: Date;
  questions: ReadonlyArray<{ question: XrayQuestion; status: QuestionStatus }>;
}

export interface BoardMember {
  applicationId: string;
  company: string;
  role: string;
  label: string;
  kind: XrayQuestion["kind"];
  options: string[];
}

export interface AskQuestion {
  key: string;
  label: string;
  input: InlineFix["input"];
  options: string[];
  /** Set when the question is about one employer. */
  company?: string;
  seenBefore: boolean;
  members: BoardMember[];
}

export interface YoursQuestion {
  key: string;
  label: string;
  reason: string;
  fix?: ProfileFix;
  companies: string[];
}

export interface AskBoard {
  ask: AskQuestion[];
  yours: YoursQuestion[];
  /** Applications with something to answer. */
  applications: number;
}

const TEXT = new Set(["text", "textarea", "url"]);
const CHOICE = new Set(["select", "radio", "yesno", "combobox"]);
const family = (kind: string): string => (TEXT.has(kind) ? "text" : CHOICE.has(kind) ? "choice" : kind);

function inputFor(members: readonly BoardMember[]): { input: InlineFix["input"]; options: string[] } | null {
  const lists = members.map((m) => (m.kind === "yesno" && m.options.length === 0 ? ["Yes", "No"] : m.options));
  const known = lists.filter((l) => l.length > 0);
  if (known.length > 0) {
    const [first = [], ...rest] = known;
    const options = first.filter((o) => rest.every((l) => exactOptionIndex(l, o) !== null));
    if (options.length === 0) return null;
    return { input: members.every((m) => m.kind === "checkboxes") ? "checklist" : "select", options };
  }
  const kinds = members.map((m) => m.kind);
  if (kinds.includes("url")) return { input: "url", options: [] };
  return { input: kinds.every((k) => k === "textarea") ? "textarea" : "text", options: [] };
}

export function buildAskBoard(apps: readonly BoardApp[]): AskBoard {
  const asks = new Map<string, { since: number; company?: string; seenBefore: boolean; members: BoardMember[] }>();
  const yours = new Map<string, YoursQuestion>();
  const ordered = [...apps].sort((a, b) => a.requestedAt.getTime() - b.requestedAt.getTime() || a.applicationId.localeCompare(b.applicationId));
  for (const app of ordered) {
    for (const { question, status } of app.questions) {
      const labelKey = normalizeLabel(question.label);
      if (status.status === "ask") {
        const scope = status.scope === "company" ? `|${companyKey(app.company)}` : "";
        const key = `${labelKey}|${family(question.kind)}${scope}`;
        const group = asks.get(key) ?? {
          since: app.requestedAt.getTime(), seenBefore: true, members: [], ...(status.scope === "company" ? { company: app.company } : {}),
        };
        asks.set(key, group);
        group.seenBefore &&= question.seen === "before";
        if (!group.members.some((m) => m.applicationId === app.applicationId)) {
          group.members.push({
            applicationId: app.applicationId, company: app.company, role: app.role,
            label: question.label, kind: question.kind, options: question.options,
          });
        }
      } else if (status.status === "yours") {
        const key = `${labelKey}|${status.reason}`;
        const entry = yours.get(key) ?? { key, label: question.label, reason: status.reason, companies: [], ...(status.fix ? { fix: status.fix } : {}) };
        yours.set(key, entry);
        if (!entry.companies.includes(app.company)) entry.companies.push(app.company);
      }
    }
  }
  const ask = [...asks]
    // Most applications unblocked first, then the one waiting longest.
    .sort(([, a], [, b]) => b.members.length - a.members.length || a.since - b.since)
    .flatMap(([key, g]): AskQuestion[] => {
      const build = (k: string, members: BoardMember[], input: { input: InlineFix["input"]; options: string[] }) => ({
        key: k, label: members[0]!.label, ...input, members, seenBefore: g.seenBefore, ...(g.company ? { company: g.company } : {}),
      });
      const shared = inputFor(g.members);
      if (shared) return [build(key, g.members, shared)];
      // The forms share no option: each is asked on its own.
      return g.members.flatMap((m) => {
        const own = inputFor([m]);
        return own ? [build(`${key}|${m.applicationId}`, [m], own)] : [];
      });
    });
  return {
    ask,
    yours: [...yours.values()].sort((a, b) => b.companies.length - a.companies.length),
    applications: new Set(ask.flatMap((q) => q.members.map((m) => m.applicationId))).size,
  };
}
