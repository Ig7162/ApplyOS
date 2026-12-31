/**
 * pnpm score:forms [--all] [--json]
 * Fills every practice form (worker/automation/practice-forms) with the real fillers and a made-up candidate, and prints
 * how each site did. --all also lists optional questions that were missed. Opens no page and calls no model.
 */
import { bySite, scoreAll, scoreDetails, scoreTable } from "@/worker/automation/practice-forms/score";

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const scores = await scoreAll();
  const sites = bySite(scores);
  if (args.includes("--json")) {
    console.log(JSON.stringify(sites, null, 2));
    return;
  }
  console.log(scoreTable(sites));
  console.log(`\nWorkday is not scored: its forms sit behind an account, so none could be read.\n`);
  for (const line of scoreDetails(scores, args.includes("--all"))) console.log(line);
}

void main();
