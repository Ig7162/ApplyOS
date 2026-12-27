#!/usr/bin/env bash
# Refuses a staged nightly-fix change that reaches outside what an automatic fix may touch. Run in the repository after
# `git apply --index`. The fix workflow runs a copy taken BEFORE the patch is applied.
set -euo pipefail

# Only application code and docs may change.
allowed() { case "$1" in src/* | docs/*) return 0 ;; *) return 1 ;; esac; }

# Auto-submit gates, secrets and encryption, auth, isolation, honesty rules, and self-improvement's own guards.
protected() {
  case "$1" in
    *auto-submit* | *submission* | *workday* | *verify-form* | *crypto* | *eeo* | *secret* | *auth* | *session* | *.env*) return 0 ;;
    src/ops/* | src/gateway/* | src/worker/docker/* | src/db/schema.ts | src/proxy.ts) return 0 ;;
    src/domain/ai-answer* | src/domain/resume-lint* | src/domain/application-status* | src/db/application-transitions*) return 0 ;;
    src/lib/github* | src/lib/improvement-* | src/lib/logger.ts | src/lib/storage*) return 0 ;;
    # What may be sent to the classifier and matcher, and what a failure snapshot may keep.
    src/domain/question-intent* | src/domain/option-equivalence* | *failure-snapshot* | src/worker/ai/intent*) return 0 ;;
    # What the filler may click, type into or follow.
    src/worker/automation/generic/clicks* | src/worker/automation/generic/actions* | src/worker/automation/generic/widgets* | src/worker/automation/tabs*) return 0 ;;
    # What the filler may tick or sign, and the answers and questions /setup keeps.
    src/domain/acknowledgments* | src/domain/permissions* | src/domain/saved-screening* | src/domain/setup-* | src/domain/question-bank*) return 0 ;;
    src/db/setup-answers* | src/db/question-bank* | src/app/setup/* | src/components/setup/*) return 0 ;;
    # What may be shown to a vision model, and what it may make the filler do.
    src/worker/automation/eyes/* | src/domain/visual-check*) return 0 ;;
    # What a saved copy of a form may keep, and the library of copies a fix is tested against.
    *form-cop* | src/app/api/system/* | src/worker/automation/real-forms*) return 0 ;;
    docs/self-improving.md) return 0 ;;
    *) return 1 ;;
  esac
}

bad=0
count=0
while IFS= read -r -d '' path; do
  count=$((count + 1))
  if ! allowed "$path" || protected "$path"; then
    printf 'Not allowed in a nightly fix: %q\n' "$path" >&2
    bad=1
  fi
done < <(git diff --cached --no-renames --name-only -z)

# Symlinks (120000) and submodules (160000) could point anywhere.
if git diff --cached --no-renames --raw | awk '{print $2}' | grep -Eq '^(120000|160000)$'; then
  echo "Not allowed in a nightly fix: symlinks or submodules" >&2
  bad=1
fi

[ "$count" -gt 0 ] || { echo "Nothing staged" >&2; exit 1; }
exit "$bad"
