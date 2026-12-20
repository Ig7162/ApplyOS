import { chooseComboboxOption } from "@/domain/form-field-mapping";
import type { FileUpload, LocatorLike, PageLike } from "../types";
import { APPLY_SELECTOR } from "./enumerate";

/**
 * The ONLY code that touches the page's controls. Everything the Greenhouse adapter is allowed to do is a method here:
 * fill, selectOption, check, setInputFiles, clicking a react-select option (role=option), and clicking the page's
 * own "Apply" anchor/button. There is no generic click and no key press, so nothing can reach a submit control.
 * Every action runs under a timeout and throws ActionError (never including values) so one bad field becomes a
 * human handoff instead of a crashed run.
 */

export class ActionError extends Error {
  constructor(readonly code: "REFUSED" | "TIMEOUT" | "FAILED" | "NO_OPTION" | "NOT_STUCK") {
    super(`field action failed: ${code}`);
  }
}

const SUBMIT_LIKE = /submit|send (my )?application|finish application/i;
export const OPTION_SELECTOR = '[role="option"]';

export interface ActorConfig {
  fieldTimeoutMs: number;
  optionWaitMs: number;
  sleep: (ms: number) => Promise<void>;
}

export class GuardedActor {
  constructor(
    private readonly page: PageLike,
    private readonly cfg: ActorConfig,
  ) {}

  private async timed<T>(work: () => Promise<T>): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new ActionError("TIMEOUT")), this.cfg.fieldTimeoutMs);
    });
    try {
      return await Promise.race([work(), timeout]);
    } catch (e) {
      if (e instanceof ActionError) throw e;
      throw new ActionError("FAILED"); // Playwright messages can quote selectors; never forward them
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private loc(selector: string): LocatorLike {
    if (SUBMIT_LIKE.test(selector)) throw new ActionError("REFUSED");
    return this.page.locator(selector);
  }

  /** Types into a text-like field and checks the value stuck. */
  fillText(selector: string, value: string, kind: "text" | "textarea" | "email" | "tel" | "url"): Promise<void> {
    return this.timed(async () => {
      const l = this.loc(selector);
      await l.fill(value);
      const got = await l.inputValue();
      const stuck =
        kind === "tel" ? got.trim() !== "" : kind === "email" ? got.trim().toLowerCase() === value.trim().toLowerCase() : got.trim() === value.trim();
      if (!stuck) throw new ActionError("NOT_STUCK");
    });
  }

  selectNative(selector: string, option: string): Promise<void> {
    return this.timed(async () => {
      const l = this.loc(selector);
      await l.selectOption(option);
      if ((await l.inputValue()).trim() === "") throw new ActionError("NOT_STUCK");
    });
  }

  checkRadio(optionSelector: string): Promise<void> {
    return this.timed(async () => {
      const l = this.loc(optionSelector);
      await l.check();
      if (!(await l.isChecked())) throw new ActionError("NOT_STUCK");
    });
  }

  uploadResume(selector: string, file: FileUpload): Promise<void> {
    return this.timed(async () => {
      await this.loc(selector).setInputFiles(file);
    });
  }

  /** Types into a react-select input, then clicks the one matching role=option. */
  pickComboboxOption(selector: string, wanted: string, hints: string[]): Promise<void> {
    return this.timed(async () => {
      const input = this.loc(selector);
      await input.fill(wanted);
      const options = this.page.locator(OPTION_SELECTOR);
      let texts: string[] = [];
      const deadline = Date.now() + this.cfg.optionWaitMs;
      for (;;) {
        texts = (await options.allTextContents()).map((t) => t.replace(/\s+/g, " ").trim());
        if (texts.length > 0 || Date.now() >= deadline) break;
        await this.cfg.sleep(150);
      }
      const idx = chooseComboboxOption(texts, wanted, hints);
      if (idx === null || SUBMIT_LIKE.test(texts[idx] ?? "")) {
        await input.fill(""); // leave the search box empty so nothing half-typed remains
        throw new ActionError("NO_OPTION");
      }
      await options.nth(idx).click();
    });
  }

  /** Clicks the page's own "Apply" control, which tagApplyControl() only tags when its text is exactly Apply / Apply for this job. */
  clickApply(): Promise<void> {
    return this.timed(async () => {
      await this.page.locator(APPLY_SELECTOR).click();
    });
  }
}
