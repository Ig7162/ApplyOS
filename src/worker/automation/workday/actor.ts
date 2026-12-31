import { z } from "zod";
import { ListTrace, type ListBehavior } from "@/domain/form-copy-lists";
import { workdayTenantHost } from "@/domain/workday-account";
import { chooseComboboxOption, isAnotherSchool, isOtherSchoolOption, mayBeSchool, normalizeOptionText, OTHER_SCHOOL_OPTIONS, searchQueries, tellingWord } from "@/domain/form-field-mapping";
import { GenericActor } from "../generic/actions";
import { ActionError, type ActorConfig, type ComboboxExtra } from "../greenhouse/actions";
import type { PageLike } from "../types";
import { parseDateValue } from "./date";
import { blurActive, enterRunsSearchOnly, inspectWidget, listWidgetOptions, popupOpen, readDatePart, tagDateSpot, tagNeutralSpot, widgetState } from "./probe";

/**
 * GenericActor plus Workday's widgets. On a Workday tenant the combobox and text methods recognise a dropdown button, a
 * prompt search box or a date widget and drive that; everywhere else they are GenericActor's own. It clicks only a
 * dropdown's own button, a prompt's own box and the options of the list they open. Enter is pressed in ONE place: a
 * prompt search box that cannot submit a form. Escape, or a click on a plain heading, only closes a list that stayed
 * open. No Tab, no submit, nothing is ever removed.
 */

const widgetSchema = z.object({
  widget: z.enum(["dropdown", "prompt", "date"]).nullable(),
  month: z.string().nullable().optional(),
  day: z.string().nullable().optional(),
  year: z.string().nullable().optional(),
});
type Widget = z.infer<typeof widgetSchema>;
const listSchema = z.object({ texts: z.array(z.string().max(400)).max(1000), noItems: z.boolean() });
const stateSchema = z.object({ text: z.string(), pills: z.array(z.string()).max(100), query: z.string() });

const partSchema = z.object({ value: z.string(), valuenow: z.string(), valuetext: z.string(), display: z.string() });

const POLL_MS = 150;
const STABLE_POLLS = 3;
const MAX_QUERIES = 5;
/** A school: its spellings and short names, its telling word, then "Other". */
const MAX_SCHOOL_QUERIES = 8;
/** Searches that name no school: "University" lists hundreds. */
const GENERIC_SCHOOL_QUERY = /^(the|universit\w*|colleges?|schools?|institut\w*)$/i;
const UNSAFE_OPTION = /submit|send (my )?application|finish application/i;

/** The index of the wanted option in a list, or null. */
type Choose = (texts: string[], upTo?: number) => number | null;
type Listed = z.infer<typeof listSchema>;
/** Told what each search listed (`answered`: the list is the server's answer to it); may pick what `choose` would not. */
type AfterSearch = (query: string, texts: string[], answered: boolean) => number | null;

export class WorkdayActor extends GenericActor {
  /** The box or button whose list was opened last: Escape goes there. */
  private lastList: string | null = null;

  constructor(
    private readonly tenantPage: PageLike,
    private readonly timing: ActorConfig,
  ) {
    super(tenantPage, timing);
  }

  private async widget(selector: string): Promise<Widget | null> {
    if (workdayTenantHost(this.tenantPage.url()) === null) return null;
    const found = await this.timed(async (_guarded, raw) => widgetSchema.safeParse(await raw.evaluate(inspectWidget, { selector })));
    return found.success && found.data.widget ? found.data : null;
  }

  override async fillText(selector: string, value: string, kind: "text" | "textarea" | "email" | "tel" | "url"): Promise<void> {
    const w = await this.widget(selector);
    if (w?.widget !== "date") return super.fillText(selector, value, kind);
    return this.fillSpinDate(w, value);
  }

