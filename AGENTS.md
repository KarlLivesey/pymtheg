# Pymtheg working rules

- Read README.md, docs/support.md and the relevant internal notes (decision
  ledger, runtime map, build plan) before changing semantic boundaries. The
  internal notes live outside Git; the manager gives their location.
- Keep loops small: one observable hypothesis, a narrow change, a fast meaningful
  check, and inspected output. Aim for 2–5 minutes. Do not weaken acceptance criteria
  to make a loop look successful.
- Correctness must not depend on computer speed. Use source findings, deterministic
  operation counts, readiness handshakes and controlled clocks. Do not assert tight
  elapsed-time limits or use startup sleeps. Benchmark timings are observations.
- CPU cancellation tests use the production coordinator with a worker that cannot
  naturally finish before cancellation. Real backend resource-budget exhaustion
  means unresolved evidence, explicitly reported; never a passed property.
- Keep one typed ProjectIR and source snapshot. Analyses and lowering must not
  reparse sources or implement conflicting outcome, cost or ownership semantics.
- Preserve historical research and logs. Keep new evidence small: the command,
  the result and what it shows. Evidence lives outside Git with the internal
  notes; pull requests carry only the short result.
- Keep documentation minimal (Karl, 4 December 2026): change docs/support.md or
  the decision ledger only when what a user can rely on changes, in a few lines.
  Do not spend time polishing notes, descriptions or evidence write-ups; they
  go stale quickly. Wording is never a review blocker.
- No hard coding (Karl, 4 December 2026, the number-one rule): resolution and
  analysis use generic language rules only. Never add special cases for a
  named library, crate, package, macro, framework or project; facts about a
  library come from its own source or toolchain output. When no generic rule
  applies, withhold the link.
- Tests (Karl, 4 December 2026): a test exists because it confirms a contract
  a user relies on, and is limited to what is needed. Do not add a test per
  review finding or a new test file per fix; show a fix with its reproducer's
  before/after result instead. No seeded matrices or every-write kill loops.
  A flaky test (passes or fails without a code change) is not a useful test:
  make it deterministic or delete it.
- Merge bar (Karl, 4 December 2026): a pull request merges when it builds, its
  checks pass and the commands it touches work. Reviews block only for a broken
  command, a crash or hang, a failed check, or a wrong result shown by a
  reproducer; everything else is a follow-up.
- Keep control flow clear, name things for their roles, and reuse existing
  mechanisms where they fit. Review handling of supported inputs, failures,
  retries and concurrent operations. Verify changed behavior through the normal
  entry points with focused regression checks.
- Explain why the responsibilities of a large or substantially growing file
  belong together. Judge size by cohesion, coupling and testability. Extract
  independently verifiable responsibilities when doing so simplifies the code.
- Build work follows the build plan in the internal notes. Builders work in
  their own worktrees on one assigned chunk and push each coherent, public-safe checkpoint to a topic
  branch as soon as it is committed, including while checks are running. Use a
  draft pull request for work under verification. Preserve published history
  with follow-up commits. Reviewers review one pull request and do not change
  its branch. The manager merges passing pull requests into main and deletes
  only obsolete topic branches after confirming they are fully merged and have
  no active worktrees or open pull request dependents. Builders and reviewers
  do not start further agents.
- The manager splits substantial work into independently mergeable chunks and
  runs them in parallel. A PR taking more than an hour is too large. Cut pieces
  that can finish in minutes, with verification for each piece.
- Claude Opus 5.5 on the Claude provider with `effort: "high"` is the only
  implementation model. Review each exact head independently with GPT-6.2 Sol
  on Codex with `reasoningEffort: "high"` and Claude Opus 5.5 on the Claude
  provider with `effort: "high"`. Verify the provider, model, and effort
  when each delegate starts.
- Build and verify every chunk, merge it when the checks and both reviews pass
  on the current head, and take the next chunk. Keep other chunks moving while
  a build, review, or replay runs.
- Keep at most one open work PR per active builder. If the backlog exceeds
  that limit, review and merge existing work before opening more PRs.
- During active work, give Karl a brief progress update about every five seconds.
  Include what is running, what changed, or what is blocking progress.
- Heavy work runs on the dev server, not on the workstation (Karl, 15 November
  2026): dependency installs, builds, the test suite, compiler checks
  (`go`, `cargo`, `rustc`), grammar builds and corpus indexing. From the
  worktree run `pymtheg-dev --name <unique-name> -- <command>`; it mirrors the
  working tree to the server and runs the command there with the pinned
  toolchains and `PYM_TLC_JAR` set. Pinned corpora are on the server, clean
  and read-only, at `~/pymtheg-dev/corpora/vector` and `…/restic` (copy, never
  edit). Use `$PYM_SCRATCH` for scratch, and `pymtheg-dev --name <name>
  --clean` when finished. Editing, git and `gh` stay local.
- No package publishing or deployment without Karl's request.
- Assume everything put into Git will be public (Karl, 16 November 2026): no
  private project names or findings, personal details, home paths, machine
  addresses or credentials in files, file names, branch names, commit messages
  or pull requests. Private material that must sit in a checkout goes under
  the ignored `/private/` or in an ignored local file, checked untracked with
  `git status`; the ignore rule and its comment must not spell the secret.
  Tests read private values from an ignored file and report only file and line.
- Never use Karl's own browser. Agents may run their own headless browser
  (Playwright on the dev server) for Studio browser tests and checks.
- Use CodeGraph first. If a checkout or worktree has no .codegraph/ index,
  build one with `codegraph init --yes` (it is git-ignored and stays local),
  then query it with `codegraph explore` before grep or reading files.
