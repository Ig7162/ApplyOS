/**
 * The deck as the screen gets it: card ids instead of keys, no report entries, masked in demo mode. `userId` must come
 * from verifySession(). Values are never here: a card holds wording and choices only.
 */
import type { Db } from "@/db/application-transitions";
import { loadDemo } from "@/db/demo-mode";
import { cardId, countFinishing, loadDeck, type LoadedDeck } from "@/db/question-deck";
import type { InlineFix } from "@/domain/inline-fix";
import { listLearnedAnswers } from "@/db/learned-answers";
import { answerChips } from "@/domain/answer-chips";
import { saveTargetFor, currentValue, type SaveTarget } from "@/domain/profile-save";
import { catalogEntry } from "@/domain/setup-catalog";
import { cardReach, SCOPE_TEXT, type DeckCard, type DeckMode } from "@/domain/question-deck";
import type { EeoKeyring } from "@/lib/eeo-crypto";

export interface DeckCardView {
  id: string;
  type: DeckCard["type"];
  title: string;
  input: InlineFix["input"];
  options: string[];
  mixed: boolean;
  wordings: string[];
  help?: string | undefined;
  note?: string | undefined;
  why?: string | undefined;
  link?: { href: string; label: string } | undefined;
  /** "Finishes 1 job: Acme". */
  reach: string;
  /** The other jobs that ask it, when it finishes only some. */
  also?: string | undefined;
  scope: DeckCard["scope"];
  /** Where the answer goes. */
  keeps: string;
  /** The exact wording an agreement is for, and its one job. */
  role?: string | undefined;
  /** "Do this one on the form". */
  formHref?: string | undefined;
  /** It has a place in the profile: offer to save it, unticked. */
  offer?: { gap: boolean } | undefined;
  /** One-tap suggestions the user typed or saved before (domain/answer-chips.ts). */
  chips?: string[] | undefined;
}

export interface DeckWallView {
  site: string;
  jobs: Array<{ applicationId: string; company: string; role: string; why: string; href: string }>;
}

export interface DeckView {
  cards: DeckCardView[];
  walls: DeckWallView[];
  finishing: number;
  demo: boolean;
}

const jobHref = (applicationId: string, mode: DeckMode): string =>
  mode === "queued" ? `/applications/${applicationId}/live` : `/applications/${applicationId}/live?view=browser`;

function offerFor(card: DeckCard, sources: LoadedDeck["sources"]): { gap: boolean } | undefined {
  if (card.type !== "answer" || !sources) return undefined;
  const m = card.members.find((x) => x.mode !== "queued" && x.item.entry);
  if (!m?.item.entry) return undefined;
  const target = saveTargetFor(m.item.entry, [m.item.entry], sources);
  return target ? { gap: currentValue(target, sources) === null } : undefined;
}

/** Never private screening data or an address. */
const showable = (t: SaveTarget): boolean =>
  t.store === "gpa" || t.store === "degree" || t.store === "eduDate" || (t.store === "setup" && t.ids.every((id) => catalogEntry(id)?.store !== "private"));

function profileValue(card: DeckCard, sources: LoadedDeck["sources"]): string | null {
  const entry = card.members.find((m) => m.item.entry)?.item.entry;
  if (!entry || !sources) return null;
  const target = saveTargetFor(entry, [entry], sources);
  return target && showable(target) ? currentValue(target, sources) : null;
}

function chipsFor(card: DeckCard, sources: LoadedDeck["sources"], saved: Parameters<typeof answerChips>[1]): string[] {
  if (card.type !== "answer" && card.type !== "fact") return [];
  return answerChips(
    {
      input: card.input, options: card.options, profileValue: profileValue(card, sources),
      questions: card.members.map((m) => ({ label: m.item.label, kind: m.item.kind })),
    },
    saved,
  );
}

export async function loadDeckView(db: Db, userId: string, keyring: EeoKeyring | null): Promise<DeckView> {
  const [{ deck, sources }, demo, finishing, saved] = await Promise.all([
    loadDeck(db, userId, keyring), loadDemo(db, userId), countFinishing(db, userId), listLearnedAnswers(db, userId),
  ]);
  const cards = deck.cards.map((c): DeckCardView => {
    const first = c.members[0]!;
    const offer = demo.on ? undefined : offerFor(c, sources);
    // Answering is off in demo mode, so nothing saved is shown there.
    const chips = demo.on ? [] : chipsFor(c, sources, saved);
    return {
      // Never masked: the id only names the card to the server.
      id: cardId(c.key),
      type: c.type, input: c.input, mixed: c.mixed, scope: c.scope, keeps: SCOPE_TEXT[c.scope],
      ...demo.mask({
        title: c.title, options: c.options, wordings: c.wordings, ...cardReach(c),
        note: c.note, why: c.why, link: c.link, help: c.help,
      }),
      ...(c.type === "consent" ? { role: demo.mask(first.role) } : {}),
      ...(c.type === "form" ? { formHref: jobHref(first.applicationId, first.mode) } : {}),
      ...(offer ? { offer } : {}),
      ...(chips.length > 0 ? { chips } : {}),
    };
  });
  const walls = deck.walls.map((w) => ({
    site: w.site,
    jobs: w.jobs.map((j) => ({
      applicationId: j.applicationId, href: jobHref(j.applicationId, j.mode),
      ...demo.mask({ company: j.company, role: j.role, why: j.why }),
    })),
  }));
  return { cards, walls, finishing, demo: demo.on };
}

/** `?only=`: the card ids "I have 10 minutes" chose. Anything else in it is ignored. */
export function cardIds(param: string | string[] | undefined): string[] | null {
  const ids = (typeof param === "string" ? param.split(",") : []).filter((id) => /^[0-9a-f]{32}$/.test(id)).slice(0, 10);
  return ids.length > 0 ? ids : null;
}

/** Just those cards, in that order. Walls are left to the whole deck. */
export function onlyCards(view: DeckView, ids: readonly string[]): DeckView {
  return { ...view, walls: [], cards: ids.flatMap((id) => view.cards.filter((c) => c.id === id)) };
}
