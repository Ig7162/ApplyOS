/** What /setup shows, worked out from the saved answers and the question bank. Pure; labels only. */
import { normalizeLabel } from "./form-field-mapping";
import { bankAnswerKind } from "./question-bank";
import { answerText, catalogEntry, savedValue, SETUP_CATALOG, SETUP_GROUPS, type CatalogEntry, type SavedValue, type SetupGroup, type SetupSources } from "./setup-catalog";

export const STOPPED_GROUP_ID = "stopped";
const RECENT_DAYS = 30;
const GROUP_SIZE = 4;

export interface SeenQuestion {
  id: string;
  label: string;
  labelKey: string;
  kind: string;
  options: string[];
  outcome: string;
  catalogId: string | null;
  notSame: boolean;
  timesSeen: number;
  lastSeenAt: Date;
}

export interface SetupRow {
  entry: CatalogEntry;
  saved: SavedValue | null;
  text: string | null;
  /** How many runs this stopped lately; 0 when none. */
  stopped: number;
}

export interface NewQuestion {
  id: string;
  label: string;
  options: string[];
  /** False = it can only be answered on the form. */
  answerable: boolean;
}

export interface LinkedWording {
  id: string;
  label: string;
  question: string;
}

export interface SetupOverview {
  answered: number;
  total: number;
  groups: Array<Pick<SetupGroup, "id" | "title" | "more"> & { rows: SetupRow[]; open: number }>;
  current: string;
  newQuestions: NewQuestion[];
  linked: LinkedWording[];
}

export function setupOverview(input: {
  sources: SetupSources;
  bank: readonly SeenQuestion[];
  /** Questions that stopped runs (the handoff killer's list): catalog id -> how many applications. */
  stoppedByCatalog: ReadonlyMap<string, number>;
  /** normalizeLabel of the questions already answered from past corrections. */
  learned: ReadonlySet<string>;
  group?: string | undefined;
  now: Date;
}): SetupOverview {
  const since = input.now.getTime() - RECENT_DAYS * 86_400_000;
  const stopped = new Map(input.stoppedByCatalog);
  const fromBank = new Map<string, number>();
  const open = input.bank.filter((q) => q.outcome === "unanswered" && q.lastSeenAt.getTime() >= since);
  for (const q of open) if (q.catalogId) fromBank.set(q.catalogId, (fromBank.get(q.catalogId) ?? 0) + q.timesSeen);
  for (const [id, n] of fromBank) stopped.set(id, Math.max(n, stopped.get(id) ?? 0));

  const row = (entry: CatalogEntry): SetupRow => {
    const saved = savedValue(entry, input.sources);
    return { entry, saved, text: answerText(entry, saved), stopped: stopped.get(entry.id) ?? 0 };
  };
  const groups: SetupOverview["groups"] = SETUP_GROUPS.map((g) => {
    const rows = g.entries.map(row);
    return { id: g.id, title: g.title, more: g.more, rows, open: rows.filter((r) => !r.saved).length };
  });
  const first = [...stopped.keys()]
    .flatMap((id) => catalogEntry(id) ?? [])
    .map(row)
    .sort((a, b) => Number(a.saved !== null) - Number(b.saved !== null) || b.stopped - a.stopped)
    .slice(0, GROUP_SIZE);
  if (first.length > 0) groups.unshift({ id: STOPPED_GROUP_ID, title: "These stopped your recent runs", more: false, rows: first, open: first.filter((r) => !r.saved).length });

  const current = groups.find((g) => g.id === input.group) ?? groups.find((g) => !g.more && g.open > 0) ?? groups.find((g) => g.open > 0) ?? groups[0];

  const seen = new Set<string>();
  const newQuestions: NewQuestion[] = [];
  const linked: LinkedWording[] = [];
  for (const q of input.bank) {
    if (q.notSame || seen.has(q.labelKey)) continue;
    const entry = q.catalogId ? catalogEntry(q.catalogId) : undefined;
    if (entry) {
      seen.add(q.labelKey);
      if (normalizeLabel(entry.question) !== q.labelKey) linked.push({ id: q.id, label: q.label, question: entry.question });
    } else if (q.outcome === "unanswered" && !input.learned.has(q.labelKey)) {
      seen.add(q.labelKey);
      newQuestions.push({ id: q.id, label: q.label, options: q.options, answerable: bankAnswerKind(q) !== null });
    }
  }
  return {
    answered: SETUP_CATALOG.filter((e) => savedValue(e, input.sources) !== null).length,
    total: SETUP_CATALOG.length,
    groups,
    current: current?.id ?? "",
    newQuestions: newQuestions.sort((a, b) => Number(b.answerable) - Number(a.answerable)).slice(0, 25),
    linked: linked.slice(0, 50),
  };
}
