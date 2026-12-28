import { describe, expect, it } from "vitest";
import { inspectTarget } from "../generic/actions";
import type { LocatorLike, PageLike } from "../types";
import { WorkdayActor } from "./actor";
import { blurActive, enterRunsSearchOnly, inspectWidget, listWidgetOptions, readDatePart, widgetState } from "./probe";

/** The widget handlers against a fake DOM, so they are covered where no Chrome is installed (flow.test.ts has the real one). */
const HOST = "https://acme.wd5.myworkdayjobs.com/en-US/External/job/x";

function fake(setup: { widget: "dropdown" | "prompt" | "date"; options?: string[]; needsEnter?: boolean; enterSafe?: boolean; slowPolls?: number; sticky?: boolean }, optionWaitMs = 20) {
  const actions: string[] = [];
  let button = "Select One";
  let query = "";
  let searched = !setup.needsEnter;
  /** Reads of the list, after Enter, that still show the one from before the search. */
  let waiting = 0;
  let open = false;
  const pills: string[] = [];
  const values: Record<string, string> = {};
  let listed: string[] = [];
  const locator = (selector: string): LocatorLike => {
    const option = /data-applyos-opt="(\d+)"/.exec(selector);
    return {
      click: async () => {
        open = true;
        if (!option) return void actions.push(`click ${selector}`);
        const text = listed[Number(option[1])]!;
        actions.push(`pick ${text}`);
        if (setup.widget === "dropdown") button = text;
        else pills.push(text);
      },
      press: async (key) => {
        actions.push(`press ${key}`);
        if (key === "Enter") {
          searched = true;
          waiting = setup.slowPolls ?? 0;
        }
        if (key === "Escape") open = false;
        if (key === "Backspace") {
          query = "";
          if (setup.slowPolls !== undefined) searched = false;
        }
      },
      pressSequentially: async (v) => {
        // Workday's list changes only once the server has answered this search.
        if (setup.slowPolls !== undefined) searched = false;
        query = v;
        values[selector] = v;
      },
      inputValue: async () => values[selector] ?? "",
      count: async () => 1,
      fill: async () => undefined,
      isChecked: async () => false,
      selectOption: async () => undefined,
      check: async () => undefined,
      setInputFiles: async () => undefined,
      nth: () => locator(selector),
      allTextContents: async () => [],
      getAttribute: async () => null,
      locator,
    };
  };
  const page: PageLike = {
    url: () => HOST,
    goto: async () => undefined,
    content: async () => "",
    waitForLoadState: async () => undefined,
    locator,
    evaluate: (async (fn: unknown, arg?: { selector: string }) => {
      if (fn === readDatePart) return { value: values[arg?.selector ?? ""] ?? "", valuenow: "", valuetext: "", display: "" };
      if (fn === inspectWidget) return { widget: setup.widget, ...(setup.widget === "date" ? { month: "month", day: null, year: "year" } : {}) };
      if (fn === listWidgetOptions) {
        const all = setup.options ?? [];
        if (setup.sticky !== undefined && !open) listed = [];
        else if (setup.slowPolls !== undefined && (!searched || waiting-- > 0)) listed = all.slice(0, 2);
        else listed = setup.widget === "dropdown" ? all : searched ? all.filter((o) => o.toLowerCase().includes(query.toLowerCase())) : [];
        return { texts: listed, noItems: listed.length === 0 && (setup.sticky === undefined || open) };
      }
      if (fn === widgetState) return { text: button, pills, query };
      if (fn === enterRunsSearchOnly) return setup.enterSafe !== false;
      if (fn === blurActive && setup.sticky === false) open = false;
      if (fn === blurActive || fn === inspectTarget) return undefined;
      return undefined;
    }) as PageLike["evaluate"],
  };
  return { actions, actor: new WorkdayActor(page, { fieldTimeoutMs: 1000, optionWaitMs, sleep: async () => undefined }), state: () => ({ button, pills, values }) };
}

describe("Workday widgets", () => {
  it("picks a dropdown option and verifies the button, or picks nothing", async () => {
    const f = fake({ widget: "dropdown", options: ["Home", "Mobile"] });
    await f.actor.pickComboboxOption("b", "Mobile", []);
    expect(f.state().button).toBe("Mobile");
    await expect(f.actor.pickComboboxOption("b", "Fax", [])).rejects.toMatchObject({ code: "NO_OPTION" });
    expect(f.actions.filter((a) => a.startsWith("pick"))).toEqual(["pick Mobile"]);
  });

  it("searches a prompt with Enter only where it cannot submit", async () => {
    const safe = fake({ widget: "prompt", options: ["University of North Carolina Wilmington"], needsEnter: true });
    await safe.actor.pickComboboxOption("i", "University of North Carolina Wilmington", []);
    expect(safe.state().pills).toEqual(["University of North Carolina Wilmington"]);
    expect(safe.actions).toContain("press Enter");
    const unsafe = fake({ widget: "prompt", options: ["LinkedIn"], needsEnter: true, enterSafe: false });
    await expect(unsafe.actor.pickComboboxOption("i", "LinkedIn", [])).rejects.toMatchObject({ code: "NO_OPTION" });
    expect(unsafe.actions).not.toContain("press Enter");
  });

  it("waits for the server's answer instead of reading the list from before the search", async () => {
    const options = ["Aalto University", "Abilene Christian University", "University of North Carolina - Charlotte", "University of North Carolina - Wilmington"];
    const f = fake({ widget: "prompt", options, needsEnter: true, slowPolls: 5 }, 2000);
    await f.actor.pickComboboxOption("i", "University of North Carolina Wilmington", []);
    expect(f.state().pills).toEqual(["University of North Carolina - Wilmington"]);
  });

  it("closes a list that stayed open, so the degree under the school can be reached", async () => {
    const stuck = fake({ widget: "prompt", options: ["Duke University"], sticky: true });
    await expect(stuck.actor.pickComboboxOption("i", "UNC Wilmington", [])).rejects.toMatchObject({ code: "NO_OPTION" });
    expect(stuck.actions.at(-1)).toBe("press Escape");
    const closes = fake({ widget: "prompt", options: ["Duke University"], sticky: false });
    await expect(closes.actor.pickComboboxOption("i", "UNC Wilmington", [])).rejects.toMatchObject({ code: "NO_OPTION" });
    expect(closes.actions).not.toContain("press Escape");
  });

  it("fills a month and year, and refuses a value without them", async () => {
    const f = fake({ widget: "date" });
    await f.actor.fillText("d", "2026-06", "text");
    expect(f.state().values).toEqual({ month: "06", year: "2026" });
    await expect(f.actor.fillText("d", "2026", "text")).rejects.toMatchObject({ code: "REFUSED" });
  });
});
