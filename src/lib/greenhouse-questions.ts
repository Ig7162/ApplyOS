/**
 * Greenhouse's published questions of one job (the public job board API), for the X-ray. One fixed host, validated
 * board and job id, no redirects, size and time limited, every question validated on its own. Nothing here logs the body.
 */
import { z } from "zod";
import { cleanQuestion, type XrayQuestion } from "@/domain/xray";
import { readLimited, type FetchLike } from "./ats-fetchers";

const HOSTS = new Set(["job-boards.greenhouse.io", "boards.greenhouse.io", "job-boards.eu.greenhouse.io", "boards.eu.greenhouse.io"]);
const SLUG = /^[a-z0-9_-]{1,100}$/i;
const JOB_ID = /^\d{1,20}$/;
const MAX_BYTES = 2 * 1024 * 1024;
const TIMEOUT_MS = 15_000;

export interface GreenhouseRef {
  board: string;
  jobId: string;
}

/** The board and job a link points at. `hint` is the board known from the shared job lists (company career pages). */
export function greenhouseRef(url: string, hint?: { board: string }): GreenhouseRef | null {
  if (!URL.canParse(url)) return null;
  const u = new URL(url);
  if (u.protocol !== "https:") return null;
  const ref = (board: string | null | undefined, jobId: string | null | undefined): GreenhouseRef | null =>
    board && jobId && SLUG.test(board) && JOB_ID.test(jobId) ? { board, jobId } : null;
  if (HOSTS.has(u.hostname.toLowerCase())) {
    const parts = u.pathname.split("/").filter(Boolean);
    if (parts[0] === "embed") return ref(u.searchParams.get("for"), u.searchParams.get("token") ?? u.searchParams.get("gh_jid"));
    return parts[1] === "jobs" ? ref(parts[0], parts[2]) : null;
  }
  return ref(hint?.board, u.searchParams.get("gh_jid"));
}

const fieldSchema = z.object({
  type: z.string().max(60),
  values: z.array(z.object({ label: z.union([z.string(), z.number()]) })).nullish(),
});
const questionSchema = z.object({
  label: z.string(),
  required: z.boolean().nullish(),
  /** HTML. */
  description: z.string().max(20_000).nullish(),
  fields: z.array(fieldSchema).min(1),
});
const demographicSchema = z.object({
  label: z.string(),
  required: z.boolean().nullish(),
  type: z.string().max(60).nullish(),
  answer_options: z.array(z.object({ label: z.string() })).nullish(),
});
const responseSchema = z.object({
  questions: z.array(z.unknown()),
  location_questions: z.array(z.unknown()).nullish(),
  compliance: z.array(z.object({ questions: z.array(z.unknown()).nullish() })).nullish(),
  demographic_questions: z.object({ questions: z.array(z.unknown()).nullish() }).nullish(),
});

const optionsOf = (f: z.infer<typeof fieldSchema>) => (f.values ?? []).map((v) => String(v.label));

const ENTITIES: Readonly<Record<string, string>> = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'", "&nbsp;": " " };
const decode = (s: string): string => s.replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (m) => ENTITIES[m] ?? m);
/** The description as text. The API sends HTML, sometimes entity-encoded as a whole. */
const plain = (html: string): string => decode(decode(html).replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();

function fromQuestion(raw: unknown, eeo: boolean): XrayQuestion | null {
  const q = questionSchema.safeParse(raw);
  if (!q.success) return null;
  // A resume or cover letter offers a file and a text box: the file is what gets used.
  const field = q.data.fields.find((f) => f.type === "input_file") ?? q.data.fields.find((f) => f.type !== "input_hidden");
  if (!field) return null;
  const kind =
    field.type === "input_file" ? "file"
    : field.type === "textarea" ? "textarea"
    : field.type === "multi_value_single_select" ? "combobox"
    : field.type === "multi_value_multi_select" ? "checkboxes"
    : field.type === "input_text" ? "text"
    : "unknown";
  return cleanQuestion({
    label: q.data.label, kind, required: q.data.required === true, options: optionsOf(field),
    multi: kind === "checkboxes", eeo, page: 1, seen: "now",
    ...(q.data.description ? { help: plain(q.data.description) } : {}),
  });
}

/** Null = not the shape the board API publishes. */
export function parseGreenhouseQuestions(json: unknown): XrayQuestion[] | null {
  const body = responseSchema.safeParse(json);
  if (!body.success) return null;
  const d = body.data;
  const out = [
    ...d.questions.map((q) => fromQuestion(q, false)),
    ...(d.location_questions ?? []).map((q) => fromQuestion(q, false)),
    ...(d.compliance ?? []).flatMap((c) => (c.questions ?? []).map((q) => fromQuestion(q, true))),
    ...(d.demographic_questions?.questions ?? []).map((raw) => {
      const q = demographicSchema.safeParse(raw);
      if (!q.success) return null;
      return cleanQuestion({
        label: q.data.label, kind: q.data.type?.includes("multi_select") ? "checkboxes" : "combobox",
        required: q.data.required === true, options: (q.data.answer_options ?? []).map((o) => o.label), eeo: true, page: 1, seen: "now",
      });
    }),
  ];
  return out.filter((q): q is XrayQuestion => q !== null);
}

/** Null = not published, unreachable or unreadable: the caller looks at the page instead. */
export async function fetchGreenhouseQuestions(ref: GreenhouseRef, fetchImpl: FetchLike, signal?: AbortSignal): Promise<XrayQuestion[] | null> {
  if (!SLUG.test(ref.board) || !JOB_ID.test(ref.jobId)) return null;
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  try {
    const res = await fetchImpl(`https://boards-api.greenhouse.io/v1/boards/${ref.board}/jobs/${ref.jobId}?questions=true`, {
      redirect: "error",
      headers: { accept: "application/json", "user-agent": "ApplyOS-form-reader" },
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (!res.ok) return null;
    const questions = parseGreenhouseQuestions(JSON.parse(await readLimited(res, MAX_BYTES)) as unknown);
    return questions && questions.length > 0 ? questions : null;
  } catch {
    return null;
  }
}
