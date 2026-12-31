import { ListTrace, ListTraces } from "@/domain/form-copy-lists";
import { z } from "zod";
import { chooseComboboxOption, type ComboboxMatch, isOtherSchoolOption, mayBeSchool, normalizeOptionText, searchQueries } from "@/domain/form-field-mapping";
import { locationQueries, matchLocations, parsePlace } from "@/domain/location-suggestions";
import { usStateCode } from "@/domain/regions";
import { abortablePage, ActionError, ActionQueue, type ActorConfig } from "../greenhouse/actions";
import type { FileUpload, LocatorLike, PageLike } from "../types";
import { resolveLocationOptions } from "./enumerate";

/**
 * The ONLY code that touches controls on an Ashby page. Every method is an allowlist on the element's `type` attribute,
 * checked right before acting: nothing with type="submit" (Ashby's "Submit Application", and also its "Upload File"
 * button) can be clicked, checked or typed into. The only clicks are a Yes/No button of the question being answered,
 * a location or school input, and one of that input's own role=option suggestions. The only keys are select-all and Backspace
 * (never Enter/Tab). There is no generic click.
 */

export type AshbyActorConfig = ActorConfig;

const TYPE_DELAY_MS = 25;
const POLL_MS = 150;
const TEXT_TYPES: ReadonlyArray<string | null> = [null, "text", "email", "tel", "url", "number", "search"];
const optionTextsSchema = z.array(z.string().max(500)).max(200);

export class AshbyActor {
  private readonly queue: ActionQueue;
  /** How the lists that gave no answer behaved, by entry; never the words typed. */
  readonly lists = new ListTraces();

  constructor(
    private readonly page: PageLike,
    private readonly cfg: AshbyActorConfig,
  ) {
    this.queue = new ActionQueue(cfg.stuckGraceMs, cfg.onStuck);
  }

  private timed(work: (page: PageLike) => Promise<void>, budgetMs: number = this.cfg.fieldTimeoutMs): Promise<void> {
    return this.queue.run((signal) => work(abortablePage(this.page, signal)), budgetMs);
  }

  /** The one way to get a control: it must exist once and have one of the `allowed` type attributes (never submit). */
  private async control(page: PageLike, selector: string, allowed: ReadonlyArray<string | null>): Promise<LocatorLike> {
    const l = page.locator(selector);
    if ((await l.count()) !== 1) throw new ActionError("FAILED");
    const type = (await l.getAttribute("type"))?.toLowerCase() ?? null;
    if (type === "submit" || type === "image" || !allowed.includes(type)) throw new ActionError("REFUSED");
    return l;
  }

  fillText(entry: string, value: string): Promise<void> {
    return this.timed(async (page) => {
      const l = await this.control(page, `${entry} [data-applyos-control]`, TEXT_TYPES);
      await l.fill(value);
      const got = (await l.inputValue()).trim();
      const isTel = (await l.getAttribute("type")) === "tel"; // phone inputs may reformat
      if (isTel ? got === "" : got.toLowerCase() !== value.trim().toLowerCase()) throw new ActionError("NOT_STUCK");
    });
  }

  /** Picks one option of a plain dropdown, by its text. */
  selectOption(entry: string, option: string): Promise<void> {
    return this.timed(async (page) => {
      const l = await this.control(page, `${entry} select[data-applyos-control]`, [null]);
      await l.selectOption(option);
      if ((await l.inputValue()).trim() === "") throw new ActionError("NOT_STUCK");
    });
  }

  /** Clicks exactly the Yes or No button of this question's yes/no group, then waits for aria-pressed="true". */
  answerYesNo(entry: string, yes: boolean): Promise<void> {
    return this.timed(async (page) => {
      const option = yes ? "yes" : "no";
      // type="button" is required: a <button> without a type attribute would submit a form.
      const l = await this.control(page, `${entry} div[role="group"].ashby-application-form-input-yesno button[data-option="${option}"]`, ["button"]);
      if ((await l.getAttribute("aria-pressed")) === "true") return;
      await l.click();
      for (let i = 0; i < 5; i++) {
        if ((await l.getAttribute("aria-pressed")) === "true") return;
        await this.cfg.sleep(POLL_MS);
      }
      throw new ActionError("NOT_STUCK");
    });
  }

