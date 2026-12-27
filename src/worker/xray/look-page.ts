/**
 * What a look-only visit is given instead of the page. It can navigate (GET), read, and press ONE kind of thing: the
 * controls that are allowed before anything is filled (the page's own Apply / Start, an application tab, a cookie
 * banner's Reject / Close, and the close button of a pop-up over the page that asks for nothing). There is no way to type, upload, select, tick, press a key or send a form through it.
 */
import { readFieldHelp } from "../automation/field-help";
import { readBlockText } from "../automation/site-blocked";
import { captureFormCopy } from "./form-copy-page";
import { classifyClick, isSubmitControl, type ClickContext, type ClickKind } from "../automation/generic/clicks";
import { installDom, readShadowText } from "../automation/generic/dom";
import { captureWindowOpen, readWindowOpen, scanPage, type PageControl } from "../automation/generic/scan";
import { enumerateAshbyFields } from "../automation/ashby/enumerate";
import { enumerateFormFields, visibleChallenge } from "../automation/greenhouse/enumerate";
import { enumerateLeverFields } from "../automation/lever/enumerate";
import { installNameShim } from "../automation/greenhouse-filler";
import type { LocatorLike, PageLike } from "../automation/types";

export class LookOnlyError extends Error {
  constructor(what: string) {
    super(`not allowed while only looking: ${what}`);
    this.name = "LookOnlyError";
  }
}

/** The only functions that may run in the page: each one reads (and at most marks elements with data-applyos-*). */
const READERS: ReadonlySet<unknown> = new Set<unknown>([
  installNameShim, installDom, readShadowText, scanPage, captureWindowOpen, readWindowOpen, readBlockText,
  enumerateFormFields, visibleChallenge, enumerateAshbyFields, enumerateLeverFields, readFieldHelp,
  captureFormCopy,
]);

const ALLOWED_CLICKS: ReadonlySet<ClickKind> = new Set<ClickKind>(["dismiss", "apply", "apply_menu", "apply_manually", "tab", "cookie_reject"]);

const refuse = (what: string) => async (): Promise<never> => {
  throw new LookOnlyError(what);
};

function readOnlyLocator(real: LocatorLike): LocatorLike {
  return Object.freeze({
    count: () => real.count(),
    inputValue: () => real.inputValue(),
    isChecked: () => real.isChecked(),
    allTextContents: () => real.allTextContents(),
    getAttribute: (name: string) => real.getAttribute(name),
    nth: (i: number) => readOnlyLocator(real.nth(i)),
    locator: (selector: string) => readOnlyLocator(real.locator(selector)),
    fill: refuse("fill"),
    click: refuse("click"),
    press: refuse("press"),
    pressSequentially: refuse("type"),
    selectOption: refuse("select"),
    check: refuse("check"),
    setInputFiles: refuse("upload"),
  });
}

export interface LookOnly {
  page: PageLike;
  /** Presses a control if, and only if, it is one of the ways into a form. False = left alone. */
  press(control: PageControl, context: ClickContext): Promise<boolean>;
}

export function lookOnly(real: PageLike): LookOnly {
  const page: PageLike = Object.freeze({
    url: () => real.url(),
    ...(real.frames ? { frames: () => real.frames!() } : {}),
    goto: (url: string, options?: Parameters<PageLike["goto"]>[1]) => {
      if (!/^https?:\/\//i.test(url)) return Promise.reject(new LookOnlyError("that address"));
      return real.goto(url, options);
    },
    content: () => real.content(),
    locator: (selector: string) => readOnlyLocator(real.locator(selector)),
    waitForLoadState: (state?: Parameters<PageLike["waitForLoadState"]>[0]) => real.waitForLoadState(state),
    evaluate: <A, R>(fn: (arg: A) => R, arg: A): Promise<R> => {
      if (!READERS.has(fn)) return Promise.reject(new LookOnlyError("that script"));
      return real.evaluate(fn, arg);
    },
  });
  return Object.freeze({
    page,
    async press(control: PageControl, context: ClickContext) {
      const kind = classifyClick(control, { ...context, returning: undefined, resumeMethod: false, workdayAccount: false });
      if (!kind || !ALLOWED_CLICKS.has(kind) || isSubmitControl(control)) return false;
      if (!/^\[data-applyos-aid="[\w-]+"\]$/.test(control.selector)) return false;
      await real.locator(control.selector).click();
      return true;
    },
  });
}