  override async pickComboboxOption(selector: string, wanted: string, hints: string[], extra: ComboboxExtra = {}): Promise<void> {
    const w = await this.widget(selector);
    if (w?.widget !== "dropdown" && w?.widget !== "prompt") return super.pickComboboxOption(selector, wanted, hints, extra);
    const targets = [wanted, ...(extra.alt ?? [])];
    // Candidates in order, so a looser one ("Other") never beats the saved answer.
    const choose: Choose = (texts, upTo = targets.length) => {
      for (const target of targets.slice(0, upTo)) {
        const found = chooseComboboxOption(texts, target, hints, extra.match ?? "exact");
        if (found !== null) {
          extra.picked?.(target, texts[found] ?? "");
          return found;
        }
      }
      return null;
    };
    if (w.widget === "dropdown") return this.pickDropdown(selector, choose);
    const trace = new ListTrace("prompt", targets);
    // The school wordings, all of them: a source or a degree may end in "Other" too.
    if (OTHER_SCHOOL_OPTIONS.every((o) => targets.includes(o))) return this.pickSchool(selector, targets, hints, extra, trace);
    // Last, the unsearched list: its categories ("Job Board") are not found by searching.
    const queries = [...searchQueries(wanted, extra.alt ?? []).slice(0, MAX_QUERIES), ""];
    // An unsearched prompt shows only its first few options: a looser candidate ("Job Board") is not taken from that
    // list before the better one has been searched for.
    const allowed = (query: string) => {
      const at = targets.findIndex((t) => t.toLowerCase() === query.toLowerCase());
      return at < 0 ? targets.length : at + 1;
    };
    return this.pickPrompt(selector, queries, choose, extra.keepSelected === true, trace, allowed);
  }

  /**
   * A school's search list: every spelling, then its telling word ("Wilmington"). "Other" is taken only once the server
   * has answered that last search and nothing in any list could have been the school.
   */
  private pickSchool(selector: string, targets: string[], hints: string[], extra: ComboboxExtra, trace: ListTrace): Promise<void> {
    const [school = "", ...alt] = targets;
    const names = targets.filter((t) => !isOtherSchoolOption(t));
    const telling = tellingWord(school);
    const queries = searchQueries(school, alt).filter((q) => !GENERIC_SCHOOL_QUERY.test(q)).slice(0, MAX_SCHOOL_QUERIES);
    let near = false;
    let searched = false;
    let other: string | null = null;
    const choose: Choose = (texts) => {
      for (const name of names) {
        const found = chooseComboboxOption(texts, name, hints, "exact");
        if (found !== null) {
          extra.picked?.(name, texts[found] ?? "");
          return found;
        }
      }
      const at = other === null ? -1 : texts.indexOf(other);
      return at < 0 ? null : at;
    };
    const after: AfterSearch = (query, texts, answered) => {
      if (isOtherSchoolOption(query)) {
        const at = searched && !near ? texts.findIndex(isOtherSchoolOption) : -1;
        if (at < 0) return null;
        other = texts[at] ?? "";
        extra.picked?.(alt.find((t) => normalizeOptionText(t) === normalizeOptionText(other ?? "")) ?? alt.find(isOtherSchoolOption) ?? "Other", other);
        return at;
      }
      if (texts.some((t) => mayBeSchool(t, school) && !isAnotherSchool(t, school))) near = true;
      if (answered && telling !== undefined && normalizeOptionText(query) === telling) searched = true;
      return null;
    };
    return this.pickPrompt(selector, queries, choose, false, trace, undefined, after);
  }

  override async pickComboboxBy(selector: string, value: string, choose: Choose, keepSelected = false, search = true): Promise<void> {
    const w = await this.widget(selector);
    if (w?.widget === "dropdown") return this.pickDropdown(selector, choose);
    if (w?.widget === "prompt") return this.pickPrompt(selector, search ? [value] : [""], choose, keepSelected, new ListTrace("prompt", [value]));
    return super.pickComboboxBy(selector, value, choose, keepSelected, search);
  }

  override async listComboboxOptions(selector: string): Promise<string[]> {
    const w = await this.widget(selector);
    // A prompt only lists what was searched for.
    if (w?.widget === "prompt") return [];
    if (w?.widget !== "dropdown") return super.listComboboxOptions(selector);
    return this.timed(async (_guarded, raw) => {
      await raw.locator(selector).click();
      const { texts } = await this.settled(raw, selector, "dropdown");
      await raw.locator(selector).click();
      return texts;
    }, this.budget(1));
  }

  private budget(queries: number): number {
    return this.timing.fieldTimeoutMs + 3 * (this.timing.optionWaitMs + STABLE_POLLS * POLL_MS) * queries;
  }

