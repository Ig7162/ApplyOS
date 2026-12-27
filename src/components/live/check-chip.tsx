import { Badge } from "@/components/ui/badge";
import type { FillReportEntry } from "@/domain/fill-report";

/** "Check this" beside an answer the model was not sure of. */
export function CheckChip({ entry }: { entry: Pick<FillReportEntry, "flag"> }) {
  return entry.flag === "check" ? <Badge variant="needs-you">Check this</Badge> : null;
}
