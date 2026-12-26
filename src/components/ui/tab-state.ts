/** Pure tab selection rules, shared by the Tabs component and its tests. */
export interface TabItem {
  id: string;
  label: string;
  /** Things still to fill in, shown in amber beside the label. */
  count?: string | number;
  /** Old ids that now live on this tab, so saved links keep working. */
  aliases?: readonly string[];
}

/** The tab named by `?tab=`; anything unknown or missing is the first one. */
export function parseTab(value: string | null | undefined, tabs: readonly TabItem[]): string {
  return tabs.find((t) => t.id === value || (value != null && t.aliases?.includes(value)))?.id ?? tabs[0]?.id ?? "";
}

/** Arrow, Home and End keys move along the tab list and wrap. Null for any other key. */
export function tabForKey(key: string, active: string, tabs: readonly TabItem[]): string | null {
  const at = tabs.findIndex((t) => t.id === active);
  const n = tabs.length;
  const next = key === "ArrowRight" ? (at + 1) % n : key === "ArrowLeft" ? (at - 1 + n) % n : key === "Home" ? 0 : key === "End" ? n - 1 : null;
  return next === null ? null : (tabs[next]?.id ?? null);
}