  /**
   * Polls until the same non-empty list shows a few times in a row, or "No Items" holds, or the wait runs out. A list
   * equal to `stale` is still the one from before the search, an empty "No Items" one too: the server's answer is
   * waited for.
   */
  private async settled(page: PageLike, selector: string, widget: "dropdown" | "prompt", stale?: Listed): Promise<Listed> {
    const before = stale && (stale.texts.length > 0 || stale.noItems) ? JSON.stringify(stale) : null;
    const deadline = Date.now() + this.timing.optionWaitMs;
    let prev = "";
    let repeats = 0;
    for (let polls = 1; ; polls += 1) {
      const parsed = listSchema.safeParse(await page.evaluate(listWidgetOptions, { selector, widget }));
      if (!parsed.success) throw new ActionError("FAILED");
      const now = JSON.stringify(parsed.data);
      repeats = now === prev ? repeats + 1 : 1;
      prev = now;
      const settledEmpty = parsed.data.texts.length === 0 && parsed.data.noItems;
      const old = before !== null && now === before;
      if (repeats >= STABLE_POLLS && !old && (parsed.data.texts.length > 0 || settledEmpty)) return parsed.data;
      if (polls >= STABLE_POLLS && Date.now() >= deadline) return parsed.data;
      await this.timing.sleep(POLL_MS);
    }
  }

  private async state(page: PageLike, selector: string): Promise<z.infer<typeof stateSchema>> {
    const parsed = stateSchema.safeParse(await page.evaluate(widgetState, { selector }));
    if (!parsed.success) throw new ActionError("FAILED");
    return parsed.data;
  }

  private missing(texts: string[], trail: string[] = []): ActionError {
    return new ActionError("NO_OPTION", { optionsSeen: texts.length, optionsSample: texts.slice(0, 4).map((t) => t.slice(0, 40)), ...(trail.length > 0 ? { trail: trail.join(" ") } : {}) });
  }

  private safeIndex(texts: string[], choose: Choose): number | null {
    const idx = choose(texts);
    return idx === null || UNSAFE_OPTION.test(texts[idx] ?? "") ? null : idx;
  }

  private pickDropdown(selector: string, choose: Choose): Promise<void> {
    const trace = new ListTrace("dropdown");
    return this.lists.run(selector, trace, () => this.timed(async (_guarded, page) => {
      const button = page.locator(selector);
      await this.closeLists(page);
      this.lastList = selector;
      await button.click();
      const { texts, noItems } = await this.settled(page, selector, "dropdown");
      trace.saw("", texts, { empty: noItems });
      const idx = this.safeIndex(texts, choose);
      if (idx === null) {
        await button.click(); // closes the list again
        throw this.missing(texts);
      }
      const wanted = normalizeOptionText(texts[idx] ?? "");
      await page.locator(`[data-applyos-opt="${idx}"]`).click();
      for (let i = 0; i < STABLE_POLLS; i++) {
        if (normalizeOptionText((await this.state(page, selector)).text) === wanted) return;
        await this.timing.sleep(POLL_MS);
      }
      throw new ActionError("NOT_STUCK");
    }, this.budget(1)));
  }

  private pickPrompt(selector: string, queries: string[], choose: Choose, multi: boolean, trace: ListTrace, allowed?: (query: string) => number, afterSearch?: AfterSearch): Promise<void> {
    return this.lists.run(selector, trace, () => this.timed(async (_guarded, page) => {
      const input = page.locator(selector);
      const holds = (pills: string[]) => pills.length > 0 && choose(pills) !== null;
      const before = (await this.state(page, selector)).pills;
      // Another pill beside the right one is the user's to sort out: nothing is ever removed here.
      const finish = async (): Promise<void> => {
        const { pills } = await this.state(page, selector);
        await page.evaluate(blurActive, undefined);
        if (!holds(pills) || (!multi && pills.length > 1)) throw new ActionError("NOT_STUCK");
      };
      if (holds(before) && (multi || before.length === 1)) return;
      const clear = async () => {
        // Backspace in an empty box removes the last pill.
        if ((await this.state(page, selector)).query === "") return;
        await input.press("ControlOrMeta+a");
        await input.press("Backspace");
      };
      const choice = async (query: string, stale?: Listed): Promise<{ list: Listed; idx: number | null }> => {
        const list = await this.settled(page, selector, "prompt", stale);
        return { list, idx: this.safeIndex(list.texts, (t) => choose(t, allowed?.(query))) };
      };
      await this.closeLists(page, selector);
      this.lastList = selector;
      await input.click();
      let seen: string[] = [];
      /** Per search: its length and how many options it listed ("E" = Enter ran it, "-" = no answer). Never its words. */
      const trail: string[] = [];
      for (const query of queries) {
        await clear();
        // A newline or tab typed key by key would be Enter or Tab.
        if (query) await input.pressSequentially(query.replace(/[\r\n\t]+/g, " "), { delay: 25 });
        let found = await choice(query);
        let answered = false;
        if (found.idx === null && query && (await page.evaluate(enterRunsSearchOnly, { selector }))) {
          const typed = found.list;
          await input.press("Enter"); // Workday searches on Enter
          found = await choice(query, typed);
          // A list that did not change is still the answer when typing alone had already searched.
          const { texts, noItems } = found.list;
          const about = texts.every((t) => normalizeOptionText(t).includes(normalizeOptionText(query)));
          answered = noItems || (texts.length > 0 && (about || JSON.stringify(found.list) !== JSON.stringify(typed)));
        }
        trail.push(`${query.length}${answered ? "E" : ""}:${found.list.noItems || found.list.texts.length > 0 ? found.list.texts.length : "-"}`);
        trace.saw(query, found.list.texts, { enter: answered, empty: found.list.noItems });
        // A single search result may be taken by Enter itself.
        const after = (await this.state(page, selector)).pills;
        if (after.length > before.length && holds(after)) return finish();
        seen = found.list.texts;
        if (found.idx === null && afterSearch) found.idx = this.safeIndex(seen, (t) => afterSearch(query, t, answered));
        if (found.idx === null) continue;
        await page.locator(`[data-applyos-opt="${found.idx}"]`).click();
        if (holds((await this.state(page, selector)).pills)) return finish();
        // A category ("Job Board") opens a second list: choose once more inside it.
        const inner = await choice(query);
        if (inner.idx !== null) {
          await page.locator(`[data-applyos-opt="${inner.idx}"]`).click();
          return finish();
        }
      }
      await clear();
      trace.closed = await this.closeLists(page);
      if (trace.closed === "stayed") trail.push("open");
      throw this.missing(seen, trail);
    }, this.budget(queries.length)));
  }

