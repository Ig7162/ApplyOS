/**
 * Why a page action failed, as one of a closed set of codes. The browser driver's message is read here and thrown away:
 * it can quote selectors, page text and typed values, so only the code ever leaves.
 */
export type ActionCause =
  | "TIMEOUT"
  | "COVERED_COOKIE"
  | "COVERED_DIALOG"
  | "COVERED_BACKDROP"
  | "COVERED_MENU"
  | "COVERED_OTHER"
  | "DETACHED"
  | "NOT_VISIBLE"
  | "STRICT"
  | "ACTOR_STUCK"
  | "NOT_INPUT"
  | "NAVIGATED"
  | "PAGE_SCRIPT"
  | "CLOSED"
  // Why nothing could be chosen (NO_OPTION), or why a typed line did not stay.
  | "NO_LIST"
  | "EMPTY_LIST"
  | "NO_MATCH"
  | "NOT_KEPT"
  | "SITE_REFUSED"
  | "OTHER";

/** What lies on top, judged by the covering element's own tags. */
function coveredBy(tags: string): ActionCause {
  if (/onetrust|cookie|truste|cky-|cc-window|cc-banner|consent/i.test(tags)) return "COVERED_COOKIE";
  if (/backdrop|overlay|scrim|shade|mask/i.test(tags)) return "COVERED_BACKDROP";
  if (/listbox|menu|dropdown|flyout|popover|popup|rw-list|option/i.test(tags)) return "COVERED_MENU";
  if (/modal|dialog/i.test(tags)) return "COVERED_DIALOG";
  return "COVERED_OTHER";
}

export function actionCause(message: string): ActionCause {
  if (/strict mode violation/i.test(message)) return "STRICT";
  // The last report is what stood in the way when time ran out.
  const covered = [...message.matchAll(/^.*?(<[^\n]*) intercepts pointer events/gim)].pop();
  if (covered) return coveredBy((covered[1]?.match(/<[^>]*>/g) ?? []).join(" "));
  if (/element (is|was) not attached|detached from the (dom|document)|element was detached/i.test(message)) return "DETACHED";
  if (/element is not visible|outside of the viewport/i.test(message)) return "NOT_VISIBLE";
  if (/timeout \d+ ?ms exceeded|timed? ?out/i.test(message)) return "TIMEOUT";
  if (/element is not an? <|node is not an? <|not an <input>|cannot be filled|malformed value/i.test(message)) return "NOT_INPUT";
  if (/execution context was destroyed|because of a navigation|frame (was|has been) detached/i.test(message)) return "NAVIGATED";
  if (/has been closed|target closed|session closed/i.test(message)) return "CLOSED";
  return /(reference|type|syntax|range)error\b|is not defined|not a valid selector/i.test(message) ? "PAGE_SCRIPT" : "OTHER";
}
