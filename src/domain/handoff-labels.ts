/** Plain words for the codes a run stores, wherever one reaches the screen. Pure, client safe. */

const HANDOFF: Readonly<Record<string, string>> = {
  LOGIN_REQUIRED: "Sign-in needed",
  WORKDAY_ACCOUNT: "Workday account needed",
  UNKNOWN_FIELD: "Questions need you",
  FINAL_REVIEW: "Final review",
  CAPTCHA: "CAPTCHA to solve",
};

/** A timeline step's label. Field and page names pass through; an unlisted all-caps code is spelled out. */
export function handoffLabel(label: string): string {
  const known = HANDOFF[label];
  if (known) return known;
  if (!/^[A-Z]+(_[A-Z]+)+$/.test(label)) return label;
  const words = label.toLowerCase().replace(/_/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}
