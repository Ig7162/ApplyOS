/** The git commands the updater may run, all inside the repo. There is no push. */
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { UPDATE_BRANCH } from "./update-plan";

const run = promisify(execFile);

export interface Git {
  branch(): Promise<string | null>;
  dirty(): Promise<boolean>;
  head(): Promise<string>;
  /** Fetches the update branch and returns its commit. */
  fetch(): Promise<string>;
  isAncestor(older: string, newer: string): Promise<boolean>;
  changedFiles(from: string, to: string): Promise<string[]>;
  fastForward(to: string): Promise<void>;
  resetHard(to: string): Promise<void>;
}

/** `GIT_UPDATE_TOKEN` (read-only) is read by the helper from the environment, so it never appears in arguments or logs. */
const CREDENTIAL_HELPER = '!f() { test -n "$GIT_UPDATE_TOKEN" && echo username=x-access-token && echo "password=$GIT_UPDATE_TOKEN"; }; f';

export function createGit(cwd: string): Git {
  const git = async (...args: string[]) => {
    const { stdout } = await run(
      "git",
      [
        "-c", "core.hooksPath=/dev/null", // hooks in the checkout must not run here
        "-c", "core.fileMode=false",
        "-c", `credential.helper=${CREDENTIAL_HELPER}`,
        "-c", "url.https://github.com/.insteadOf=git@github.com:",
        ...args,
      ],
      { cwd, timeout: 120_000, maxBuffer: 10 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } },
    );
    return stdout.trim();
  };
  return {
    branch: () => git("symbolic-ref", "--quiet", "--short", "HEAD").then((b) => b || null, () => null), // exit 1 = detached
    dirty: async () => (await git("status", "--porcelain")) !== "",
    head: () => git("rev-parse", "HEAD"),
    async fetch() {
      await git("fetch", "--no-tags", "origin", `refs/heads/${UPDATE_BRANCH}`);
      return git("rev-parse", "FETCH_HEAD");
    },
    isAncestor: (older, newer) =>
      git("merge-base", "--is-ancestor", older, newer).then(
        () => true,
        (e: unknown) => {
          if ((e as { code?: unknown }).code === 1) return false;
          throw e;
        },
      ),
    changedFiles: async (from, to) => (await git("diff", "--name-only", `${from}..${to}`)).split("\n").filter(Boolean),
    fastForward: async (to) => void (await git("merge", "--ff-only", to)),
    resetHard: async (to) => void (await git("reset", "--hard", to)),
  };
}
