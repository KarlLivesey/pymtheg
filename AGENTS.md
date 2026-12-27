# Pymtheg working rules

Rules from Karl carry the date he set them. Where two rules seem to pull
against each other, the earlier one in this file wins; ask the manager if it
is still unclear.

## The rules that come first

- **No hard coding** (4 December 2026, the number-one rule). Resolution and
  analysis use generic language rules only. Never add a special case for a
  named library, crate, package, macro, framework or project; facts about a
  library come from its own source or toolchain output. When no generic rule
  applies, withhold the link: an unresolved link with its reason is correct,
  a guessed one is a wrong result.
- **Everything in Git is public** (16 November 2026). No private project names
  or findings, personal details, home paths, machine addresses or credentials
  in files, file names, branch names, commit messages or pull requests.
  Private material that must sit in a checkout goes under the ignored
  `/private/` or an ignored local file; check with `git status` that it is
  untracked. An ignore rule and its comment must not spell what it hides.
  Tests read private values from an ignored file and report only file and
  line.
- **Internal notes stay out of Git** (6 December 2026). The decision ledger,
  runtime map, build plan, change notes, audits and measurement evidence live
  in the private notes outside the repository; the manager gives their
  location. Never add them to `docs/` or anywhere else in the tree. `docs/`
  holds only what a user reads. A pull request carries its evidence in its
  description: the command, the result before and after, and what it shows.
- **No publishing, releases, tags or deployment** without Karl's own request.
  Karl publishes.
- **Never use Karl's own browser.** Agents run their own headless browser
  (Playwright, through `pymtheg-browser`) for Studio checks.

## The standard for all work

Set by Karl on 26 December 2026, as two briefs that the lead gives to every
builder and reviewer. They hold for each change, not for one task.

- **Code is a joy to build with.** Composability counts as much as
  correctness: a rule has one home, runs without its screen, command or
  server, says what it needs, and joins with other pieces without copying.
  Failure, cancelling and repeating are part of what a function promises. The
  next useful feature should mostly be put together from what is there.
- **Studio is a joy to use.** It is judged by what a person sees and does, on
  real screens before and after, at desktop and phone width, by keyboard, in
  light and dark, and when something is empty, slow or wrong.
- Show it: the calling code or the picture before and after, and what was
  measured apart from what is judgement. Invent nothing.
- Add no layer, option or test that makes no caller simpler and catches no
  likely mistake. A review holds a change to this standard within what the
  change set out to do.

## Before you change something

- Read README.md, docs/support.md and the relevant internal notes before
  changing a semantic boundary.
- Prioritise maintainability, clarity and sound defaults. Trace callers and
  responsibilities in CodeGraph before choosing refactor boundaries.
- Local CodeGraph indexes are approved for this project. In each checkout
  or worktree, ensure `.codegraph/` is ignored locally. If the index is
  missing, run `codegraph init --yes`. Query that checkout with
  `codegraph explore` before grep or reading code.
- Keep loops small: one observable hypothesis, a narrow change, a fast
  meaningful check and inspected output, in minutes. Never weaken an
  acceptance criterion to make a loop look successful.
- Decide design questions yourself with the smallest sound option, record the
  choice in the private notes, and report it. Do not stop to ask for approval
  of ordinary engineering choices.

## How the code is built

- Keep one typed ProjectIR and one source snapshot. Analyses and lowering must
  not reparse sources or implement conflicting outcome, cost or ownership
  semantics.
- Plain state records and plain functions; no classes that bundle state with
  methods (error classes excepted).
- Memory stays flat as a project grows: stream per file or page from the
  store, never hold the whole program in memory. A very large project may
  index slowly; it must not run out of memory.
- Budgets and limits are hang backstops only. A real project hitting one is a
  performance bug to fix, never a result to report as complete.
- Code that does not parse yields failed links, never a probable target.
- A language's own build chain and official tooling (cargo, go,
  rust-analyzer, gopls, the package manager fetching declared dependencies)
  may be used. No unrelated runtimes such as Java.
- Correctness must not depend on machine speed. Use source facts,
  deterministic operation counts, readiness handshakes and controlled clocks.
  Do not assert tight elapsed-time limits or use start-up sleeps. Timings are
  observations.
- Keep control flow clear, name things for their roles, and reuse existing
  mechanisms. Review supported inputs, failures, retries and concurrent
  operations. Verify changed behaviour through the normal entry points (CLI,
  MCP, Studio).
- Judge file size by cohesion, coupling and testability. Explain why the
  responsibilities of a large or growing file belong together, and extract an
  independently verifiable responsibility when that makes the code simpler.
- Use the project's own formatter and linter through its npm scripts, in
  the job runner where the pinned versions are installed. A globally installed
  tool of another version formats differently. Fix causes; do not silence new
  lint findings broadly.

## Tests