  /**
   * A list left open lies over the fields below it (the degree under a school): it is closed before moving on, by
   * leaving the box, then Escape, then a click on a plain heading, and looked at after each. Returns what closed it; "stayed" = still open, undefined = nothing was.
   * `own`: the box about to be used, whose list may stay.
   */
  private async closeLists(page: PageLike, own?: string): Promise<ListBehavior["closed"]> {
    const open = async (): Promise<boolean> => (await page.evaluate(popupOpen, { selector: own ?? null })) === true;
    const gone = async (): Promise<boolean> => {
      for (let polls = 0; polls < STABLE_POLLS; polls += 1) {
        if (!(await open())) return true;
        await this.timing.sleep(POLL_MS);
      }
      return !(await open());
    };
    if (!(await open())) return undefined;
    await page.evaluate(blurActive, undefined);
    if (await gone()) return "blur";
    const box = this.lastList;
    if (box !== null && (await page.locator(box).count()) === 1) {
      await page.locator(box).press("Escape");
      await page.evaluate(blurActive, undefined);
      if (await gone()) return "escape";
    }
    const spot = await page.evaluate(tagNeutralSpot, undefined);
    if (typeof spot === "string") await page.locator(spot).click();
    return (await gone()) ? "click" : "stayed";
  }

  private fillSpinDate(widget: Widget, value: string): Promise<void> {
    const wanted = parseDateValue(value);
    return this.timed(async (_guarded, page) => {
      const parts: Array<[string, string | undefined]> = [];
      for (const name of ["month", "day", "year"] as const) {
        const selector = widget[name];
        if (selector) parts.push([selector, wanted?.[name]]);
      }
      // Every part the widget asks for, or nothing at all: a day is never guessed.
      if (!wanted || parts.length === 0 || parts.some(([, v]) => v === undefined)) throw new ActionError("REFUSED");
      for (const [selector, v = ""] of parts) {
        const input = page.locator(selector);
        const type = async () => {
          await input.press("ControlOrMeta+a");
          await input.pressSequentially(v, { delay: 25 });
        };
        const holds = async () => {
          const read = partSchema.safeParse(await page.evaluate(readDatePart, { selector }));
          if (!read.success) return false;
          const same = (text: string) => /^\s*\d+\s*$/.test(text) && Number(text) === Number(v);
          const { value, valuenow, valuetext, display } = read.data;
          return value !== "" ? same(value) : [valuenow, valuetext, display].some(same);
        };
        // Workday draws the shown "MM" over (or instead of) the input, so it is never clicked first: keys focus it.
        await type();
        if (await holds()) continue;
        // One other way: click whatever shows at that box, as a person would, then type again.
        const spot = await page.evaluate(tagDateSpot, { selector });
        if (typeof spot !== "string") throw new ActionError("NOT_STUCK");
        await page.locator(spot).click();
        await type();
        if (!(await holds())) throw new ActionError("NOT_STUCK");
      }
    });
  }
}
