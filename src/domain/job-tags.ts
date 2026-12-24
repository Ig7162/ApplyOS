/** Short place tags for a match card. Pure. */
export type PlaceTag = "NC" | "Remote" | "Remote US";

const NC = /(?:^|[\s,(/|;-])NC(?=$|[\s,)/|;.-])|\bnorth carolina\b/i;

export function placeTags(job: { location: string; remote: boolean | null; country: string | null }): PlaceTag[] {
  const tags: PlaceTag[] = [];
  if (NC.test(job.location)) tags.push("NC");
  if (job.remote === true || /\bremote\b/i.test(job.location)) tags.push(job.country === "US" ? "Remote US" : "Remote");
  return tags;
}
