import { RESUME_FILE_GROUP } from "../greenhouse/actions";
import { checkboxField, createFakeAshbyPage, entry, essay as textareaField, h, locationField, radioField, resumeField, textField, yesNoField, type FakeEl } from "../fake-ashby-page";
import { createFakeGreenhousePage, type FakeFieldSpec } from "../fake-greenhouse-page";
import { createFakeLeverPage, LOCATION, type LeverFieldSpec } from "../fake-lever-page";
import type { PageLike } from "../types";
import type { PracticeForm, PracticeQuestion } from "./types";

/** A practice form on its site's fake page, and a way to see what each question ended up holding. */
export interface PracticePage {
  page: PageLike;
  url: string;
  /** What question `i` holds now: option texts, or the text typed. Empty = blank. */
  held(i: number): string[];
}

/** Suggestions as a location service gives them: every place starting with the city typed. */
const suggest = (places: readonly string[]) => (typed: string): string[] => {
  const city = (typed.split(",")[0] ?? "").trim().toLowerCase();
  return city === "" ? [] : places.filter((p) => p.toLowerCase().startsWith(city));
};
const some = (v: string | undefined): string[] => (v ? [v] : []);

function greenhousePage(form: PracticeForm): PracticePage {
  const specs = form.questions.map((q, i): FakeFieldSpec => {
    const selector = q.label === "Resume/CV" ? "#resume" : `#question_${i}`;
    const base = { selector, label: `${q.label}${q.required ? "*" : ""}`, required: q.required, ...(q.help ? { help: q.help } : {}), ...(q.eeo ? { eeoSection: true } : {}) };
    const options = [...(q.options ?? [])];
    if (q.kind === "location") return { ...base, kind: "combobox", remoteMenu: (typed) => ({ texts: suggest(options)(typed), noOptions: typed !== "" && suggest(options)(typed).length === 0 }) };
    if (q.kind === "combobox") return { ...base, kind: "combobox", allOptions: options, fieldId: selector.slice(1) };
    if (q.kind === "checkboxes") return { ...base, kind: "checkboxes", options, optionSelectors: options.map((_, n) => `${selector}_${n}`) };
    if (q.kind === "file") return { ...base, kind: "file", ...(selector === "#resume" ? { fileGroup: RESUME_FILE_GROUP, removeButtons: 1 } : {}) };
    if (q.kind === "text" || q.kind === "textarea" || q.kind === "email" || q.kind === "tel" || q.kind === "url") return { ...base, kind: q.kind };
    throw new Error(`no ${q.kind} on Greenhouse`);
  });
  const url = "https://job-boards.greenhouse.io/practice/jobs/1";
  const fake = createFakeGreenhousePage(specs, { url });
  return {
    page: fake.page, url,
    held: (i) => {
      const s = specs[i]!;
      if (s.kind === "combobox") return some(fake.picked.get(s.selector));
      if (s.kind === "file") return some(fake.files.get(s.selector)?.name);
      if (s.kind === "checkboxes") return (s.options ?? []).filter((_, n) => fake.checked.has(s.optionSelectors![n]!));
      return some(fake.values.get(s.selector));
    },
  };
}

const LEVER_NAMES: Readonly<Record<string, string>> = {
  "Resume/CV": "resume", "Full name": "name", Email: "email", Phone: "phone", "Current location": "location", "Current company": "org",
  Gender: "eeo[gender]", Race: "eeo[race]", "Veteran status": "eeo[veteran]",
};

