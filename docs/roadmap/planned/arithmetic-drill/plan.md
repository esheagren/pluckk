# Arithmetic in Pluckk: bringing Drill into the practice session

Status: proposed 2026-12-18. Nothing here is built. Written from a read of both codebases
(Pluckk `main` at `3f40009`, Drill `main` at `46da030`); neither was run.

## The ask

Erik, in a note to himself on 17 December 2026: plan a merge of Pluckk and Drill. Pluckk should
"also just have math problems in it". It "would just use a separate algorithm from what Pluckk
uses, and that's fine", because he wants to practise arithmetic "at the same time that I'm doing
the spaced repetition stuff".

So the goal is one place to practise, with two engines behind it. It is not a goal to turn
arithmetic problems into cards.

## Why two engines, and why that is the right call

The two apps answer different questions.

- **Pluckk's scheduler** answers *when is this card due again?* It works on stored cards, one
  rating at a time, over days and months.
- **Drill's engine** answers *which problem should come next, right now?* It works on problems
  that are generated on the spot and never stored, and it adapts within a session to both
  accuracy and speed.

Drill's engine has three layers (`lib/engine.ts`, `lib/belief.ts`): a running average of
accuracy and latency per skill that gates prerequisites; an Elo-style rating per skill family and
per item that aims for about 85% expected success; and belief propagation over the prerequisite
graph with occasional silent probes. A correct answer slower than its time budget scores less
than a fast one. A missed problem comes back two items later. None of that maps onto "rate a card
and see it again in four days", which is why the merge keeps the engines apart and joins them at
the session.

## What each side has today

| | Drill | Pluckk |
|---|---|---|
| Runs as | Next.js web app (PWA) on Vercel | Mac app (daily driver), web app, API on Vercel |
| Identity | Anonymous id in the browser, optional email login in its own `users` table | Real accounts, bearer tokens |
| Items | 53 active skills, one generator each, three sampling levels: times tables to 25, squares, cubes, division, fractions, decimals, percents, powers of ten, scientific notation, order-of-magnitude estimates, word problems. No whole-number addition or subtraction. | Stored cards with components; modules for maps, anatomy, networks; numeric cards answered with a 95% range |
| Answering | Typed answer, Enter. Auto-advance after a fast correct answer; a worked explanation, a small diagram and a tip after a miss or a slow answer | Reveal, then rate (five ratings), or a module that returns a 0 to 1 score |
| State | Browser `localStorage` is the source of truth, synced to Neon Postgres (`attempts`, `sessions`, `user_state`) | Postgres is the source of truth; the Mac app keeps an offline snapshot and an outbox |
| Logic | About 1,800 lines of plain TypeScript in `lib/` (`skills`, `items`, `priors`, `numbers`, `belief`, `engine`). Only `loadState`, `saveState` and `appendLog` touch the browser. | `packages/core`, which the Mac app already runs unchanged inside JavaScriptCore (`bundle:mac` builds `pluckk-core.js`; `OfflineStore.swift` hosts it) |

The last row is what makes this cheap. Drill's engine is portable TypeScript, and the Mac app
already has a way to run portable TypeScript. No Swift port of the algorithm is needed.

## Options considered

| | What it is | Keeps Drill's adaptivity | Problems inside a card sprint | Size |
|---|---|---|---|---|
| **A. Engine into core, native arithmetic item** | Move Drill's `lib/` into `packages/core/src/drill`, expose it through the Mac bundle, add a SwiftUI answer view, deal problems into the practice session client-side | Yes | Yes | 3 to 5 days, plus about 1 day later for sync |
| B. A `drill@1` respond module on generator cards | A few cards in a "Math" deck whose module generates a problem each time | No. The card scheduler would decide how often each "card" appears (about once a day), and modules hold no state, so no ratings, mastery or re-asks | Yes, but rarely | 1 to 2 days |
| C. Drill site in a web view tab | A tab in the Mac app that shows the live Drill site | Yes | No. Adjacent, not combined; two identities, two databases | Half a day |

**Recommendation: A.** It is the only one that delivers both halves of the ask. B is tempting
because it needs no Swift, but it throws away the part of Drill that works. C is not a merge.

## Design of option A

### 1. Core: `packages/core/src/drill/`

- Move `skills.ts`, `items.ts`, `priors.ts`, `numbers.ts`, `belief.ts` and `engine.ts` across
  with their tips data. Make the engine pure: state goes in and comes out, and the three
  browser-storage functions stay behind.
- An item's answer check is a closure (`Item.check`), so checking must stay on the JavaScript
  side. The bundle keeps the current item and exposes three calls next to the existing
  `load / deal / rate / today` in `offline-bundle.ts`:
  - `drillLoad(stateJson)`
  - `drillNext(nowIso)` returns the prompt, skill, typed length and time budget
  - `drillAnswer(text, latencyMs, nowIso)` returns correct or not, the expected answer, the
    score, whether it was slow, the worked explanation and tip as text, and the new state
- Tests: the selection and update rules get golden tests in core (fixed seed, fixed state, known
  next item and known rating change), so a later refactor cannot quietly change the algorithm.

### 2. Mac app

