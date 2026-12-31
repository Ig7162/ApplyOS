import { answerWords, bareQuestion, type FormFailure } from "@/domain/form-copy-lists";

/**
 * Test support, never used by the worker: makes the dead dropdowns of a saved form behave as a live run recorded them
 * (domain/form-copy-lists.ts). A search that was recorded gets its recorded answer; any other search is answered from
 * every option ever listed. An open list lies over the fields below it and closes only the way the recording says.
 */
export interface PlayedField {
  /** The question, without its mark, and which one of that name. */
  question: string;
  nth: number;
  /** null = covered before its list was ever opened: it opens, and holds nothing. */
  list: FormFailure["list"] | null;
  /** Its list was seen lying over another field, so leaving the box did not close it. */
  covers: boolean;
}

export interface PlayerWindow {
  __lists?: {
    /** How often each question's list was opened. */
    opened: Record<string, number>;
    /** The words `{1}`, `{2}` ... stand for, for the control at `selector`. */
    teach(selector: string, words: string[]): void;
  };
}

/** The fields of an expected.json as the player takes them. */
export function playedFields(failures: readonly FormFailure[]): PlayedField[] {
  const seen = new Map<string, number>();
  return failures.flatMap((f): PlayedField[] => {
    const question = bareQuestion(f.label);
    const nth = seen.get(question) ?? 0;
    seen.set(question, nth + 1);
    if (!f.list && !(f.covered && f.kind === "combobox")) return [];
    return [{ question, nth, list: f.list ?? null, covers: failures.some((o) => o.covered?.cause === "COVERED_MENU" && o.covered.by === f.label) }];
  });
}

/** For `teach`: the made-up candidate's words, counted as the recording counted the user's. */
export const teachWords = (spellings: readonly string[]): string[] => answerWords(spellings);