  /** Ticks the radio/checkbox at `index` of this question. */
  checkChoice(entry: string, index: number): Promise<void> {
    return this.timed(async (page) => {
      const l = await this.control(page, `${entry} [data-applyos-choice="${index}"]`, ["radio", "checkbox"]);
      await l.check();
      if (!(await l.isChecked())) throw new ActionError("NOT_STUCK");
    });
  }

  /** setInputFiles on the file input only; the visible "Upload File" button is never touched. */
  uploadResume(entry: string, file: FileUpload): Promise<void> {
    return this.timed(async (page) => {
      const l = await this.control(page, `${entry} input[type="file"]`, ["file"]);
      await l.setInputFiles(file);
    });
  }

  private async clearSearch(input: LocatorLike): Promise<void> {
    await input.press("ControlOrMeta+a");
    await input.press("Backspace");
  }

  private async options(page: PageLike, inputSelector: string): Promise<string[]> {
    const parsed = optionTextsSchema.safeParse(await page.evaluate(resolveLocationOptions, { inputSelector }));
    if (!parsed.success) throw new ActionError("FAILED");
    return parsed.data;
  }

  /** Polls until two consecutive reads show the same non-empty suggestions (bounded by optionWaitMs). */
  private async stableOptions(page: PageLike, inputSelector: string): Promise<{ texts: string[]; stable: boolean }> {
    const polls = Math.max(2, Math.ceil(this.cfg.optionWaitMs / POLL_MS));
    let prev = await this.options(page, inputSelector);
    for (let i = 1; i < polls; i++) {
      await this.cfg.sleep(POLL_MS);
      const texts = await this.options(page, inputSelector);
      if (texts.length > 0 && texts.join("\n") === prev.join("\n")) return { texts, stable: true };
      prev = texts;
    }
    return { texts: prev, stable: false };
  }

  /**
   * Types "City, ST" (then the other `locationQueries` of a US place) with real keystrokes and clicks the ONE suggestion
   * that starts with "City, State"; identical suggestions count as one. With no single match the box is cleared and
   * NO_OPTION is thrown.
   */
  pickLocation(entry: string, query: string): Promise<void> {
    const selector = `${entry} [data-applyos-control]`;
    const place = parsePlace(query);
    const queries = place.region && usStateCode(place.region) ? locationQueries(place) : [query];
    const trace = new ListTrace("combobox", queries);
    return this.lists.run(entry, trace, () => this.timed(
      async (page) => {
        const input = await this.control(page, selector, TEXT_TYPES);
        await input.click();
        let seen: string[] = [];
        for (const typed of queries) {
          await this.clearSearch(input);
          await input.pressSequentially(typed, { delay: TYPE_DELAY_MS });
          const { texts, stable } = await this.stableOptions(page, selector);
          trace.saw(typed, texts);
          if (texts.length > 0) seen = texts;
          const hits = stable ? matchLocations(texts, place) : [];
          const [hit] = hits;
          if (hit && hits.length === 1) {
            await this.clickSuggestion(page, input, hit.index, hit.prefix);
            return;
          }
          if (hits.length > 1) break;
        }
        await this.clearSearch(input);
        throw new ActionError("NO_OPTION", { optionsSeen: seen.length, optionsSample: seen.slice(0, 4).map((t) => t.slice(0, 40)) });
      },
      queries.reduce((ms, q) => ms + this.cfg.optionWaitMs + TYPE_DELAY_MS * q.length, this.cfg.fieldTimeoutMs + POLL_MS * 15),
    ));
  }

  /** Clicks the tagged role=option at `index` and waits until the box holds it (`wanted`, normalized). */
  private async clickSuggestion(page: PageLike, input: LocatorLike, index: number, wanted: string): Promise<void> {
    const option = await this.control(page, `[data-applyos-opt="${index}"]`, [null, "button"]);
    if ((await option.getAttribute("role")) !== "option") throw new ActionError("REFUSED");
    await option.click();
    // React commits the picked value and closes the list asynchronously: poll briefly before judging.
    let settled = false;
    for (let i = 0; i < 15 && !settled; i++) {
      const chosen = `${normalizeOptionText(await input.inputValue())} `.startsWith(`${wanted} `);
      settled = chosen && (await input.getAttribute("aria-expanded")) !== "true";
      if (!settled) await this.cfg.sleep(POLL_MS);
    }
    if (!settled) throw new ActionError("NOT_STUCK");
  }

