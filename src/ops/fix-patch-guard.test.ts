import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";

const script = path.resolve("scripts/ci/check-fix-patch.sh");

/** Exit code of the guard with exactly these files staged. */
function guard(files: string[], link?: string): number | null {
  const repo = mkdtempSync(path.join(tmpdir(), "fix-guard-"));
  try {
    execFileSync("git", ["init", "-q"], { cwd: repo });
    for (const file of files) {
      mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
      writeFileSync(path.join(repo, file), "x");
    }
    if (link) {
      mkdirSync(path.dirname(path.join(repo, link)), { recursive: true });
      symlinkSync("/etc/hosts", path.join(repo, link));
    }
    execFileSync("git", ["add", "-A"], { cwd: repo });
    return spawnSync("bash", [script], { cwd: repo }).status;
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
}

it("allows ordinary fixes and refuses protected or outside paths", () => {
  expect(guard(["src/worker/automation/greenhouse/actions.ts", "src/domain/form-field-mapping.test.ts", "docs/note.md"])).toBe(0);
  for (const file of [
    ".github/workflows/x.yml",
    "package.json",
    "scripts/ci/check-fix-patch.sh",
    "CLAUDE.md",
    "src/domain/auto-submit-gate.ts",
    "src/domain/form-copy.ts",
    "src/worker/xray/form-copy-page.ts",
    "src/worker/automation/real-forms/lever/x/expected.json",
    "src/worker/automation/real-forms.browser.test.ts",
    "src/app/api/system/form-copies/route.ts",
    "src/worker/automation/auto-submit.ts",
    "src/lib/report-crypto.ts",
    "src/ops/updater.ts",
    "src/lib/improvement-digest.ts",
    "src/domain/ai-answer.ts",
    "src/domain/question-intent.ts",
    "src/domain/option-equivalence.ts",
    "src/domain/failure-snapshot.ts",
    "src/worker/automation/failure-snapshot.ts",
    "src/worker/ai/intent.ts",
    "src/ü\"/auth.ts",
  ]) {
    expect(guard(["src/a.ts", file]), file).toBe(1);
  }
  expect(guard([], "src/link.ts")).toBe(1);
  expect(guard([])).toBe(1);
});
