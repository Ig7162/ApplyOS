import type { Demo } from "@/db/demo-mode";
import type { AtsReport } from "@/domain/ats-mirror";
import { DEMO } from "@/domain/demo-mask";

/** The parsed file as demo mode shows it. Highlights are positions in a line, so a changed line loses them. */
export function demoAtsReport(demo: Demo, report: AtsReport): AtsReport {
  const { masker } = demo;
  if (!masker) return report;
  const { contact } = report;
  return {
    ...masker.deep(report),
    lines: report.lines.map((line) => {
      const text = masker.text(line.text);
      return text === line.text ? line : { ...line, text, marks: [] };
    }),
    contact: {
      name: contact.name ? DEMO.name : null,
      email: contact.email ? DEMO.email : null,
      phone: contact.phone ? DEMO.phone : null,
      links: contact.links.length > 0 ? [DEMO.linkedin, DEMO.github] : [],
    },
  };
}