  /**
   * A list combobox (discipline, "how did you hear"): the saved value, then its other spellings, each looked for in the
   * list as it opens and then by typing it. Only an option that names it is picked. Returns that option's text.
   */
  async pickOption(entry: string, value: string, alt: string[], match: ComboboxMatch): Promise<string> {
    const selector = `${entry} [data-applyos-control]`;
    const wanted = [value, ...alt];
    let picked = "";
    const trace = new ListTrace("combobox", wanted);
    await this.lists.run(entry, trace, () => this.timed(
      async (page) => {
        const input = await this.control(page, selector, TEXT_TYPES);
        await input.click();
        let seen: string[] = [];
        for (const name of wanted) {
          await this.clearSearch(input);
          await input.pressSequentially(name, { delay: TYPE_DELAY_MS });
          const { texts, stable } = await this.stableOptions(page, selector);
          trace.saw(name, texts);
          if (texts.length > 0) seen = texts;
          const index = stable ? chooseComboboxOption(texts, name, [], match) : null;
          if (index === null) continue;
          picked = texts[index] ?? "";
          await this.clickSuggestion(page, input, index, normalizeOptionText(picked));
          return;
        }
        await this.clearSearch(input);
        throw new ActionError("NO_OPTION", { optionsSeen: seen.length, optionsSample: seen.slice(0, 4).map((t) => t.slice(0, 40)) });
      },
      this.cfg.fieldTimeoutMs + wanted.reduce((ms, name) => ms + this.cfg.optionWaitMs + TYPE_DELAY_MS * name.length, 0) + POLL_MS * 15,
    ));
    return picked;
  }

  /**
   * A school combobox: types the school, its alternates and shorter fallbacks, and picks the option that is the school.
   * Only when none of those searches showed anything that could be it does it type "Other" and pick the exact "Other"
   * option. Returns the picked option's text.
   */
  async pickSchool(entry: string, school: string, alt: string[]): Promise<string> {
    const selector = `${entry} [data-applyos-control]`;
    const names = [school, ...alt.filter((a) => !isOtherSchoolOption(a))];
    const queries = searchQueries(school, alt);
    let picked = "";
    const trace = new ListTrace("combobox", [school, ...alt]);
    await this.lists.run(entry, trace, () => this.timed(
      async (page) => {
        const input = await this.control(page, selector, TEXT_TYPES);
        await input.click();
        let otherAllowed = true;
        let seen: string[] = [];
        for (const query of queries) {
          await this.clearSearch(input);
          await input.pressSequentially(query, { delay: TYPE_DELAY_MS });
          const { texts, stable } = await this.stableOptions(page, selector);
          seen = texts;
          trace.saw(query, texts);
          // A list still changing, or one holding a near miss, means the school may well be there.
          if ((!stable && texts.length > 0) || texts.some((t) => mayBeSchool(t, school))) otherAllowed = false;
          if (!stable) continue;
          let index: number | null = null;
          for (const name of names) index ??= chooseComboboxOption(texts, name);
          if (index === null && otherAllowed && isOtherSchoolOption(query)) {
            const other = texts.findIndex(isOtherSchoolOption);
            if (other >= 0) index = other;
          }
          if (index === null) continue;
          picked = texts[index] ?? "";
          await this.clickSuggestion(page, input, index, normalizeOptionText(picked));
          return;
        }
        await this.clearSearch(input);
        throw new ActionError("NO_OPTION", { optionsSeen: seen.length, optionsSample: seen.slice(0, 4).map((t) => t.slice(0, 40)) });
      },
      this.cfg.fieldTimeoutMs + queries.reduce((ms, q) => ms + this.cfg.optionWaitMs + TYPE_DELAY_MS * q.length, 0) + POLL_MS * 15,
    ));
    return picked;
  }
}
