import type { TabItem } from "@/components/ui/tab-state";

/** Resume and Projects live under Experience now; the aliases keep older `?tab=` links working. */
export const PROFILE_TABS: readonly TabItem[] = [
  { id: "basics", label: "Basics" },
  { id: "experience", label: "Experience", aliases: ["resume", "projects"] },
  { id: "answers", label: "Answers" },
  { id: "automation", label: "Automation" },
];

/** The tab holding the field a server error names (`basics.email`, `work.0.startDate`, `common.pronouns`, ...). */
export function errorTab(key: string): "basics" | "experience" | "answers" {
  if (key.startsWith("basics.")) return "basics";
  if (key.startsWith("work.") || key.startsWith("education.") || key.startsWith("skills.")) return "experience";
  return "answers";
}
