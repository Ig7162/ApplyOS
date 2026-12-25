import { describe, expect, it, vi } from "vitest";
import { fetchGreenhouseQuestions, greenhouseRef, parseGreenhouseQuestions } from "./greenhouse-questions";

/** The public job board API's shape, with every section it publishes. */
const BODY = {
  id: 4000000,
  title: "Software Engineer",
  questions: [
    { label: "First Name", required: true, fields: [{ name: "first_name", type: "input_text", values: [] }] },
    { label: "Resume/CV", required: true, fields: [{ name: "resume", type: "input_file", values: [] }, { name: "resume_text", type: "textarea", values: [] }] },
    { label: "Will you require sponsorship?", required: true, fields: [{ name: "question_1", type: "multi_value_single_select", values: [{ label: "Yes", value: 1 }, { label: "No", value: 0 }] }] },
    { label: "Which languages do you use?", required: false, fields: [{ name: "question_2[]", type: "multi_value_multi_select", values: [{ label: "Go", value: 3 }] }] },
    { label: "Why us?", required: null, fields: [{ name: "question_3", type: "textarea" }] },
    { label: "broken" },
  ],
  location_questions: [{ label: "Location", required: true, fields: [{ name: "location", type: "input_text" }, { name: "latitude", type: "input_hidden" }] }],
  compliance: [{ type: "eeoc", questions: [{ label: "DisabilityStatus", required: false, fields: [{ name: "disability_status", type: "multi_value_single_select", values: [{ label: "I do not want to answer", value: "3" }] }] }] }],
  demographic_questions: { header: "x", questions: [{ id: 1, label: "How do you identify?", required: false, type: "multi_value_multi_select", answer_options: [{ id: 2, label: "Prefer not to say" }] }] },
};

describe("Greenhouse published questions", () => {
  it("reads every section, one question each", () => {
    const out = parseGreenhouseQuestions(BODY)!;
    expect(out.map((q) => [q.label, q.kind, q.required, q.eeo === true])).toEqual([
      ["First Name", "text", true, false],
      ["Resume/CV", "file", true, false],
      ["Will you require sponsorship?", "combobox", true, false],
      ["Which languages do you use?", "checkboxes", false, false],
      ["Why us?", "textarea", false, false],
      ["Location", "text", true, false],
      ["DisabilityStatus", "combobox", false, true],
      ["How do you identify?", "checkboxes", false, true],
    ]);
    expect(out[2]!.options).toEqual(["Yes", "No"]);
    expect(parseGreenhouseQuestions({ jobs: [] })).toBeNull();
  });

  it("knows the board and job from the link, or from a company page with a known board", () => {
    expect(greenhouseRef("https://job-boards.greenhouse.io/acme/jobs/123")).toEqual({ board: "acme", jobId: "123" });
    expect(greenhouseRef("https://boards.greenhouse.io/embed/job_app?for=acme&token=9")).toEqual({ board: "acme", jobId: "9" });
    expect(greenhouseRef("https://acme.example.com/careers?gh_jid=5", { board: "acme" })).toEqual({ board: "acme", jobId: "5" });
    expect(greenhouseRef("https://acme.example.com/careers?gh_jid=5")).toBeNull();
    expect(greenhouseRef("https://job-boards.greenhouse.io/../jobs/1")).toBeNull();
  });

  it("calls only the fixed host without redirects, and gives null on any trouble", async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify(BODY)));
    expect(await fetchGreenhouseQuestions({ board: "acme", jobId: "1" }, fetchImpl as never)).toHaveLength(8);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://boards-api.greenhouse.io/v1/boards/acme/jobs/1?questions=true");
    expect(init.redirect).toBe("error");
    expect(await fetchGreenhouseQuestions({ board: "acme", jobId: "1" }, (async () => new Response("no", { status: 404 })) as never)).toBeNull();
    expect(await fetchGreenhouseQuestions({ board: "a/b", jobId: "1" }, fetchImpl as never)).toBeNull();
  });
});
