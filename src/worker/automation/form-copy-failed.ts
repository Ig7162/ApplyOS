import { isFailureOutcome, isSnapshotSensitive, scrubber, type KnownValues } from "@/domain/failure-snapshot";
import { atsOfHost, formCopyFields, hostFamily, type FormCopyField } from "@/domain/form-copy";
import { failedFieldsPage, formFailureSchema, hideList, MAX_FORM_FAILURES, type FormFailure } from "@/domain/form-copy-lists";
import { normalizeLabel } from "@/domain/form-field-mapping";
import { isHomeAddressLabel, isPostalCodeLabel } from "@/domain/home-address";
import type { FormCopyRow } from "@/db/form-copies";
import { copyFormPage, signatureOf } from "../xray/form-copy";
import type { AutomationLog, FailedField, PageLike } from "./types";

/**
 * Turns a form a live run could not finish into one the tests can replay (real-forms.browser.test.ts). The page is
 * copied BEFORE anything is written, and only when it holds no answer yet, so a copy is blank by the same rules as one
 * from a look-only visit; it is kept only if a field on it then fails. Otherwise a page of the failed questions alone is
 * made. Read-only, no screenshot, and it never throws: a run goes on without it.
 */
export interface FailedForms {
  /** The page's fields as first read, before anything is written. */
  seen(fields: readonly (FormCopyField & { filled?: boolean | undefined })[]): Promise<void>;
  failed(field: FailedField): Promise<void>;
}

/** Lists that can say where the user lives, also when nobody searched them. */
const tellsHome = (label: string): boolean =>
  isPostalCodeLabel(label) || isHomeAddressLabel(label) || /\b(city|location|address|county|state|province|region|country|town)\b/.test(normalizeLabel(label));

export function createFailedForms(deps: {
  page: PageLike;
  known: KnownValues;
  save: (row: FormCopyRow) => Promise<void>;
  log: AutomationLog;
}): FailedForms {
  const scrub = scrubber(deps.known);
  let fields: FormCopyField[] = [];
  let html: string | null = null;
  let failures: FormFailure[] = [];

  const safely = async (work: () => Promise<void>): Promise<void> => {
    try {
      await work();
    } catch (e) {
      // The name only: a message can quote the page.
      deps.log("failed_form.not_kept", { errName: e instanceof Error ? e.name : "unknown" });
    }
  };

  return {
    seen: (read) =>
      safely(async () => {
        failures = [];
        html = null;
        fields = formCopyFields(read.map((f) => ({ ...f, label: scrub(f.label, 2000) })));
        if (read.length === 0 || read.some((f) => f.filled === true)) return;
        const copy = await copyFormPage(deps.page, deps.known);
        html = copy && !/type="password"/i.test(copy.html) ? copy.html : null;
      }),
    failed: (field) =>
      safely(async () => {
        if (failures.length >= MAX_FORM_FAILURES || !isFailureOutcome(field.outcome) || isSnapshotSensitive(field.label)) return;
        const label = scrub(field.label, 2000);
        if (failures.some((f) => f.label === label && f.kind === field.kind)) return;
        const url = deps.page.url();
        const host = URL.canParse(url) ? new URL(url).hostname.toLowerCase() : "";
        if (!host) return;
        const own = field.list && {
          ...field.list,
          searches: field.list.searches.map((s) => ({ ...s, options: s.options.map((o) => scrub(o, 120, true)) })),
        };
        const lists = failures.filter((f) => f.list);
        const above = lists.findLast((f) => f.list?.closed === "stayed") ?? lists.at(-1);
        failures.push(
          formFailureSchema.parse({
            label, kind: field.kind.slice(0, 40), required: field.required === true, outcome: field.outcome.slice(0, 60),
            ...(field.widget ? { widget: field.widget } : {}),
            ...(own ? { list: tellsHome(field.label) ? hideList(own) : own } : {}),
            ...(field.cause?.startsWith("COVERED_") ? { covered: { cause: field.cause, by: field.cause === "COVERED_MENU" ? (above?.label ?? null) : null } } : {}),
          }),
        );
        const ats = atsOfHost(host);
        // A field added since (a second school), or a page that held answers: the failed questions alone.
        const whole = html !== null && failures.every((f) => fields.some((x) => x.label === f.label));
        const kept = whole ? fields : formCopyFields(failures);
        await deps.save({
          ats, host, hostFamily: hostFamily(host), failures,
          signature: signatureOf(whole ? fields : [...fields, { label: "failed fields only", kind: "", required: false }]),
          fields: kept, html: whole && html !== null ? html : failedFieldsPage(failures, ats === "workday"),
        });
        // Counts only.
        deps.log("failed_form.kept", { ats, failures: failures.length, whole });
      }),
  };
}
