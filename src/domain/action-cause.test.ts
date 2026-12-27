import { describe, expect, it } from "vitest";
import { actionCause } from "./action-cause";

const log = (line: string) => `locator.click: Timeout 15000ms exceeded.\nCall log:\n  - waiting for locator('[data-applyos-aid="g3"]')\n  - waiting for element to be visible, enabled and stable\n  - ${line}\n  - retrying click action`;

describe("actionCause", () => {
  it.each([
    [log('<div id="onetrust-banner-sdk" class="otFlat bottom">…</div> intercepts pointer events'), "COVERED_COOKIE"],
    [log('<p>Jane Private</p> from <div class="modal in" id="forceUploadResumeModal">…</div> subtree intercepts pointer events'), "COVERED_DIALOG"],
    [log('<div class="backdrop">…</div> intercepts pointer events'), "COVERED_BACKDROP"],
    [log('<ul role="listbox">…</ul> intercepts pointer events'), "COVERED_MENU"],
    [log('<div class="bar">…</div> intercepts pointer events'), "COVERED_OTHER"],
    [log("element is not visible"), "NOT_VISIBLE"],
    [log("element was detached from the DOM, retrying"), "DETACHED"],
    [log("element is visible, enabled and stable"), "TIMEOUT"],
    ["locator.fill: Error: strict mode violation: resolved to 2 elements", "STRICT"],
    ["Something with a value 12 Quimby Lane", "OTHER"],
  ])("%#", (message, code) => expect(actionCause(message)).toBe(code));
});