- **A new view** for an arithmetic item: the prompt, a text field that takes `0-9 . e / ^` and
  Enter, the latency clock starting when the prompt appears. A fast correct answer advances by
  itself after about half a second, as in Drill. A miss or a slow answer shows the expected
  answer with the worked explanation and tip, and waits for Enter.
- **The session** (`PracticeSession` in `PracticeView.swift`) holds `[ReviewItem]` today. It
  becomes a list of entries that are either a card or an arithmetic slot. An arithmetic slot has
  no content until it is reached; the problem is picked at that moment by `drillNext`, so the
  engine always acts on current state. Cards keep going through `rate()`; arithmetic goes through
  `drillAnswer` and never touches the card scheduler or `review_logs`.
- **State and log** live beside the offline snapshot in `Application Support/Pluckk/offline`:
  `drill-state.json` (the engine state) and `drill-attempts.jsonl` (one line per attempt, with
  the same fields Drill stores). Local files first means phase 1 needs no API or schema change
  and works offline from day one.
- **New Swift files are added to `project.pbxproj` by hand** (the project has no synchronized
  groups).

### 3. How problems are mixed into a session

This is the one real design decision, and it is Erik's (see Decisions). The plan assumes
**bursts**: after every N cards, K problems in a row (default 3 problems after every 10 cards,
both adjustable in Settings, 0 turns it off). Bursts rather than single problems for two reasons:
switching between recalling and computing has a cost each time, and Drill's rule that a missed
problem returns two items later only works when problems arrive consecutively.

The same code gives an **arithmetic-only sprint** for free (a session with no cards), so the
Practice screen gets that as a choice too. That is Drill's own session, inside Pluckk.

### 4. Things that differ and what to do about them

| Difference | Plan |
|---|---|
| Drill's timer pauses while feedback is on screen; Pluckk's sprint timer keeps running | Keep Pluckk's timer as it is. One clock per session. |
| Drill scores 0 to 1 from correctness and speed; Pluckk records five ratings | Do not convert. Arithmetic attempts are not reviews. |
| Drill's worked explanations include small SVG diagrams built in React | Start with the explanation and tip as text. Port diagrams later only if they are missed. |
| The site gate counts rated cards (10 bank a window) | See Decisions. |
| The Statistics tab knows only cards | Phase 3. Until then the arithmetic summary is the per-skill tally at the end of the session. |

### 5. Phases

1. **Mac, local only (3 to 5 days).** Sections 1 to 3 above. Arithmetic works in the Mac app,
   offline, with state on this Mac only. Ship behind a setting that defaults to on for Erik.
2. **Sync and history (about 1 day).** Two tables, `drill_state` (user, state as jsonb, updated
   at) and `drill_attempts` (Drill's attempt columns plus user), two routes, and the attempts
   riding the existing outbox pattern. A one-off import of Erik's history from Drill's database,
   so the engine starts at his real level instead of relearning it.
3. **Everywhere else (unsized).** The web app, so the phone has it; arithmetic in Statistics;
   explanation diagrams; then retiring the Drill site and removing its three entries from the
   Learn Gate extension (`content.js`, `config.js`, `manifest.json`), which today detects a
   finished Drill session by the summary element on the Drill site.

Until phase 3, Drill stays up and unchanged. Nothing in phases 1 and 2 touches it.

## Decisions for Erik

1. **How should arithmetic appear in a session?** (a) Bursts inside the card sprint, 3 problems
   after every 10 cards, adjustable. (b) A warm-up block at the start of each sprint. (c) Only as
   its own arithmetic sprint, chosen from the Practice screen. The plan assumes (a) with (c)
   available, because (a) is the closest reading of "at the same time".
2. **Do arithmetic answers count toward opening the site gate?** Today 10 rated cards bank a
   window. A problem takes a few seconds and a card takes longer, so counting them equally makes
   the gate easier to open. Recommendation: count them, at two problems to one card, and adjust
   after a week of use.
3. **Should the Mac app start from your Drill history?** It needs your Drill identity: either the
   email you log in to Drill with, or the anonymous id stored in the browser you use Drill in.
   Without it the engine starts cold and takes a few sessions to find your level. Recommendation:
   yes, in phase 2.
4. **Add whole-number addition and subtraction?** Drill has no such skills today. If the aim is
   general arithmetic fluency they are an obvious gap; each is a generator plus a prior, about
   an hour apiece.
5. **When does the Drill site go away?** Recommendation: not until the Pluckk web app has
   arithmetic, since the site is the only way to drill on the phone.

## Not verified

- That Drill's code bundles and runs cleanly in JavaScriptCore. It uses no DOM in the files that
  move, but it has not been built that way. This is the first thing to try; it takes minutes and
  it decides whether phase 1 is three days or five.
- How much history Drill holds for Erik, and whether his identity there is linked to an email.
  The production database was not queried.
- Whether the local Drill checkout has unpushed work. It was offloaded by iCloud and could not
  be read; this plan is from GitHub `main`.
- Web app effort. A search of `packages/webapp/src` found no handling of modules or numeric
  answers, so the web app looks like its own piece of work. It was not read in detail.

## Out of scope

Turning arithmetic into cards. Changing Drill's algorithm. Changing the card scheduler, the
review endpoints or `review_logs`. Public distribution of either app.