- A test exists to confirm a contract a user relies on, and is no bigger than
  that needs (4 December 2026).
- Keep verification out of the way (11 December 2026). Use the smallest
  fixture that proves the changed behaviour. Run independent checks in
  parallel. Five minutes is the ceiling for any test run. Shorten or split
  slower checks while preserving what they prove.
- Reuse existing assertions where possible. A new check is an assertion in
  an existing run. Tests using the same project, server or index share one
  run. Never add a test per review finding or a new test file per fix. Show
  a fix with its reproducer's before/after result.
- No seeded matrices or every-write kill loops.
- A test that passes or fails without a code change is flaky and not useful,
  including one that fails only under load: make it deterministic or delete
  it.
- CPU cancellation tests use the production coordinator with a worker held so
  that it cannot finish before cancellation. Real backend budget exhaustion
  means unresolved evidence, reported as such; never a passed property.
- A pull request runs only the tests relevant to what it touches. The full
  tier runs on `main` per batch of merges, and any failure is bisected to the
  pull request that caused it.

## Documentation

- Keep documentation minimal until 1.0 (4 December 2026). Change
  docs/support.md only when what a user can rely on changes, in a few lines.
  Do not polish notes, descriptions or evidence write-ups. Wording is never a
  review blocker.

## Branches, pull requests and merging

- Work in a separate worktree (never under `/tmp`, which is memory) on one
  piece and commit work in progress at every stopping point.
- Push each coherent, public-safe checkpoint as soon as it is committed.
  Open a draft pull request with the first push, including evidence-only
  work. Mark it ready when relevant checks pass. Each builder waits for
  the lead to merge their current PR before opening the next one.
- After merges and checkpoint batches, reconcile remote branches with open
  pull requests. Each active remote topic branch needs an open PR. Preserve
  local worktrees and the exact published history when retiring branches.
- Preserve published history with follow-up commits; merges are normal
  merges, never squashes.
- Before pushing, merge current `main` when the branch is behind or
  conflicting. If `main`'s history has been rewritten, reset or rebase every
  local branch onto the rewritten remote first and never push a commit made
  before the rewrite: it would bring the removed history back.
- Merge bar (4 December 2026): a pull request merges when it builds, its
  relevant checks pass and the commands it touches work. Reviews and
  issue-finding block only for a broken command, a crash or hang, a failed
  check, or a wrong result shown by a reproducer; everything else is a
  follow-up.
- A finding is triaged against the decision ledger before it is fixed: it may
  be intended behaviour. Exotic shapes real projects do not write are
  follow-ups, not blockers.
- Merge promptly once the build, relevant checks and independent review pass
  on the current head. Verify the merge on the target branch. Delete topic
  branches only after confirming they are fully merged and have no worktree
  or dependent pull request.

## Roles and models

- Run at most two Claude Opus 5.6 builders on medium effort at a time, on
  independent work, one pull request per builder (26 December 2026). Each
  builds and verifies their change. The lead briefs them, triages findings and
  merges. Aim for independently mergeable pieces that finish in minutes. Split
  any PR that would take over an hour.
- Assign one independent, read-only GPT-6.3 Astra reviewer on Codex with
  `reasoningEffort: "high"` to each item needing review (22 December 2026).
  Run reviews in parallel. Three PRs ready for review get three separate
  reviewers. Review every PR at its exact head and recheck after each push.
  While Astra is not available, say so and wait; nobody stands in for it.
- Weigh every finding: a review is advice, and no reason for a change to grow
  (26 December 2026).
- Verify the provider, model and effort at launch. Builders and reviewers
  do not start further agents.
- During active work, give Karl a short progress update about every five
  seconds: what is running, what changed, or what is blocked. Anything only
  Karl can resolve goes first, in plain words, until it is resolved. Report
  decisions; do not end an update with a request for approval.

## Running things

- **Every build, test and check goes through the shared job runner, with no
  exception** (27 December 2026): dependency installs, builds, the test
  suite, compiler checks (`go`, `cargo`, `rustc`), browser journeys, grammar
  builds and corpus indexing. Nothing of it runs on the workstation, and
  nobody starts it by hand on another machine. Editing, git and `gh` stay
  local.
- From the worktree: `pymtheg-run [--cpus N] [--mem 8G] -- <command>` for
  builds, checks and tests; `pymtheg-browser <journey>...` or
  `pymtheg-browser -- <command>` for what needs the built tree and Chromium.
  Both send the tree as it stands, without ignored files, and end with the
  command's own exit code. There is no network inside: begin with
  `npm ci --offline`.
- A job may wait in the queue. Set no time limit of your own around it, and
  do not start it a second time.
- When something needed is missing there, say so and do the other work first;
  do not go around the runner.
- A result counts only with the real outcome: pass the exit code of the tests
  on, and report nothing as passed that did not run.
- Pinned corpora are read-only: copy, never edit.
- Stop only a job that is your own.
