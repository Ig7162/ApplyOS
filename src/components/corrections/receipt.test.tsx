import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { reportEntry } from "@/domain/fill-report";
import { AnswerText, SourceLine } from "./receipt";

const row = (source: "eeo" | "profile", value?: string) =>
  reportEntry({ label: source === "eeo" ? "Gender" : "Website", kind: "select", required: true, outcome: "FILLED", source, value });

const shown = (e: ReturnType<typeof row>) => renderToStaticMarkup(<><AnswerText entry={e} /><SourceLine entry={e} /></>);

describe("a row whose answer was not kept", () => {
  it("shows only the source line for self-ID", () => {
    const html = shown(row("eeo", "Female"));
    expect(html).toContain("Your voluntary self-ID answers, not shown here");
    expect(html).not.toContain("Not saved");
    expect(html).not.toContain("Female");
  });

  it("still says so for any other answer", () => {
    expect(shown(row("profile"))).toContain("Not saved. Read it in the live view.");
  });
});