/** Runs inside the page: self-contained. Returns the questions it found no control for. */
export function playLists(arg: { fields: PlayedField[] }): string[] {
  const norm = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const w = window as unknown as PlayerWindow;
  const words = new Map<Element, string[]>();
  const opened: Record<string, number> = {};
  w.__lists = {
    opened,
    teach: (selector, list) => {
      const el = document.querySelector(selector);
      if (el) words.set(el, list);
    },
  };
  const questionOf = (el: Element): string => {
    const named = (el.getAttribute("aria-labelledby") || "").split(/\s+/).map((id) => (id ? document.getElementById(id)?.textContent : "") || "").join(" ");
    const own = (el as HTMLInputElement).labels?.[0]?.textContent || "";
    const field = el.closest('[data-automation-id^="formField"]')?.querySelector("label, legend")?.textContent || "";
    return norm(own || named || field || el.getAttribute("aria-label") || "").replace(/ required$/, "");
  };
  const controls = Array.from(document.querySelectorAll('input:not([type="hidden"]):not([type="radio"]):not([type="checkbox"]):not([type="file"]), [role="combobox"], [aria-haspopup="listbox"]'));
  const missing: string[] = [];
  let popup: { box: Element; node: HTMLElement } | null = null;
  const close = (): void => {
    popup?.node.remove();
    if (popup?.box.hasAttribute("aria-expanded")) popup.box.setAttribute("aria-expanded", "false");
    popup = null;
  };

  for (const field of arg.fields) {
    const box = controls.filter((c) => questionOf(c) === norm(field.question))[field.nth] as HTMLElement | undefined;
    if (!box) {
      missing.push(field.question);
      continue;
    }
    const holder = box.closest('[data-automation-id="multiSelectContainer"], [data-automation-id="multiselectInputContainer"]');
    const kind = holder ? "prompt" : box instanceof HTMLInputElement ? "combobox" : "button";
    const searches = field.list?.searches ?? [];
    const render = (text: string): string =>
      text.replace(/\{(\d+)(?::(\d+))?\}/g, (_, n: string, len?: string) => {
        const word = words.get(box)?.[Number(n) - 1] ?? "zz";
        const cut = len ? word.slice(0, Number(len)) : word;
        return cut.charAt(0).toUpperCase() + cut.slice(1);
      });
    /** null = the site never answers. */
    const answer = (query: string): string[] | null => {
      const asked = searches.find((s) => norm(render(s.typed)) === norm(query));
      if (asked) return asked.answer === "silent" ? null : asked.options.map(render);
      if (norm(query) === "") return field.list ? null : [];
      const all = [...new Set(searches.flatMap((s) => s.options.map(render)))];
      return all.filter((o) => norm(o).includes(norm(query)));
    };
    const byEnter = searches.some((s) => s.enter);
    const value = (): string => (box instanceof HTMLInputElement ? box.value : "");

    const choose = (text: string): void => {
      if (kind === "prompt") {
        const pills = holder?.parentElement?.querySelector('[data-automation-id="selectedItemList"]') ?? holder;
        const pill = document.createElement("li");
        pill.setAttribute("data-automation-id", "selectedItem");
        const words = document.createElement("p");
        words.setAttribute("data-automation-id", "promptOption");
        words.textContent = text;
        pill.appendChild(words);
        pills?.appendChild(pill);
        (box as HTMLInputElement).value = "";
      } else if (box instanceof HTMLInputElement) box.value = text;
      else box.textContent = text;
      close();
    };
    const open = (query: string): void => {
      close();
      opened[field.question] = (opened[field.question] ?? 0) + 1;
      const node = document.createElement("div");
      node.setAttribute("role", "listbox");
      node.id = box.getAttribute("aria-controls") || `${box.id || "list"}-played`;
      if (kind === "prompt") node.setAttribute("data-automation-id", "activeListContainer");
      else box.setAttribute("aria-controls", node.id);
      if (kind === "combobox") box.setAttribute("aria-expanded", "true");
      const at = (holder ?? box).getBoundingClientRect();
      node.style.cssText = `position:absolute;z-index:99;background:#fff;width:600px;min-height:300px;left:${at.left + scrollX}px;top:${at.bottom + scrollY}px`;
      const options = answer(query);
      for (const text of options ?? []) {
        const row = document.createElement("div");
        row.setAttribute("role", "option");
        row.textContent = text;
        if (kind === "prompt") row.setAttribute("data-automation-id", "promptOption");
        row.addEventListener("click", () => choose(text));
        node.appendChild(row);
      }
      if (options?.length === 0) {
        const notice = document.createElement("div");
        notice.className = "menu-notice--no-options";
        notice.textContent = kind === "prompt" ? "No Items." : "No options";
        node.appendChild(notice);
      }
      // Pressing an option does not leave the box.
      node.addEventListener("mousedown", (e) => e.preventDefault());
      document.body.appendChild(node);
      popup = { box, node };
    };

    // An id the list shares with a dead copy of itself would be found first.
    const old = document.getElementById(box.getAttribute("aria-controls") || "");
    if (old && old !== box && !old.contains(box)) old.remove();
    const closes = field.covers || field.list?.closed === "stayed" ? "click" : field.list?.closed;
    box.addEventListener("click", () => {
      if (kind === "button" && popup?.box === box) return close();
      if (popup?.box !== box) open(value());
    });
    box.addEventListener("input", () => {
      if (!byEnter) setTimeout(() => open(value()), 20);
    });
    box.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && closes !== "click") close();
      if (e.key !== "Enter" || kind !== "prompt") return;
      e.preventDefault();
      if (byEnter) setTimeout(() => open(value()), 60);
    });
    box.addEventListener("blur", () => {
      if (closes === undefined || closes === "blur") setTimeout(() => popup?.box === box && close(), 0);
    });
  }
  document.addEventListener("click", (e) => {
    if (popup && e.target instanceof Node && !popup.node.contains(e.target) && e.target !== popup.box) close();
  });
  return missing;
}
