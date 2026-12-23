"use client";

import { useSyncExternalStore } from "react";

const never = () => () => undefined;
const today = () => new Date().toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" });

/** Today's date in the viewer's own time zone, so it is read on the client only. */
export function Today() {
  return <>{useSyncExternalStore(never, today, () => "\u00a0")}</>;
}
