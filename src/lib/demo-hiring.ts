import type { Demo } from "@/db/demo-mode";
import { contactName } from "@/domain/demo-mask";
import type { HiringView } from "./hiring-manager-service";

/** Other people's names become initials; the LinkedIn search link names no one and is left as it is. */
export function demoHiringView(demo: Demo, view: HiringView | null): HiringView | null {
  if (!demo.masker || !view) return view;
  const masker = demo.masker.withPeople([...view.people.map((p) => p.name), ...view.known].map((n) => ({ firstName: n.split(/\s+/)[0] ?? "", lastName: n.split(/\s+/).slice(1).join(" ") })));
  return {
    ...view,
    people: view.people.map((p) => ({ ...p, name: contactName(p.name), why: masker.text(p.why) })),
    known: view.known.map(contactName),
  };
}
