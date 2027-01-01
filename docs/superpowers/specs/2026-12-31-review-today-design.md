# Review page: "Today"

## Intent
153 applications are waiting. The Review page should say what can be finished now, and look tidy doing it.
Mockup: "ApplyOS upgrade mockups", boards "6 · Today".

## Approaches
1. Redesign Review around the next move (picked): fixes the pile and the look in one pass.
2. Polish the whole site first: looks better sooner, the pile stays.
3. Clear the pile first, style later: the same screen is redone twice.

## Design
Top to bottom, on computer and phone:
1. Submit lock note, when on (as the shell already shows).
2. Runs waiting right now (open browser, Workday account card). Always first, only when there are any.
3. Heading "Today" with the same total as the nav badge.
4. One box, one row per move, rows with zero hidden:
   - "N ready to submit" (primary button) opens batch review showing only ready forms.
   - "N questions would finish M jobs" opens /review/questions.
   - "N need a sign-in or check" unfolds that list.
   - "Everything else" unfolds all other items, including "filled, not checked", running, queued and unfinished.
5. "Next up": four jobs, ready ones first then newest saved, one line each, one button, a row menu (Discard lives there).
Rows elsewhere in the unfolded lists use the same one-line shape.

## Rules
- Nothing is deleted, archived or submitted by this change. No migration.
- Closed postings are already counted apart ("Can't be done here") and stay that way.
- Counts come from one place (`countTurn`), so the heading, rows and badge agree.
- Demo mode masks the same data as today. Targets at least 44px. Light and dark.

## Not included
Other pages, the question screen, auto-discarding old applications.

## Left to the builder
Component split, and how a long question is shortened to one line (full text on the question screen).

## Check
Unit tests for the row counts and "Next up" order; typecheck, lint, tests; look at it at 390px and 1440px.
