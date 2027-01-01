# Review "Today" Implementation Plan

> **For agentic workers:** implement with superpowers:executing-plans, task by task.

**Goal:** /review says what can be finished now, in a tidy one-line layout.
**Architecture:** A pure module decides rows and order; server components render it. Reuses countTurn, loadDeck, preparedEnding, RowMenu, existing server actions. No migration.
**Spec:** docs/superpowers/specs/2026-12-31-review-today-design.md

## Global Constraints
- Nothing is deleted, archived or submitted. No new server actions.
- The heading's total is the nav badge's (countTurn). Demo mode masks what it masks today.
- Targets at least 44px, tokens only, one filled button per view, light and dark.
- The submit lock pill already exists in the shell: add no second note.

## Review Focus
- A zero count: its row is absent; all zero = the existing empty state.
- A waiting run with a browser open (Workday card, forecasts): stays first and fully usable.
- A "ready" count above 50: batch review with ready=1 filters before it limits.
- A 300-character question or company name: one line, truncated, no sideways scroll at 390px.
- Demo mode: "Next up" shows masked names.

### Task 1: rows and order (pure)
**Files:** Create src/domain/review-today.ts, src/domain/review-today.test.ts
**Produces:** `todayRows(t: TurnCounts, deck: { questions: number; finishable: number }): TodayRow[]` with ids "ready" | "questions" | "signin" | "rest", rows with zero left out, "rest" always last when anything else waits; `nextUp<T extends { ending: Ending | null; since: Date }>(items: readonly T[], n = 4): T[]` = READY first, then newest; CANT and null left out.
- [ ] Tests first (zero rows, order, ties, CANT excluded), see them fail, implement, see them pass, commit.

### Task 2: batch review shows only ready forms
**Files:** Modify src/db/batch-review.ts, src/app/review/batch/page.tsx, and the existing test of getBatch
**Produces:** `/review/batch?ready=1`: only cards whose done is 2, filtered before the 50 limit; total counts the filtered set; sort tabs keep ready=1.
- [ ] Failing test, implement, pass, commit.

### Task 3: the page
**Files:** Create src/components/review/today-box.tsx, next-up.tsx; modify src/app/review/page.tsx, prepared-list.tsx
**Consumes:** todayRows, nextUp.
- Order: waiting runs (as today), heading "Today" with turnHeadline's sentence as subtitle, TodayBox, NextUp, then everything else inside one closed disclosure (#rest): prepared list, unfinished, running, queued, last night, fresh matches, held groups.
- "ready" row -> /review/batch?ready=1 (filled button); "questions" -> /review/questions, titled with deckBannerText; "signin" -> opens the sign-in group; "rest" -> opens #rest.
- Prepared and Next up rows: company, role, one status on one line (truncate), one button, RowMenu holding the other actions including Discard (DiscardPreparedItem keeps its confirm).
- [ ] Implement; typecheck, lint, tests; look at 390px and 1440px with seeded data; commit.