function leverPage(form: PracticeForm): PracticePage {
  const specs = form.questions.map((q, i): LeverFieldSpec => {
    const link = /^(\w+) URL$/.exec(q.label)?.[1] ?? (q.label === "Other website" ? "Other" : undefined);
    const name = LEVER_NAMES[q.label] ?? (link ? `urls[${link}]` : `cards[practice][field${i}]`);
    const tag = q.kind === "select" || q.kind === "textarea" ? q.kind : "input";
    const base = { selector: `${tag}[name="${name}"]`, name, label: `${q.label}${q.required ? "\u2731" : ""}`, required: q.required, ...(q.help ? { help: q.help } : {}) };
    const options = [...(q.options ?? [])];
    if (q.kind === "location") return { ...base, kind: "text" };
    if (q.kind === "select") return { ...base, kind: "select", options };
    if (q.kind === "radio" || q.kind === "checkboxes") {
      const optionSelectors = options.map((o) => `${base.selector}[value="${o.replace(/"/g, "'")}"]`);
      // Lever draws a single box as a list of one.
      return { ...base, selector: optionSelectors[0] ?? base.selector, kind: q.kind === "checkboxes" && options.length === 1 ? "checkbox" : q.kind, options, optionSelectors };
    }
    if (q.kind === "combobox" || q.kind === "yesno" || q.kind === "date") throw new Error(`no ${q.kind} on Lever`);
    return { ...base, kind: q.kind };
  });
  const places = form.questions.find((q) => q.kind === "location")?.options ?? [];
  const fake = createFakeLeverPage(specs, { suggestions: suggest(places), liveOptions: Object.fromEntries(specs.filter((s) => s.kind === "select").map((s) => [s.selector, s.options ?? []])) });
  return {
    page: fake.page, url: "https://jobs.lever.co/practice/00000000-0000-4000-8000-000000000000",
    held: (i) => {
      const s = specs[i]!;
      if (s.selector === LOCATION) return fake.hidden() === "" ? [] : some(fake.values.get(LOCATION));
      if (s.kind === "file") return some(fake.files.get(s.selector)?.name);
      if (s.optionSelectors) return (s.options ?? []).filter((_, n) => fake.checked.has(s.optionSelectors![n]!));
      if (s.kind === "checkbox") return fake.checked.has(s.selector) ? ["checked"] : [];
      return some(fake.values.get(s.selector));
    },
  };
}

function ashbyEntry(q: PracticeQuestion): FakeEl {
  const options = [...(q.options ?? [])];
  switch (q.kind) {
    case "file":
      return q.label === "Resume" ? resumeField() : entry(q.label, q.required, h("input", { type: "file" }));
    case "location":
      return locationField(q.label, q.required);
    case "combobox": {
      const e = locationField(q.label, q.required);
      e.querySelector("input")!.choices = options;
      return e;
    }
    case "radio":
      return radioField(q.label, options, q.required);
    case "checkboxes":
      return checkboxField(q.label, options, q.required);
    case "yesno":
      return yesNoField(q.label, q.required);
    case "textarea":
      return textareaField(q.label, q.required);
    case "date":
      return textField(q.label, q.required, { placeholder: "Pick date..." });
    case "email":
    case "tel":
    case "url":
    case "text":
      return textField(q.label, q.required, { type: q.kind });
    default:
      throw new Error(`no ${q.kind} on Ashby`);
  }
}

function ashbyPage(form: PracticeForm): PracticePage {
  const entries = form.questions.map((q) => {
    const e = ashbyEntry(q);
    if (q.help) e.append(h("p", { class: "ashby-application-form-question-description" }, q.help));
    return e;
  });
  // The optional survey is a block of its own under the form's questions; required self-ID questions sit among them.
  const inSurvey = (i: number) => form.questions[i]!.eeo === true && !form.questions[i]!.required;
  const survey = h("div", { class: "ashby-survey-form-container" }, ...entries.filter((_, i) => inSurvey(i)));
  const places = form.questions.find((q) => q.kind === "location")?.options ?? [];
  const fake = createFakeAshbyPage([...entries.filter((_, i) => !inSurvey(i)), survey], { suggestions: suggest(places) });
  return {
    page: fake.page, url: "https://jobs.ashbyhq.com/practice/00000000-0000-4000-8000-000000000000",
    held: (i) => fake.heldBy(entries[i]!),
  };
}

export function practicePage(form: PracticeForm): PracticePage {
  return form.site === "greenhouse" ? greenhousePage(form) : form.site === "lever" ? leverPage(form) : ashbyPage(form);
}
