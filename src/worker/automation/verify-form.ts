import type { Verification } from "@/domain/auto-submit-gate";
import { buildVerifyFields, buildVerifyMessages, fitsVerification, parseVerdict } from "@/domain/verify-form";
import type { RecheckField } from "@/domain/fill-recheck";
import type { FillReportEntry } from "@/domain/fill-report";
import type { AiSession } from "../ai/session";

const VERIFY_MAX_TOKENS = 1500;

/**
 * One model call (fast provider, the usual fallbacks and caps) asking whether the filled answers are right. No model, a
 * failure, a timeout or an unreadable reply all mean "unavailable". Prompts and replies are never logged.
 */
export async function verifyForm(
  ai: AiSession | undefined,
  entries: readonly FillReportEntry[],
  page: readonly RecheckField[],
  signal: AbortSignal,
): Promise<Verification> {
  if (!ai) return { status: "unavailable" };
  const fields = buildVerifyFields(entries, page);
  if (fields.length === 0 || !fitsVerification(fields)) return { status: "unavailable" };
  try {
    const res = await ai.ask("FAST", buildVerifyMessages(ai.context, fields), VERIFY_MAX_TOKENS, signal);
    const verdict = res.ok ? parseVerdict(res.text, fields) : null;
    if (!verdict) return { status: "unavailable" };
    return verdict.ok ? { status: "passed" } : { status: "failed", labels: verdict.labels };
  } catch {
    signal.throwIfAborted();
    return { status: "unavailable" };
  }
}
