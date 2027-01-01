/**
 * The other public new-grad lists read beside SimplifyJobs. Pure. Addresses are constants.
 * vanshb03/New-Grad-2027 is not here: every link in it goes through the go.vansh.nyc redirect host.
 */
import { parseSimplifyList, type SimplifyList } from "./simplify-feed";

export interface GithubList {
  /** Stored in job_postings.github_lists. */
  readonly key: string;
  readonly name: string;
  readonly url: string;
  /**
   * True: a role that leaves the list is treated as closed. False: the list rotates roles off long before they close,
   * so they are left to the staleness sweep.
   */
  readonly leavingMeansClosed: boolean;
}

const RAW = "https://raw.githubusercontent.com";

/** In order of precedence: when two list the same new role, the first one's posting is the one kept. */
export const GITHUB_LISTS: readonly GithubList[] = [
  // The repository's README holds internships; the new-grad table is this file.
  { key: "speedyapply", name: "SpeedyApply", url: `${RAW}/speedyapply/2027-SWE-College-Jobs/main/NEW_GRAD_USA.md`, leavingMeansClosed: true },
  { key: "zapplyjobs", name: "Zapply", url: `${RAW}/zapplyjobs/New-Grad-Software-Engineering-Positions/main/README.md`, leavingMeansClosed: false },
];

export const githubListName = (key: string): string => GITHUB_LISTS.find((l) => l.key === key)?.name ?? key;

const INTERNSHIP = /\b(intern(ship)?s?|co-?op)\b/i;

/** Full-time rows only. */
export function parseGithubList(text: string, now: Date): SimplifyList {
  const list = parseSimplifyList(text, now);
  return { ...list, rows: list.rows.filter((r) => !INTERNSHIP.test(r.title)) };
}
