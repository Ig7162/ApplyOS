import { abortablePage, ActionError, ActionQueue, runTimed, type ActorConfig } from "../greenhouse/actions";
import type { FileUpload, LocatorLike, PageLike } from "../types";
import { controlInfoSchema, inspectControl, probeLocationSuggestions, suggestionsSchema } from "./enumerate";
import { chooseLocation, locationQuery, type Place } from "./location";

/**
 * The ONLY code that touches a Lever page's controls: fill, selectOption, check, setInputFiles, typing into the location
 * box and clicking one of its suggestions. Lever pages carry several submit buttons that are not the final submit
 * (cookie "Accept"/"Deny", `#hcaptchaSubmitBtn`): every target is inspected first and buttons / submit-typed elements
 * are refused. No Enter or Tab is ever pressed.
 */

const SUBMIT_LIKE = /submit/i;
const FORBIDDEN_TYPES: ReadonlySet<string> = new Set(["submit", "button", "image", "reset"]);
const CLEAR_KEYS = ["ControlOrMeta+a", "Backspace"] as const;
const TYPE_DELAY_MS = 25;
const SUGGESTION_POLL_MS = 350;

/** `optionWaitMs` is how long to wait for the async location suggestions. */
export type LeverActorConfig = ActorConfig;

export class LeverActor {
  private readonly queue: ActionQueue;

  constructor(
    private readonly page: PageLike,
    private readonly cfg: LeverActorConfig,
  ) {
    this.queue = new ActionQueue(cfg.stuckGraceMs, cfg.onStuck);
  }

  private timed<T>(work: (page: PageLike) => Promise<T>, budgetMs: number = this.cfg.fieldTimeoutMs): Promise<T> {
    return this.queue.run((signal) => work(abortablePage(this.page, signal)), budgetMs);
  }

  private async target(page: PageLike, selector: string): Promise<LocatorLike> {
    if (SUBMIT_LIKE.test(selector)) throw new ActionError("REFUSED");
    const info = controlInfoSchema.safeParse(await page.evaluate(inspectControl, { selector }));
    if (!info.success || !info.data.found) throw new ActionError("FAILED");
    const { tag, type, inButton } = info.data;
    if (tag === "button" || inButton || FORBIDDEN_TYPES.has(type)) throw new ActionError("REFUSED");
    return page.locator(selector);
  }

  /** Read-only. */
  readValue(selector: string): Promise<string> {
    return runTimed(() => this.page.locator(selector).inputValue(), this.cfg.fieldTimeoutMs);
  }

  fillText(selector: string, value: string): Promise<void> {
    return this.timed(async (page) => {
      await (await this.target(page, selector)).fill(value);
    });
  }

  selectOption(selector: string, option: string): Promise<void> {
    return this.timed(async (page) => {
      const l = await this.target(page, selector);
      await l.selectOption(option);
      if ((await l.inputValue()).trim() === "") throw new ActionError("NOT_STUCK");
    });
  }

  check(selector: string): Promise<void> {
    return this.timed(async (page) => {
      const l = await this.target(page, selector);
      await l.check();
      if (!(await l.isChecked())) throw new ActionError("NOT_STUCK");
    });
  }

  uploadResume(selector: string, file: FileUpload): Promise<void> {
    return this.timed(async (page) => {
      await (await this.target(page, selector)).setInputFiles(file);
    });
  }

  private async suggestions(page: PageLike, inputSelector: string): Promise<{ texts: string[]; same: boolean }> {
    const parsed = suggestionsSchema.safeParse(await page.evaluate(probeLocationSuggestions, { inputSelector }));
    if (!parsed.success) throw new ActionError("FAILED");
    return parsed.data;
  }

  /**
   * Types "City, State" with real key events, clicks the suggestion that starts with it, and requires the hidden
   * `selectedLocation` to be set afterwards.
   */
  pickLocation(selector: string, place: Place, hiddenSelector: string): Promise<void> {
    const query = locationQuery(place);
    return this.timed(async (page) => {
      const input = await this.target(page, selector);
      await input.click();
      for (const key of CLEAR_KEYS) await input.press(key);
      await input.pressSequentially(query, { delay: TYPE_DELAY_MS });
      // Click only a list that stayed the same DOM nodes for two polls in a row: the dropdown re-renders while it loads.
      const deadline = Date.now() + this.cfg.optionWaitMs;
      let steady = 0;
      let texts: string[] = [];
      for (let polls = 1; ; polls++) {
        const probe = await this.suggestions(page, selector);
        steady = probe.same && JSON.stringify(probe.texts) === JSON.stringify(texts) ? steady + 1 : 0;
        texts = probe.texts;
        const idx = steady >= 2 ? chooseLocation(texts, place) : null;
        if (idx !== null) {
          await (await this.target(page, `[data-applyos-loc="${idx}"]`)).click();
          if ((await page.locator(hiddenSelector).inputValue()).trim() === "") throw new ActionError("NOT_STUCK");
          return;
        }
        if (polls >= 3 && Date.now() >= deadline) break;
        await this.cfg.sleep(SUGGESTION_POLL_MS);
      }
      throw new ActionError("NO_OPTION", { optionsSeen: texts.length, optionsSample: texts.slice(0, 4).map((t) => t.slice(0, 40)) });
    }, this.cfg.fieldTimeoutMs + this.cfg.optionWaitMs + 4 * SUGGESTION_POLL_MS + TYPE_DELAY_MS * query.length);
  }
}
