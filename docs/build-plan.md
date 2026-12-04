# Pymtheg build plan

Written 10 November 2026. This is the manager's working reference for building
and merging Pymtheg changes.

## 1. Roles

| Role | Who | Does | Does not |
|---|---|---|---|
| Manager and coach | The lead session | Cuts chunks, writes briefs, assigns builders and reviewers, guards file ownership, keeps the ledger in section 9, merges passing pull requests, unblocks and coaches builders, reports to Karl | Write feature code |
| Builder | Claude Opus 5.5 on the Claude provider at high effort | Builds one chunk in its own worktree, verifies it, opens a pull request | Touch files outside the chunk's owned paths; merge; start other agents |
| Reviewers | Two per pull request: GPT-6.2 Sol on Codex and Claude Opus 5.5 on the Claude provider, both at high effort | Independently review the exact head against its brief and return pass or changes needed | Change the branch; widen the scope; score or polish |
| Owner | Karl | Decides scope, answers escalations, can stop anything | — |

Set `effort: "high"` for `claude-opus-5-5` and
`reasoningEffort: "high"` for `gpt-6.2-sol`. Verify the returned provider,
model, and effort when each assignment starts.

## 2. The loop for one chunk

1. **Cut.** The manager writes the chunk brief (section 4) and records it in the ledger with its owned paths. A PR taking more than an hour is too large. Split it into independently verifiable and mergeable pieces that can finish in minutes. Run independent pieces in parallel.
2. **Assign.** A builder is started in a fresh worktree branched from the current `origin/main`.
3. **Build.** The builder works in small loops under `AGENTS.md`, opens a draft pull request at the first public-safe checkpoint, runs the checks in section 6, and marks it ready when it is satisfied the "done when" is met.
4. **Review.** The manager assigns GPT-6.2 Sol and Claude Opus 5.5 at high effort as independent reviewers. Each builds and tests a disposable checkout of the exact head and returns **pass** or **changes needed** with specific findings. Both must pass.
5. **Fix.** Blocking findings go back to the same builder. Each re-check is a new pair of review assignments, repeated until both pass.
6. **Merge.** When both reviewers pass and checks are green, the manager confirms the reviewed head is still current, merges into main, verifies the merge on GitHub, updates the ledger, and reconciles dependent branches.

Keep at most one open work PR per active builder. When the backlog exceeds
that limit, review and merge existing work before opening more PRs.

Limits that prevent the old review loop returning:

- A review checks four things only: the "done when" is met, the result is correct, the change stayed inside its owned paths, and the tests are meaningful. No ratings, no cosmetic requests.
- No cap on rounds (Karl, 11 November 2026): a pull request merges only when both reviewers say it is fine. If either one says something needs fixing, it goes back to the builder, the fix is pushed, and both reviewers review again. This repeats until both pass. One reviewer passing does not outweigh the other's finding, and the manager does not dismiss a reviewer's "needs fixing". The manager does use judgement on **where** a real finding is fixed (Karl, 11 November 2026): a problem in what this pull request changed is fixed in this pull request before it merges; a real problem the review uncovered that this pull request did not cause, or that lies in something it affects elsewhere, is recorded in the ledger as its own chunk and fixed in a separate pull request, and does not hold this one up. Either way the finding is tracked to a fix, never dropped. Reviewers still raise only blocking findings (wrong result, unmet "done when", out-of-scope edit, meaningless test); optional suggestions stay in the backlog.
- A reviewer's optional suggestions are recorded as backlog, not as conditions.

## 3. Keeping chunks apart

The aim is that two open chunks never edit the same file, so merges are trivial.

**Rule 1: declared ownership.** Every chunk lists the paths it may edit. A path
belongs to at most one open chunk. The ledger is the lock table. A builder that
finds it needs a file it does not own stops and asks the manager.

**Rule 2: new work goes in new files.** New capabilities live in new files or
directories. Existing large files are touched only by small, dedicated wiring
chunks.

**Rule 3: hot files are single-file queues.** These files are edited by many
features, so only one open chunk may hold each at a time, and wiring chunks for
them run one after another:

| Hot file | Why |
|---|---|
| `src/studio/service.ts` (3,606 lines) | Every Studio feature |
| `src/mcp/server.ts`, `src/mcp/workspace.ts` | Every agent tool |
| `src/cli/main.ts`, `src/cli/help.ts` | Every command |
| `src/backends/adapter.ts`, `src/behaviour/model.ts` | All checking |
| `src/architecture/store.ts` | Planning storage |
| `web/src/main.tsx` | All Studio screens |
| `package.json`, `package-lock.json` | Every dependency change |
| `docs/support.md`, `docs/decisions.md`, `docs/mcp.md` | Every contract change |

**Rule 4: dependencies are added once, up front.** One early chunk adds every
new npm dependency a wave needs. No other chunk edits `package.json` or the lock file.

**Rule 5: documentation by fragment.** A chunk that changes a contract or
support level writes `docs/changes/<chunk-id>.md` instead of editing
`support.md` or `decisions.md`. At the end of each wave one ledger chunk folds
the fragments into those two files. This keeps the `AGENTS.md` duty to update
them without making them a conflict point.

**Rule 6: tests in new files.** A chunk adds its own test file. Editing a shared
test file is allowed only if the chunk owns it.

**Rule 7: generated files are regenerated, never merged by hand**
(`docs/report.schema.json`, `web/src/generated/`, `dist/`).

**Rule 8: interfaces first.** When several chunks will build against a shared
interface (the language module interface, the storage boundary, the engine
result shape), one chunk lands the interface alone first. Parallel chunks then
depend on it and do not edit it.

**Rule 9: waves.** Chunks are released in waves. Everything in a wave is
disjoint and can run in parallel. A wave's hot-file wiring chunks run in
sequence at its end.

## 4. What a chunk brief contains

Every brief is self-contained, because the builder knows nothing else.

- **Chunk ID and title**, and the mega-plan item it implements.
- **Goal** in one or two sentences, and what is already known or ruled out.
- **Owned paths** (may edit) and **read-only context** (should read).
- **Done when:** one observable criterion, copied or narrowed from the mega plan.
- **Checks to run** (section 6) and the evidence to save under `evidence/<chunk-id>/`.
- **Out of scope:** the nearest things it must not do.
- **Standing rules:** follow `AGENTS.md`; correctness must not depend on machine speed; an incomplete or unsupported analysis is never a pass; no browser use; no further agents; unique scratch directories, never a shared `/tmp` path.
- **Hand-back:** open a pull request against `main` and end with the pull request URL, head commit and check results.

Give each chunk one "done when". Cut work into independently verifiable
pieces that finish in minutes. Split a PR that takes more than an hour.

## 5. Model assignment

- Assign every implementation chunk to Claude Opus 5.5 on the Claude provider at high effort.
- Assign GPT-6.2 Sol on Codex and Claude Opus 5.5 on the Claude provider to review each exact head independently at high effort.
- Run independent reviews in parallel. Use the available builder slots for disjoint work and keep at most one open work PR per active builder.

## 6. Checks

The builder verifies the chunk on the pinned dev server before marking its
draft pull request ready. Reviewers verify the exact head on the pinned dev server.

| Check | Command | When |
|---|---|---|
| Unit tests, fast tier | `npm test` | Stack-branch PRs (skips `test/heavy-tests.txt`) |
| Unit tests, full | `npm run test:full` | PRs into main |
| Formatting | `npm run format:check` | Always |
| Integration tests | `npm run test:backend` | When checking, flows or contracts are touched |
| The chunk's own new tests | named in the brief | Always |
| TLC differential | `node evidence/builtin-checker/differential.mjs` | Stage 2 chunks, until TLC is removed |

A resource-budget timeout in a check is reported as unresolved, never as a pass.
Adding CI is optional and would be its own small chunk.

## 7. Before the first wave

Settled with Karl on 10 November 2026:

1. `AGENTS.md` no longer restricts pushes or delegation. Those restrictions were not Karl's and have been replaced by a pointer to this plan.
2. The planning documents (the mega plan, since kept privately; this file; and the TLC baseline under `evidence/builtin-checker/`) are committed to `main`, so every worktree starts with them.
3. Pull requests are merged on GitHub with a normal merge, not a squash.

4. The original wave used a four-builder ceiling. Follow the current assignment rules in section 5.
5. Trial models and scope files are copied to the git-ignored `evidence/project-fit/trial-models/` for use as regression inputs. They are local to this machine and are not committed.
6. The manager decides almost everything itself and reports briefly (section 10).

## 8. Waves

Only the first two waves are fixed here. Later waves are cut when the earlier
ones have landed, because several mega-plan items are still unverified and their
results change how the next chunks are best divided.

### Wave 0: foundations

| Chunk | Mega-plan item | Owned paths | Done when |
|---|---|---|---|
| W0-2 Dependencies for the code graph | Stage 4 libraries | `package.json`, `package-lock.json` | `web-tree-sitter` and the Go, Rust and Lua grammar packages install cleanly, and one script proves each grammar loads and parses a sample file |

W0-2 also settles the unverified question of whether the runtime and grammar
versions pair correctly. If they do not, the manager stops and reports before Wave 1's graph chunks start.

### Wave 1: six disjoint chunks in parallel

| Chunk | Mega-plan item | Owned paths | Done when |
|---|---|---|---|
| W1-A Ownership disagreement | 1.1 | `src/analysis/ownership.ts`, `src/behaviour/flow.ts`, new `test/ownership-agreement.test.mjs` | Both analyses give the same verdict on `examples/workbench/fulfilment.pym` and restic's first model |
| W1-B Built-in engine core | 2.1, 2.2, 2.3 | New `src/behaviour/explore.ts`, `explore-worker.ts`, `explore-runner.ts`, new tests | Exhaustive search and seeded sampler pass unit tests, including a cancellation test with a readiness handshake; not yet wired into any command |
| W1-C Graph store and language interface | 4.0, 4.1 | New `src/graph/**` except `src/graph/languages/*/` | Store, queries and the language module interface exist with a conformance kit and one toy language proving the interface |
| W1-D Document import | 6.1, 6.3 | `src/shared/document-selection.ts`, `src/architecture/import-policy.ts`, `src/cli/import-summary.ts`, new tests | `.rst`, `doc/` and single files import, and exclusions are listed |
| W1-E Machines and contracts in one file | 7.2 | `src/contracts/document.ts`, `src/contracts/implementation-check.ts`, `src/contracts/manifest.ts`, new tests | restic's unsplit model produces a Go check file; a truly unresolved contract still refuses |
| W1-F Two investigations (report only) | 1.2, 1.3 | `evidence/w1-f/` | Written findings on the review-acknowledgement behaviour and the one TLC trace that failed replay |

W1-D needs one function in the hot file `src/architecture/store.ts` (the folder
reader). It holds that file for the wave; no other Wave 1 chunk touches it.

### Wave 2: after Wave 1 merges

| Chunk | Mega-plan item | Owned paths | Depends on |
|---|---|---|---|
| W2-A Switch `verify` and `simulate` to the built-in engines; run the TLC differential | 2.1 proof, 2.8 | `src/backends/adapter.ts`, `src/behaviour/model.ts` | W1-B |
| W2-B Go language module | 4.3 | New `src/graph/languages/go/**` | W1-C |
| W2-C Rust language module | 4.4 | New `src/graph/languages/rust/**` | W1-C |
| W2-D TypeScript and JavaScript language module | 4.2 | New `src/graph/languages/typescript/**` (reads, does not edit, `src/implementation/`) | W1-C |
| W2-E Storage boundary and `.pymtheg/` layout | 3.1–3.4 | New `src/storage/**`, `src/project/workspace.ts`, `src/studio/recovery.ts`, `src/shared/identity-values.ts` | — |
| W2-F Hints | 7.7, 7.8 | `src/semantic/core.ts`, `src/reporting/explain.ts` | — |
| W2-Z Fold documentation fragments | Rule 5 | `docs/support.md`, `docs/decisions.md`, `docs/changes/` | All Wave 1 merged |

### Later waves (outline; cut in detail when reached)

- **Wave 3:** remove TLC and Quint everywhere (a hot-file chunk that runs alone); per-invariant verdicts, reachability, event-path replay and multi-outcome replay on the engine; automatic sync for the graph.
- **Wave 4:** the join; the explore query; requirement and link writing from CLI and MCP; the agent interface redesign. These are hot-file heavy and mostly sequential.
- **Wave 5:** generated behaviour tests per language; cancel cleanup that depends on state; ownership as a value; async and internal contracts; table-row links; imported sections as records; the save/restart pattern.
- **Wave 6:** Lua as the proof of a clean language add; Node pin; clean-machine install; the six-trial rerun from wiped projects.

## 9. Ledger

The manager keeps this table current. It is the single record of who holds which paths.

| Chunk | Status | Builder | Reviewer | Branch | Pull request | Owned paths held |
|---|---|---|---|---|---|---|
| W0-2 Dependencies | merged | Sol 6.1 | Opus 5.5 | `w0-2-graph-dependencies` | [#1](https://github.com/KarlLivesey/pymtheg/pull/1) | `package.json`, `package-lock.json`, `scripts/grammar-check.mjs` |
| W1-A Ownership disagreement | merged | Opus 5.5 | Sol 6.1 | `w1-a-ownership-agreement` | [#5](https://github.com/KarlLivesey/pymtheg/pull/5) | `src/analysis/ownership.ts`, `src/behaviour/flow.ts`, `test/ownership-agreement.test.mjs` |
| W1-B Engine core | merged | Sol 6.1 | Opus 5.5 | `w1-b-engine-core` | [#2](https://github.com/KarlLivesey/pymtheg/pull/2) | `src/behaviour/explore*.ts`, `test/explore*.test.mjs` |
| W1-E Machines and contracts | merged | Opus 5.5 | Sol 6.1 | `w1-e-mixed-file-contracts` | [#3](https://github.com/KarlLivesey/pymtheg/pull/3) | `src/contracts/document.ts`, `implementation-check.ts`, `manifest.ts`, `test/contracts-mixed-file.test.mjs` |
| W2-A Built-in backend wiring | merged (round 1: both reviewers passed) | Sol 6.1 | Sol 6.1 + Opus 5.5 high | `w2-a-builtin-backend` | [#8](https://github.com/KarlLivesey/pymtheg/pull/8) | `src/backends/adapter.ts`, `src/behaviour/model.ts`, `src/behaviour/explore*.ts`, minimal lines in `src/cli/main.ts` and `src/cli/help.ts`, `evidence/builtin-checker/differential.mjs` |
| W2-B Go language module | merged (17 rounds) | Opus 5.5 | Sol 6.1 + Opus 5.5 high | `w2-b-go-module` | [#12](https://github.com/KarlLivesey/pymtheg/pull/12) | `src/graph/languages/go/**`, `test/graph-go*.test.mjs`, `test/fixtures/graph-go/**` |
| W2-C Rust language module | merged (head 70fbfbee, merge e5865f65; 19 rounds, both reviewers pass under D18) | Sol 6.1 | Sol 6.1 + Opus 5.5 high | `w2-c-rust-module` | [#13](https://github.com/KarlLivesey/pymtheg/pull/13) | `src/graph/languages/rust/**`, `test/graph-rust*.test.mjs`, `test/fixtures/graph-rust/**` |
| W2-D TypeScript/JavaScript language module | merged (head 688b45b7, merge 2dd5966c; 16 rounds; both reviewers passed the same head) | Opus 5.5 | Sol 6.1 + Opus 5.5 high | `w2-d-typescript-module` | [#14](https://github.com/KarlLivesey/pymtheg/pull/14) | `src/graph/languages/typescript/**`, `test/graph-typescript*.test.mjs`, `test/fixtures/graph-typescript/**` |
| W2-K Rust toolchain investigation (evidence only) | merged (7 rounds) | Opus 5.5 | Sol 6.1 + Opus 5.5 high | `w2-k-rust-toolchain-investigation` | [#16](https://github.com/KarlLivesey/pymtheg/pull/16) | `evidence/w2-k/**`, `docs/changes/W2-K.md` |
| W2-L Go toolchain investigation (evidence only) | merged (8 rounds; Opus 5.5 and genuine Sol 6.1 both passed head 94f8cf22) | Opus 5.5 | Sol 6.1 + Opus 5.5 high | `w2-l-go-toolchain-investigation` | [#17](https://github.com/KarlLivesey/pymtheg/pull/17) | `evidence/w2-l/**`, `docs/changes/W2-L.md` |
| W2-B2 Go module fixes from the genuine Sol 6.1 post-merge review of PR 12 (parenthesised receiver gives a wrong definite call; parenthesised struct type loses an implementer and a dispatch target; anonymous struct field gets an unrelated failed-file cause) | merged (head d4223573, merge 9d371b9c; 2 rounds; both reviewers passed the same head) | Opus 5.5 | Sol 6.1 + Opus 5.5 high | `w2-b2-go-fixes` | [#19](https://github.com/KarlLivesey/pymtheg/pull/19) | `src/graph/languages/go/**`, `test/graph-go*.test.mjs`, `test/fixtures/graph-go/**`, `evidence/w2-b/**`, `docs/changes/W2-B.md` |
| W2-P Grammar gaps investigation (valid Go/Rust the tree-sitter grammars reject; no source change; renamed from W2-G, an ID already used by the flow-lowering chunk) | merged (head 901c61d0, merge 202dd45f; 3 rounds, both reviewers pass) | Opus 5.5 | Sol 6.1 + Opus 5.5 high | `w2-g-grammar-gaps` | [#24](https://github.com/KarlLivesey/pymtheg/pull/24) | `evidence/w2-p/**`, `docs/changes/W2-P.md` |
| W2-C2 Rust recall: macros (std statement macros no longer opaque; textual macros into child files; cross-crate `#[macro_export]`) | merged (head b1422a3b, merge 644d10b2; 2 rounds, both reviewers pass; Rust module version 23; Vector +5,494 links, 0 retargets; cross-crate macro exports deferred) | Sol 6.1 | Sol 6.1 + Opus 5.5 high | `w2-c2-rust-macro-recall` | [#22](https://github.com/KarlLivesey/pymtheg/pull/22) | `src/graph/languages/rust/**`, `test/graph-rust*.test.mjs`, `test/fixtures/graph-rust/**`, `evidence/w2-c2/**`, `docs/changes/W2-C2.md` |
| W2-E Storage boundary and `.pymtheg/` layout (3.1, 3.2, 3.4 first; 3.3 if it fits) | merged (head d42e18b1, merge 480f16d6; 2 rounds, both reviewers pass; 3.3 deferred) | Sol 6.1 | Sol 6.1 + Opus 5.5 high | `w2-e-storage-boundary` | [#20](https://github.com/KarlLivesey/pymtheg/pull/20) | `src/storage/**`, `src/project/workspace.ts`, `src/studio/recovery.ts`, `src/shared/identity-values.ts`, `test/storage*.test.mjs`, minimal call sites |
| W2-F Hints (7.7, 7.8) | merged (head 7d4000bf, merge 408d461b; 4 rounds, both reviewers pass) | Opus 5.5 | Sol 6.1 + Opus 5.5 high | `w2-f-hints` | [#21](https://github.com/KarlLivesey/pymtheg/pull/21) | `src/semantic/core.ts`, `src/reporting/explain.ts`, `test/hints*.test.mjs` |
| W2-M Graph core robustness (analysis stored in pieces; failed files stored, not re-parsed; broken-file report API; module input isolation) | merged (head `a8f496f9`, merge `d367bd4b`; 3 rounds, both passed) | Sol 6.1 | Sol 6.1 + Opus 5.5 high | `w2-m-graph-core-robustness` | [#23](https://github.com/KarlLivesey/pymtheg/pull/23) | `src/graph/*.ts` (core only, module interface source-compatible), `test/graph-core-robustness*.test.mjs` |
| W2-E2 Stable IDs and recorded history (3.3) | merged (head 532f2e2c, merge 50099f06; 2 rounds, both reviewers pass; first slice of 3.3) | Sol 6.1 | Sol 6.1 + Opus 5.5 high | `w2-e2-ids-history` | [#25](https://github.com/KarlLivesey/pymtheg/pull/25) | `src/storage/**`, `src/shared/identity-values.ts`, `src/project/workspace.ts`, `test/storage-identity*.test.mjs`, minimal call sites in `src/architecture/store.ts`, `src/studio/service.ts` |
| W2-Q Skipped Rust real-compiler contract test (find the cause; make it run or skip with a precise reason) | merged (head 2aa73ece, merge c332e511; 2 rounds, both reviewers pass; backend suite now 97/97 with no skip) | Opus 5.5 | Sol 6.1 + Opus 5.5 high | `w2-q-rust-contract-skip` | [#26](https://github.com/KarlLivesey/pymtheg/pull/26) | `test/contracts-regeneration.integration.mjs` and the Rust contract compile helpers it uses |
| W2-S Vendored grammar route + patched Go grammar (v0.25.0 + #202 + #198, built from pinned source, checksum checked in) | merged (head e95ad14f, merge b65a1e14; 2 rounds, both reviewers pass; Go module version 23) | Opus 5.5 | Sol 6.1 + Opus 5.5 high | `w2-s-vendored-go-grammar` | [#28](https://github.com/KarlLivesey/pymtheg/pull/28) | `grammars/**`, `src/graph/languages/go/index.ts` (wasm path), `scripts/grammar-check.mjs`, `test/graph-go*.test.mjs`, `test/grammar-vendored*.test.mjs` |
| W2-T Deterministic process tests (two load-sensitive tests: intermittent failure and a 36-minute hang) | merged (head `41c62a40`, merge `18b9d692`; 2 rounds, both passed) | Sol 6.1 | Sol 6.1 + Opus 5.5 high | `w2-t-process-tests` | [#27](https://github.com/KarlLivesey/pymtheg/pull/27) | `test/process.test.mjs`, `test/implementation-process.test.mjs`, the process-management sources they exercise |
| W2-U TypeScript extraction crash (4 valid files in this repo crash the extractor; internal errors must not read as invalid code) | merged (head dfecbf67, merge ffb7fedb; 2 rounds, both reviewers pass; TypeScript module version 16) | Opus 5.5 | Sol 6.1 + Opus 5.5 high | `w2-u-typescript-extraction-crash` | [#29](https://github.com/KarlLivesey/pymtheg/pull/29) | `src/graph/languages/typescript/**`, `test/graph-typescript*.test.mjs`, `test/fixtures/graph-typescript/**` |
| W2-Z Fold documentation fragments (support matrix, decision ledger, runtime map, old paths; merged chunks only) | merged (head `3b744b3d`, merge `321ce82d`; 4 rounds, both passed) | Opus 5.5 | Sol 6.1 + Opus 5.5 high | `w2-z-fold-docs` | [#30](https://github.com/KarlLivesey/pymtheg/pull/30) | `docs/support.md`, `docs/decisions.md`, `docs/runtime-map.md`, `docs/project-init.md`, `docs/studio.md`, `docs/output-plugins.md`, `README.md` (false statements only) |
| W2-V Patched Rust grammar (v0.24.2 + #319 #271 #317 #312 #283 #281; `&raw`, `unsafe extern`, `#[cfg]` on struct-pattern fields) | merged (head `21c3ffdc`, merge `25b102e9`; 3 rounds, both passed; Rust module version 25; Vector unreadable files 11 → 3; own patches for `raw` and `safe`) | Opus 5.5 | Sol 6.1 + Opus 5.5 high | `w2-v-vendored-rust-grammar` | [#31](https://github.com/KarlLivesey/pymtheg/pull/31) | `grammars/rust/**`, `grammars/build.mjs`, `src/graph/languages/rust/parse.ts` (grammar location only), existing Rust tests using `&raw` as the unreadable input, `test/graph-rust-grammar*.test.mjs` |
| W2-C3 Rust recall 2 (`no_std` soundness fix; `tracing`/`log`/`metrics`/`anyhow` macros no longer opaque; cross-crate `#[macro_export]` if room) | merged (head `fc0397bf`, merge `06803005`; 2 rounds, both passed; Rust module version 24; Vector +260 definite links, 0 withdrawals, 0 retargets) | Sol 6.1 | Sol 6.1 + Opus 5.5 high | `w2-c3-rust-macro-recall-2` | [#32](https://github.com/KarlLivesey/pymtheg/pull/32) | `src/graph/languages/rust/**` except grammar location; NEW Rust test files only |
| R1-A Remove TLC, Quint and every Java dependency (2.9; release item 1) | merged (head `b501d387`, merge `3ca28a9d`; 2 rounds, both passed; no Java, TLC or Quint anywhere; Node `>=24`; `exhaustive` field in behaviour JSON) | Opus 5.5 | Sol 6.1 + Opus 5.5 high | `r1-a-remove-tlc-quint` | [#37](https://github.com/KarlLivesey/pymtheg/pull/37) | backends, behaviour lowering, `doctor`, CLI/Studio/MCP status text (TLC/Quint lines only in hot files), `package.json`, tests gated on the TLC jar, user docs |
| R1-B Clean project initialisation, including this repository (legacy folders are dead data; release item 2) | merged (head `665287c0`, merge `b624fdca`; 2 rounds, both passed) | Sol 6.1 | Sol 6.1 + Opus 5.5 high | `r1-b-clean-init` | [#35](https://github.com/KarlLivesey/pymtheg/pull/35) | `src/storage/**`, `src/project/workspace.ts`, init lines in `src/cli/main.ts`, first-run wording in `src/cli/help.ts`, `docs/project-init.md`, `test/project-init*.test.mjs` |
| R1-C MCP: code-graph tools over `src/graph/commands.ts`; an MCP-only session writes and checks a `.pym` design; `docs/mcp.md` true (release item 3) | merged (head `001b54eb`, merge `5dc81b92`; 2 rounds, both passed; MCP tools `code_graph` and `graph_result`; one call per warm query) | Sol 6.1 | Sol 6.1 + Opus 5.5 high | `r1-c-mcp-graph` | [#40](https://github.com/KarlLivesey/pymtheg/pull/40) | `src/mcp/**` (TLC/Quint lines belong to R1-A), `test/mcp-graph*.test.mjs`, `docs/mcp.md`, `docs/changes/R1-C.md` |
| R1-D Requirement-to-symbol links, minimal join (create/remove/list/check from CLI; functions exported for the MCP wrapper; states ok/changed/moved/missing/unverifiable; release item 3) | merged (head `3bbfb436`, merge `03a28509`; 4 rounds, both passed; `pymtheg link` on main) | Opus 5.5 | Sol 6.1 + Opus 5.5 high | `r1-d-requirement-symbol-links` | [#38](https://github.com/KarlLivesey/pymtheg/pull/38) | new code-links module in the planning area, NEW `src/cli/link.ts`, dispatch/help lines in `src/cli/main.ts`/`help.ts`, additive planning-store schema, new tests, `docs/changes/R1-D.md` |
| R1-F Clean-machine acceptance harness (containers on the dev server: Node only, no Java/Go/Rust; packed tarball; init, check, verify, simulate, graph, MCP, Studio server; gap list) | merged (PR 41, head 9840076f; 466 pass, 0 known gaps, 0 fail, exit 0; requirement links over MCP required; self-test catches 30 sabotages) | Opus 5.5 | Sol 6.1 + Opus 5.5 high | `r1-f-clean-machine-acceptance` | [#41](https://github.com/KarlLivesey/pymtheg/pull/41) | NEW `scripts/acceptance/**`, `test/fixtures/acceptance/**`, `docs/changes/R1-F.md`, `evidence/r1-f/**` |
| W3-L2 Go toolchain opt-in wired into `pymtheg graph` (settings read by `src/graph/commands.ts`; state in index/status output; toolchain-decided links marked) | merged (head `42a3ae8f`, merge `a69ff571`; 2 rounds, both passed) | Opus 5.5 | Sol 6.1 + Opus 5.5 high | `w3-l2-toolchain-wiring` | [#42](https://github.com/KarlLivesey/pymtheg/pull/42) | `src/graph/commands.ts`, `src/graph/command-*.ts`, `src/cli/graph.ts` output, `test/graph-command-toolchain*.test.mjs` |
| W3-M2 Warm queries with failed files do not re-index (content failures stored for TypeScript/JavaScript too; completion record trusts stored failures; found by the PR 40 review on Vector) | merged (head `b878f1e2`, merge `4a7ca9b8`; 1 round, both passed; TypeScript module version 17; Vector warm query about 350 s → about 1 s) | Sol 6.1 | Sol 6.1 + Opus 5.5 high | `w3-m2-stable-failures` | [#43](https://github.com/KarlLivesey/pymtheg/pull/43) | `src/graph/indexer.ts`, `store.ts`, `commands.ts`, `command-*.ts`, TypeScript module if needed, `test/graph-stable-failures*.test.mjs` |
| R1-H Packaging and licence inventory (unused runtime dependencies; install-script warnings; SQLite experimental warning on Node 24.0/25; suite clean on Node 25 and 26; SIGINT/SIGTERM stop servers; generated licence inventory and third-party notices shipped in the tarball; allow-list test) | merged (PR 45, head 84368613, merge e765ec98; 103 shipped components: 98 MIT, 3 Apache-2.0, 1 BSD-3-Clause, 1 ISC; 18 provenance notes for the owner; install 134 → 11 packages; package ships 10 user docs; `"license": "MIT"`) | Opus 5.5 | Sol 6.1 + Opus 5.5 high | `r1-h-packaging-licences` | [#45](https://github.com/KarlLivesey/pymtheg/pull/45) | `package.json`, `package-lock.json`, bin entry/signal handling, NEW `scripts/licences/**`, `THIRD-PARTY-NOTICES`, new tests, `docs/changes/R1-H.md` |
| R1-C2 Requirement links over MCP (tools over `src/architecture/code-links.ts`; server stays responsive under a held lock; four small link-library fixes from review; after PR 40: toolchain marker in MCP graph answers, findings in the first `check_design` response; release item 3) | merged (head 4eb91092, merge 4e45c1c8; 1 round plus a Sol re-check after the K4 ruling) | Sol 6.1 | Sol 6.1 + Opus 5.5 high | `r1-c2-mcp-links` | [#44](https://github.com/KarlLivesey/pymtheg/pull/44) | NEW `src/mcp/links.ts`, one registration line in `src/mcp/server.ts`, listed fixes in `src/architecture/code-links.ts`, `test/mcp-links*.test.mjs`, `docs/mcp.md`, `docs/changes/R1-C2.md` |
| W2-C4 Rust recall 3 (inert derive helper attributes — the 10,012 links withheld on Vector; tail-position macros not opaque) | merged (head `ba2fcc4e`, merge `4a38ef6f`; 1 round, both passed; Rust module version 26; Vector +3,654 definite links, 0 withdrawals, 0 retargets) | Sol 6.1 | Sol 6.1 + Opus 5.5 high | `w2-c4-rust-recall-3` | [#36](https://github.com/KarlLivesey/pymtheg/pull/36) | `src/graph/languages/rust/**` except grammar loading; NEW `test/graph-rust-recall-4*.test.mjs` and new fixture files; `evidence/w2-c4/**`; `docs/changes/W2-C4.md` |
| W3-G `pymtheg graph` command (index, status, search, symbol, callers, callees, path, impact, file; `--json`; automatic sync; failed files always named) | merged (head `fbc1a830`, merge `d425df89`; 2 rounds plus a Sol re-check of the manager's `-shm` ruling; both passed) | Sol 6.1 | Sol 6.1 + Opus 5.5 high | `w3-g-graph-command` | [#34](https://github.com/KarlLivesey/pymtheg/pull/34) | NEW `src/graph/commands.ts`, NEW `src/cli/graph.ts`, dispatch lines in `src/cli/main.ts` and `src/cli/help.ts`, additive queries in `src/graph/store.ts`, `test/graph-command*.test.mjs`, `test/fixtures/graph-command/**`, `evidence/w3-g/**`, `docs/changes/W3-G.md` |
| W3-L Go toolchain-backed links, opt-in (D16, D17; offline, cgo off, one configuration; implements W2-L) | merged (head `d52f86b8`, merge `1217a0ad`; 3 rounds, both passed; Go module version 25; restic definite links 39,918 → 40,895 with the opt-in, 0 disagreements; off by default) | Opus 5.5 | Sol 6.1 + Opus 5.5 high | `w3-l-go-toolchain-links` | [#33](https://github.com/KarlLivesey/pymtheg/pull/33) | `src/graph/languages/go/**`, `test/graph-go-toolchain*.test.mjs`, `test/fixtures/graph-go-toolchain/**`, `evidence/w3-l/**`, `docs/changes/W3-L.md`; additive-only core changes, listed in the PR |
| W3-P Index speed and memory investigation (evidence only: where Vector's ~21 minutes and ~5 GB go; ranked, measured plan) | PR open; review deferred until the release chunks land (evidence only, not on the release path) | Opus 5.5 | Sol 6.1 + Opus 5.5 high | `w3-p-index-performance-investigation` | [#39](https://github.com/KarlLivesey/pymtheg/pull/39) | `evidence/w3-p/**`, `docs/changes/W3-P.md` |
| W2-K2 corrections to the merged Rust toolchain investigation (from the genuine Sol 6.1 post-merge review: stable rustdoc gives `implements`; "68 locations" misdenominated) | merged (6 rounds; Opus 5.5 and genuine Sol 6.1 both passed head 2e852927) | Opus 5.5 | Sol 6.1 + Opus 5.5 high | `w2-k2-corrections` | [#18](https://github.com/KarlLivesey/pymtheg/pull/18) | `evidence/w2-k/**`, `docs/changes/W2-K.md` |
| W2-I Graph core speed and kit hardening | merged (round 3: both reviewers passed) | Sol 6.1 | Sol 6.1 + Opus 5.5 high | `w2-i-graph-core-speed` | [#11](https://github.com/KarlLivesey/pymtheg/pull/11) | `src/graph/*.ts` (core only, interface frozen), `test/graph-core*.test.mjs` |
| W2-J Production-discovery test allows real languages (A10) | merged (round 1: both reviewers passed) | Opus 5.5 | Sol 6.1 + Opus 5.5 high | `w2-j-discovery-test` | [#15](https://github.com/KarlLivesey/pymtheg/pull/15) | `test/graph-review.test.mjs` (the A10 test only) |
| W2-G Flow lowering must not change its input (B106) | merged (round 1: both reviewers passed) | Opus 5.5 | Sol 6.1 + Opus 5.5 high | `w2-g-flow-lowering-pure` | [#9](https://github.com/KarlLivesey/pymtheg/pull/9) | `src/behaviour/flow.ts` only (`model.ts` stays with W2-A) |
| W2-H Link baseline versus real review (1.2) | merged (round 2: both reviewers passed; `web/src/PlanEditor.tsx` and `web/src/LinkedTargetComparison.tsx` added to its paths) | Opus 5.5 | Sol 6.1 + Opus 5.5 high | `w2-h-link-baseline` | [#10](https://github.com/KarlLivesey/pymtheg/pull/10) | `src/studio/service.ts`, plus `src/architecture/schema.ts`, `src/architecture/work.ts`, `src/implementation/plan-hash.ts` (taken by the builder without asking; accepted by the manager, no other chunk held them) |
| W1-C Graph store and interface | merged (round 2: both reviewers passed) | Sol 6.1 | Sol 6.1 + Opus 5.5 high | `w1-c-graph-store-interface` | [#7](https://github.com/KarlLivesey/pymtheg/pull/7) | `src/graph/**` except `languages/*/` |
| W1-D Document import | merged (round 3: both reviewers passed) | Sol 6.1 | Sol 6.1 + Opus 5.5 high | `w1-d-document-import` | [#4](https://github.com/KarlLivesey/pymtheg/pull/4) | `src/shared/document-selection.ts`, `src/architecture/import-policy.ts`, `src/cli/import-summary.ts`, `src/architecture/store.ts`; extended on request to `src/architecture/model.ts`, `heading-identities.ts`, `headings.ts` (minimal RST section wiring; no other chunk holds them) |
| W1-F Two investigations | merged (evidence only, merged by the manager without a separate review; the fix chunks get reviewed) | Opus 5.5 | — | `w1-f-investigations` | [#6](https://github.com/KarlLivesey/pymtheg/pull/6) | `evidence/w1-f/` |

Each chunk also owns its own `evidence/<chunk-id>/` folder and `docs/changes/<chunk-id>.md`.

Status values: cut, building, in review (round 1 or 2), changes needed, merged, escalated, dropped.

## 10. Deciding and reporting

The manager is expected to decide nearly everything itself: how to cut chunks,
who builds and reviews, how to resolve a clash, when to narrow or reassign a
chunk, and how to handle a failed assumption. Decisions are recorded in the
ledger or a chunk's change note, not sent to Karl for approval.

Karl is asked only for a major decision the manager cannot work out: one that
changes what the product is or does (a mega-plan decision), loses work, or needs
a removal he has not asked for. Other chunks keep running while it is open.

Reports to Karl are short:

- a few lines of progress when something lands or changes state;
- a brief summary at the end of each wave: what merged, what is next, anything decided on his behalf that he might want to know.

Backlog from reviews (not conditions): W0-2 — the grammar packages declare a `node-gyp-build` install hook; install stays compiler-free only while hooks are not run (`--ignore-scripts`, or npm 12 leaving them unapproved). Never add them to `allowScripts`. Stage 8 clean-machine install must cover this, including older npm that runs hooks by default.

Backlog from W1-E (wiring, hot files, for a later CLI/MCP chunk): `src/cli/main.ts:653-657` plain `scaffold --mode contracts` on a mixed file still prints the machine as omitted and exits 2; saving a contract baseline (`src/cli/main.ts:589`, `src/mcp/server.ts:793`) still counts machines as missing coverage. Both can use the new `isNotContractMaterial` helper.

Environment note: Go is not installed on the build machine (Rust and Java are), so tests that compile emitted Go checks are skipped or fail the same way on `main`. Those results are unresolved, not passed.

Backlog from W1-B review: a worker that never posts `ready` makes the cancellation test hang rather than fail (add a test-level timeout); `explore()` could cross-check indexed misses against an unindexed step as a second guard. For W2-A.

Backlog from W1-A: a cancel handler that *calls* an operation with an already handed-off resource (while another is still owned) is flagged by the static check but not the behavioural check. Strict-side mismatch, predates W1-A; follow-up with the state-dependent cancel cleanup chunk (7.3).

Backlog from W1-A review: runtime ownership validation at invocation boundaries (the declared residual mismatch); keep ownership/lifecycle correlation across static branch joins (conservative `O004` on an idempotent branch model); behavioural preflight should preserve unresolved cancellation settlement summaries. All for the 7.3 chunk.

Wiring backlog from W2-A (hot files): MCP and Studio still select the external engines explicitly at `src/mcp/workspace.ts:185` and `src/studio/service.ts:3392` (legacy tool availability at `service.ts:3207-3208`); switch to the built-in backend in the Wave 3 removal chunk.

Review rule change (Karl, 11 November 2026): every pull request needs one Sol 6.1 review and one Opus 5.5 high review, both passing. PRs 1, 2, 3, 5 and 6 were merged earlier on a single medium review; each gets the missing reviews after the fact, and any finding becomes a fix chunk. Review briefs are kept locally in the git-ignored `evidence/project-fit/review-briefs/`.

Backlog from W2-G: B106 covers two different failures (the pre-run identity check and a real failed replay); give the check its own code in `adapter.ts` in the Wave 3 removal chunk. Observation: two Quint tests stopped on "Explicit checker budget exhausted" on `main` while the machine was busy with other builds, so some existing backend tests depend on machine load; they go when Quint is removed.

Backlog from W1-C review: a grammar `.wasm` kept inside a language folder is not copied to `dist/` by the build, so a language bringing its own grammar file needs a build change; for now grammars come from npm packages (dependency chunk).

Backlog from W1-D review: include patterns such as `.`, `docs/./sub`, `docs//sub` silently match nothing (normalise or reject); error wording at exactly 4096 documents changed. For the import wiring chunk.

Backlog from W1-D round 3 (for the import wiring chunk, W3 import follow-up): RST field lists, line blocks and doctests followed directly by an adornment line become false headings; single-character RST titles are missed; `Generics declared:` parsing now also runs on `.rst`; a symlinked single file is imported under the target's name; `docs/*` also selects nested files (document it); error wording at exactly 4096 documents.

Backlog from W2-A review, for the Wave 3 removal chunk: a worker or engine error in the built-in backend is reported as `incomplete` (exit 2) where an external backend crash is `failed` (exit 3), so a broken run looks like a budget-limited one — give it its own failed state; `--backend`/command combinations (`verify --backend quint`, `simulate --backend tlc`, `--state-budget` silently ignored) disappear with the old backends; plain-text `simulate` output should read as a sampled result, not `complete`; stale text in `evidence/w2-a/compare.mjs`. Explained: TLC state counts exceed built-in counts because the generated TLA+ carries an `eventId` variable no guard or invariant reads; reachable source states are identical.

Backlog from W2-H: `web/src/PlanEditor.tsx:381` shows no "before" version for a link that has only a baseline (UI chunk); `docs/decisions.md:542` and `docs/runtime-map.md:459` describe the old review behaviour (fold in with W2-Z).

From W1-C round 2: core resolution is quadratic (800 files / 8k symbols: about 21 s to index and to re-index unchanged); fixed in W2-I without changing the interface. Note for W2-D: a `tsconfig` that `extends` a file under `node_modules` cannot be captured (never walked).

Backlog from W2-H review: a proposal's link is baselined at the save's base revision, not its `originRevision`; if the two differ a change in between is hidden. For a later planning chunk.

Backlog from W2-G review: in `test/flow-lowering-pure.test.mjs` the "keep the execution assumption" test checks `p.name` where properties have `source`, so half of it is always false (fix in the Wave 3 removal chunk, which holds the behaviour files). Separate small chunk needed: `test/process.test.mjs` "timeout and cancellation terminate group" hung for 32 minutes at 0% CPU under heavy machine load with its middle process left alive; passes alone. A test that can hang is a defect whatever the load.

From W2-B: core test `A10` in `test/graph.test.mjs` asserts production discovery returns no language, so it fails as soon as any real language module exists (affects Go, Rust and TypeScript). Fix: assert `toy` is not offered. The test is in `test/graph-review.test.mjs`, which no chunk held, so it is its own small chunk, W2-J.

Interface additions wanted after the three modules land (one additive chunk, existing modules unaffected): a symbol that spans several files (a Go package; its ID currently depends on one chosen file); a candidate list of one, and "or something outside the project"; a recorded reason for an unresolved link.

From W2-D: "one bad `tsconfig` fails every TS/JS file" turned out NOT to need an interface change (per-file failed results already exist); fixed in W2-D itself.

Backlog from W2-B review: `implements` does not expand type aliases when comparing method signatures (a conservative miss, not a wrong link).

Backlog from W2-C review: a Rust glob import's own link is always unresolved; it could link to its module.

Backlog from W2-D review: TypeScript module augmentation (`declare module "./orig"`) turns imports of that module into candidate sets of the augmentation plus the real module.

Follow-up chunk from W2-H round 2 (cut after the language modules, with the link-writing work of Stage 5): (1) an API edit that drops a stored review baselines those links at the edit's starting revision, which hides a change already reported against the review — use the dropped review or origin revision instead (API-only; the UI cannot drop a review); (2) retargeting a link in the editor draft loses its comparison base (`web/src/PlanEditor.tsx:382`); (3) raw document saves and imports can still add links with no baseline or carry any `linkReviewRevision`; (4) any API client can claim a review by naming a real revision — no server-issued token as source links have; (5) an empty-string `linkReviewRevision` is accepted as no review.

From W2-D round 3, for the interface additions chunk: a module cannot request specific context files discovered during analysis (a `tsconfig` that `extends` `./base.json` — a name outside the context patterns — leaves its files partial).

Backlog from W2-I review: within one indexing run every module's `resolve` is given the same `files`/`symbols`/`links` arrays (nested `data` shared), so a module that mutates them could affect later modules in that run; same on `main` before. Decide whether to copy or freeze, with the interface additions chunk. Known limit, documented: the operation counters do not see a quadratic step written as an index-based loop, `includes` or `indexOf`.

Rule adopted for all language modules (from the W2-B and W2-D reviews, 11 November 2026): a candidate set must be honest about completeness. A closed set contains every possible target. A set that cannot be complete (a type outside the project could be the target, or the receiver's type is unknown) is either unresolved with the known targets kept, or marked open with the reason on the link; it still lists every project target. Carry this into the interface additions chunk as a first-class field. Sharpened after W2-B round 4: "open" excuses only targets outside the project; a set is closed only when provably complete and every member provably possible; a member that is possible but unproven may appear only in an open set; a visibility rule alone (an unexported interface method) does not prove closure when an outside package can import the package and embed an implementer.

Backlog from W2-C round 2: a later inner Rust macro definition blocks lookup of an earlier outer macro before the inner one is active; impl identities omit the where-clause (ordinals distinguish them); `<T as Trait>::f` is looked up through an empty path.

Follow-up chunk from W2-D round 4 (after the interface additions chunk): narrow the TypeScript `incomplete-config` rule. Today a config whose `extends` base cannot be captured (a package preset such as `@tsconfig/node20`, very common) leaves almost every cross-file link unresolved: on BullMQ with such a preset, 32,267 links become `incomplete-config` and non-`contains` resolved links fall 86%. Honest, never wrong, but sparse. Two parts: (1) interface addition so a module can request a base file it discovers; (2) a narrower sound rule — relative specifiers that resolve identically under every resolution mode, with no suffix variant captured, stay definite, as do calls and members through such settled bindings. Also: reason propagation for computed outer calls (`it.each(...)()`).

Backlog from W2-D round 5: AMD modules (`define(function (require, exports, module) {…})`) are not modelled; their `require('./b')` is reported as a call to the local parameter and the import is unresolved (on `requirejs`, 133 of 406 files). Add AMD linking only if a target project needs it.

Backlog from W2-B round 6 (lost resolutions, not wrong ones): `true().M()` with a user-declared `func true() T`; `v := l{}; v.M()` on a function-local struct type; fields of anonymous struct types reached through a range variable.

Backlog from W2-B round 7: values of local types are opaque (`var v lt; v.M()` unresolved; no `references` link from `var y lt`); an exported `type P *a` opens sealed sets though a defined pointer type cannot be embedded; a struct embedding a local defined type over an interface opens an otherwise closed set.

Rule adopted for all language modules (from W2-B round 8): nothing recovered from inside a syntax-error region, or from a declaration whose own header contains one, may support a definite link or a closed candidate set anywhere in the project; such structure is unknown. Agents index working trees mid-edit, so partial files are routine. Check the Rust and TypeScript modules against this. Made exact (manager, W2-D round 7): a declaration's existence and name may be linked when its name token is intact; its recovered structure (members, parameters, return type, heritage, type parameters) may support a definite link only from parts wholly before the first syntax error inside that declaration; anything at or after it is unknown and yields an unresolved link with the would-be target kept. One broken declaration must not degrade unrelated intact ones.

Backlog from W2-C round 3: cross-file use of project `macro_rules!` macros is unresolved (1,056 invocations in Vector); an external glob beside a project glob makes a name uncertain; an inherent `fn f(self)` on a `Copy` type called through `&mut` is filtered out; generic substitution, trait-in-scope precision and custom receiver types are conservative.

Backlog from W2-B round 9: one broken spec in a Go `type ( … )` group makes the intact specs of that group unknown (safe, limited to the group); `func (b) () {}` is accepted as clean by the grammar.

Decision (manager, 11 November 2026, W2-B round 10), for all language modules: when a file is so broken that the parser may have lost declarations, correctness must not depend on recovering them from text. Layer 1, sound and with no scanning: that file's package (or the language's equivalent unit of name scope) is treated as possibly containing unseen declarations — members declared intact stay definite; promoted or otherwise shadowable lookups, names that resolve outside the unit, and completeness of any set those types could join become uncertain. Layer 2, precision only: recovered names may add candidates, keep IDs stable and produce diagnostics, but never make a link definite or a set closed, and never take an intact symbol's ID.

Follow-up chunk (after the language modules merge): sharpen the lossy-file base rule for Go. Measured on restic, one mid-edit file costs its package 100-966 resolved links (e.g. a struct truncated at the end of a file in `internal/restic` loses 100 `implements` links because an unseen declaration could shadow a predeclared type named in a signature). Sound but blunt.

For the Go lossy-rule follow-up chunk, the three sharpenings a reviewer named (all decidable from the tree): treat a name as possibly unseen only if it appears as an identifier inside a lossy region; apply the same bound to promoted-member shadowing; allow a one-candidate open set so a reference to a swallowed type is "possibly this".

From W2-B round 12, for the lossy-rule sharpening chunk: Go name-only `receiver-type-unknown` candidate sets with a member in a lossy package do not list `declarations-may-be-unseen` as a second reason (26 sets on the broken restic variant). Reason only; targets and openness are right. Also noted: an `import` after another declaration is accepted without making the file lossy (meaning intact).

Backlog from W2-B round 12: a Go file under a build constraint whose package name conflicts with the directory's unconstrained files is not detected as a conflict (needs constraint evaluation to tell `ignore` from a real tag).

Backlog from W2-B round 13: Go build constraints that are equivalent but spelled differently (`a && b` vs `b && a`, `// +build`) are not compared; `exclude` of the main module's required version is ignored; in a lossy package the same `q.S` written twice becomes unknown when `S` is unseen (precision only); a two-name directory's import is unresolved where an open set of the two packages would say more.

Follow-up for the lossy-rule sharpening chunk, from W2-D round 10: the TypeScript open-scope rule is sound but costly when one file is broken. On BullMQ one syntax error in `class Job` withholds 2,030 links, 1,618 of them names imported through barrels that `export *` from the broken file (only names another `export *` could also supply can really be shadowed). On requirejs one broken script withholds 407 calls to script-declared globals. Errors that lose no text (a legacy octal literal `0777`) open a file needlessly. Sharpen all three.

Decision D16 (Karl, 11 November 2026), amending D8: a language's own default build chain may be required to index it. Consequences for the build:

- The hand-written Go and Rust modules (W2-B, W2-C) become the no-toolchain fallback. They stay sound and stop chasing precision: mega-plan Stage 4 only ever asked for structure-level accuracy there (direct calls and imports definite; calls through interfaces, traits, generics and macros may be candidates or unresolved). Where review keeps finding wrong definite links in a hard area, the area is downgraded to candidates with the would-be target kept, not re-proved. First application: Go `implements` links and closed dispatch sets (type identity).
- Precision for Go and Rust comes from new chunks that ask the language's own toolchain: W2-K investigation (Rust: what `cargo`/`rustc` alone can supply, and what `rust-analyzer` adds if present), then a Go chunk using the `go` toolchain's standard-library type checker (blocked until Go is installed on the build machine), then the Rust equivalent. Tools outside the default build chain (`rust-analyzer`, `gopls`) are optional extras unless Karl says otherwise.
- Mega-plan line "Considered and not used: … rust-analyzer (need language toolchains)" is superseded by D16; fold into the docs chunk (W2-Z).

Broken-file policy for TypeScript (manager, W2-D round 10): an unseen declaration in any broken file can merge into or augment almost anything in a TypeScript program, so per-link proof either withholds most of the graph or needs hand-written propagation. Policy: links directly touching unreadable text are withheld (`partial-declaration`, target kept); every other link in a program that contains a partial file is reported as the compiler resolved it and carries the assumption `no-unseen-declarations`. Idea for the sharpening chunk: an unseen declaration can only introduce names that occur as identifier tokens in the unreadable text, so a link whose names do not occur there can be proven unaffected and lose the flag.

Rule from Karl (11 November 2026), for all language modules — supersedes the "would-be target kept" outcome for syntax errors and the W2-D round 7 "name linkable when the name token is intact" form: unreadable code is invalid code, and invalid code has failed. A declaration that contains a syntax error is not a link target. A link whose site lies in unreadable text, or whose target would be an invalid declaration or something reached through one, is FAILED: recorded `unresolved` with reason `invalid-code`, the name kept, and no target, candidate or would-be target. "Probably this, unverified" with the target named is reserved for valid code whose resolution needs information the module lacks. Granularity, settled by Karl the same day ("the target is the file and the file is invalid so what target?"): the unit is the FILE. A file with any syntax error is reported failed and contributes no symbols and no links; a link from a valid file into it is failed. All machinery for salvaging broken files (lexical recovery, untrusted spans, open member lists, per-declaration trust) is deleted from the three modules. What remains is the sound base: a failed file's package, crate or program may contain unseen declarations. For the interface additions chunk: make "failed" a first-class link outcome.

Also from Karl (11 November 2026): a failed link says why — "these imports are broken because the file they import is broken". Each `invalid-code` link records the failed file(s) that caused it (`data.cause`), as a cause, never as a target. Wiring backlog for the CLI, MCP and Studio: say that a file is broken, and on a failed link that it failed because that file is broken. Karl: that is the most these surfaces need to do; no further breakdown or impact view.

From W2-B round 14, for the sharpening chunk: (1) in a Go package with a failed file, builtin calls such as `len` are reported `invalid-code` because the failed file might declare the name; an assumption flag (as TypeScript's `no-unseen-declarations`) would say more. (2) The tree-sitter Go grammar rejects some valid Go (restic `status_test.go`: a user-declared `new(…)`), which now fails the whole file; keep a list of such constructs per language and decide whether to patch, work round or accept.

From W2-B round 14. For the interface additions chunk: the core re-parses a failed file on every index (`src/graph/indexer.ts:184-190`), so a project with a broken file is never an all-unchanged re-index; store failed results like any other. For the Go toolchain chunk: the tree-sitter Go grammar accepts some text the compiler rejects (`func F(a int, string) {}`, `go func(){}` with no call, `defer 1`, `"abc\q"`, `package _`); the toolchain's own parser becomes the authority on what is a syntax error. Rule adopted for all modules: a failed-file cause propagates — a link that depends on a lookup ending in `invalid-code` is itself `invalid-code` with the same cause, never a fallback candidate set.

Backlog from W2-D round 11: JavaScript early errors that the TypeScript compiler suppresses for JS files without `checkJs` (`let let = 1`, top-level `return`) leave the file clean although Node rejects it.

Ruling for the no-toolchain modules (manager, W2-B round 15): links are required to be right for code that compiles. A definite link on an expression the language's type checker rejects is outside the contract; the modules are not type checkers. A wrong definite link in a program the compiler accepts is always blocking.

Backlog from W2-B round 15 (for the sharpening chunk or the Go toolchain chunk): methods declared in valid files on a type from a failed file are over-failed (18 links on the broken restic variant; in any compiling program they can only be those methods); cross-package pointer-alias embedding and methods declared on a pointer-alias receiver stay unresolved though Go accepts them; three internal lookups still bypass the single scope lookup (no wrong output found); the grammar accepts `for i := 0; i < 3; i++` followed by a newline before `{`.

For the interface additions chunk (from W2-C round 6): the core serializes a whole module's analysis as one string in `SqliteGraphStore.replaceAnalysis` (`src/graph/store.ts`), which hits V8's string-size limit on a large enough project; write it in pieces. Rule for all modules: would-be target lists are capped (a count and a reason when over the cap, never a truncated list).

Ruling for all modules (manager, W2-B round 16): for links that are not resolved, a wrong cause is worse than a missing one. `invalid-code` is asserted only when dependence on a failed file is certain; otherwise the link stays plain unresolved. Backlog: Go's `declarations-may-be-unseen` reason is applied to every set an exported-method interface could gain a member for, though the failed file's package cannot reach most of them (all 1,117 newly marked restic sets).

W2-K result (merged 12 November 2026, `docs/changes/W2-K.md`, `evidence/w2-k/`). Measured on three crates of Vector: stable `cargo` + `rustc` alone give an exact callee location for 73.2% / 92.3% / 99.3% of method calls (dev + test builds with dependency IR); of the calls that target the project's own code they reach 90/125, 60/60 and 14/14, the misses being code behind an unbuilt feature and generic code never instantiated; a crate that does not compile gets nothing; calls only (no imports, type references or `implements`). rust-analyzer reaches the rest but is not in the default build chain, matches no real build configuration (`test` + `miri` + `debug_assertions`), and gives wrong links with exit 0 when project code is not run or dependencies are missing. Both routes run build scripts and proc macros. Every link from either route is true only for a named build configuration. Recommended: layered — hand-written module underneath, stable IR tier for crates that compile, rust-analyzer on top where installed. OPEN OWNER DECISION: may indexing run a project's build scripts and proc macros (W1-C forbids executing project code today)? Backlog from the last review: have `probe-cfg.sh` write the schema line itself; note that `cargo miri test` has the same cfg set.

From W2-C round 6: all 11 Vector files that the tree-sitter Rust grammar rejects are VALID Rust (accepted by rustc's parser). Under the whole-file rule they fail outright: 485 symbols and 6,726 source links gone, on a healthy project. With restic's one such Go file this makes grammar gaps a real cost of the rule. Follow-up chunk (after the modules merge): list the rejected constructs per language, check whether a newer grammar release parses them, and decide between upgrading, patching queries, or (where the language's toolchain is present) letting its own parser decide whether a file is valid. Wording for the surfaces: a file our parser cannot read must be reported as "could not be parsed by Pymtheg", not as "broken", unless the language's own parser agrees. The narrowing's cost on Vector: definite links 116,400 → 72,565; 40,885 of the withdrawn calls keep a single would-be target.

W2-B merged 12 November 2026 (module version 20). Backlog from the final reviews, for the sharpening chunk: add a regression test that an anonymous struct type term follows only its embedded fields (`type W = struct{ F p.T; bytes.Buffer }`, `w.Write(nil)` must stay plain unresolved; breaking the guard survives the suite); add the alias-map control (`type MT = map[p.T]time.Time`, range value) to the suite; name-only sets drop failed-file members without carrying `declarations-may-be-unseen`; a first error the grammar accepts (missing `,` before a newline) puts the diagnostic range on a later error.

Grammar gaps found so far (for the follow-up chunk). Rust (tree-sitter-rust 0.24.0), valid code rejected: `&raw` where `raw` is an ordinary variable (6 of Vector's 11 failed files); an attribute on a function parameter; `#[cfg]` on a struct-pattern field (2 files); turbofish on a function named like a primitive (`char::<_, E>(…)`); `impl A + for<'a> B<'a>`; `unsafe extern "C" { … }` (required by edition 2024). Go (tree-sitter-go 0.25.0): a user-declared `new(…)`. Other Rust backlog from W2-C round 6: cross-crate glob re-exports unresolved; children of a failed module file become loose files with no cause; name-only hints on std paths; std macros treated as possible item generators (33,085 withdrawals on Vector).

Lesson from W2-L rounds 1-3, for any chunk that runs a language toolchain: an environment-variable policy is a deny-list against a tool with many ways out (git stamping, auth helpers, credential hooks, toolchain self-download, checksum-database fetches, writes into the project were each found by review). Build it as two layers: a closed environment built from nothing for every subprocess, and OS-level enforcement (no network, read-only except a private cache) wherever the platform offers it. Assert in tests that the project tree is byte-identical before and after indexing.

MODEL ROUTING ERROR AND CORRECTION (12 November 2026). Karl's rule: delegated work uses ONLY two models — Opus 5.5 (provider `claudeAgent`, model `claude-opus-5-5`) and Sol 6.1 (provider `codex`, model `gpt-6.1-sol`). From the evening of 11 November, when `codex` briefly stopped listing `gpt-6.1-sol`, the manager routed every "Sol" REVIEW through an entry under the `claudeAgent` provider labelled "GPT-6.1-Sol" whose model id is `claude-fable-5-dd-los-1.6-tpg` — not Sol. Affected reviews: W2-B (PR 12) rounds 12-17; W2-C (PR 13) rounds 5-8; W2-D (PR 14) rounds 9-13; W2-K (PR 16) rounds 1-7; W2-L (PR 17) rounds 1-4. Their findings were real and were acted on, but they do not count as the Sol half of the two-review rule. Consequences: PR 12 and PR 16 were MERGED without a genuine Sol pass — post-merge Sol 6.1 reviews of both are running; anything they find becomes a fix chunk. PRs 13, 14 and 17 need a genuine Sol pass before merging. Builders were unaffected (the Rust builder is a genuine `codex` Sol 6.1 session; the others are Opus 5.5). Never use a `claude-fable-5-dd-los-*` entry or any stand-in again; if `gpt-6.1-sol` is unavailable, wait.

Manager's decision on W2-L (12 November 2026): five review rounds found five different escapes from the toolchain helper's protections (git stamping, auth helpers, self-download, checksum-database writes, path sockets under a read-only root, project-chosen bind paths, build-cache poisoning). The investigation is re-scoped to report this truthfully: the closed environment is hygiene, not a boundary against a hostile project; the sandbox is a prototype with containment NOT established; running a toolchain on a project is as trusted as building it, so the toolchain route may be offered only as an explicit per-project opt-in. A real sandbox, if wanted, is its own designed and reviewed chunk, with the list of escapes as its requirements. This applies equally to the Rust toolchain route.

W2-K2 merged 12 November 2026: the Rust toolchain investigation on main is now corrected and has a genuine Sol 6.1 pass. Update to the "W2-K result" note above: besides call links from stable LLVM IR, stable `cargo doc` (rustdoc HTML) gives `implements` links and item declaration locations — read from impl HEADERS, not from which page an entry sits on; on `vector-common` 2,974 of 5,092 tested pairs agree with rustc with 0 disagreements; 82 of 104 written impl blocks are listed at their location; it runs build scripts and proc macros, its HTML is not a stable interface (a scraping rule did return plausible wrong locations with no error during the work), and it exits 0 on errors in function bodies. Backlog for the figure checker (`evidence/w2-k/scripts/check-figures.mjs`), not blocking: a wrapped number after a bold `**1.` paragraph opener is exempted as a list marker; numbers glued to letters are not scanned; `ROUNDS = 4` comment is out of date; one decision-page negative test measures its span on the wrong text.

W2-L result (merged 12 November 2026, `docs/changes/W2-L.md`, `evidence/w2-l/`). Measured on restic: `go list` plus the standard library's `go/types` (a helper using only the standard library) give an exact callee location for 66.7% of all 26,535 call expressions in one build configuration and 71.8% over six, for go/types-clean code with cgo off; they agree with every definite link of the merged hand-written Go module (11,771 calls, 18,041 references, 1,296 imports, 145 embeds, 1,255 receivers) and refute 59 of its 276 unverified `implements` candidates. Rules for broken code: a package with any error is failed and its importers unverified, so call/identifier/import links are definite only in packages whose whole import closure is clean (median 78.0% of links after one breakage, minimum 4.8%, over 340 mutations, no wrong link in a clean package); implementer sets and `implements` pairs are definite only when no loaded package has any error. Faked cgo gives wrong definite links: cgo off (packages needing cgo fail). Every link is true for one named build configuration. SAFETY, as re-scoped: running `go` on a project is as trusted as building it; the closed environment is hygiene, not a boundary against a hostile project; the bubblewrap sandbox in the evidence is a PROTOTYPE with containment NOT established; a 19-row table of escapes and hazards found in review is the requirements list for any real sandbox. Requirement on a launcher: name the trusted `go` by absolute path and start the indexer with a clean environment (a malformed `GODEBUG` or `GOMEMLIMIT` aborts any Go program before `main`); clean up the per-run cache on termination. OPEN OWNER DECISIONS (same question as for Rust): (1) trust model — toolchain route as an explicit per-project opt-in (recommended), never, or automatic (needs a real sandbox that does not exist); (2) whether to commission a sandbox as its own chunk; (3) downloads — offline-first (recommended); (4) cgo — off (recommended); (5) one configuration or a covering set; (6) reads and writes outside the snapshot. Backlog from the last review: `raw/coverage-export-notest.md` says "first 10 listed sites" but has 9; README cites that file for "7,972 of 24,539 call records differ", which the trimmed file does not contain.

Decision D17 (Karl, 12 November 2026): "yes for recommendations", and keep it simple. This settles every open owner decision recorded in the W2-K and W2-L result notes above, for Go and Rust alike: toolchain-backed links are an explicit per-project opt-in; no sandbox chunk for now; offline by default; Go cgo off; one build configuration to start, links keyed by configuration; reads the toolchain installation and dependency cache, writes only a throwaway cache, never the project. Consequences for the build: the toolchain chunks (Go via `go list` + `go/types`; Rust via stable `cargo`/`rustc` LLVM IR and optionally rustdoc for `implements`) are future chunks behind that opt-in, scheduled after the three language modules and the interface additions chunk; the escape tables in `docs/changes/W2-L.md` remain as requirements should a sandbox ever be wanted. rust-analyzer stays out unless Karl asks for it.

Manager's decision on W2-D cost (12 November 2026): with default-deny, one syntax error in BullMQ's `class Job` throws away 8 correct links and fails 63 previously unresolved ones, against 920 links correctly failed and 0 pointing at a wrong target. Accepted. For the sharpening chunk: explicit cases for `await` of a computation, `InstanceType<typeof X>` of a destructured class, and element access with a computed key would recover most of the 8.

Manager's ruling on W2-D (12 November 2026, after round 14; reverses the round-11 ruling that a flagged link must never differ from the clean index). In a TypeScript program that contains a failed file: the failed file contributes nothing; `invalid-code` with a cause is best-effort attribution of links the module can show depend on it; EVERY other link carries `no-unseen-declarations`, which means UNVERIFIED — computed by the compiler without the failed file, and its target may differ from what it would be with the file readable. A flagged link is not a definite link. Same rule as the Go toolchain result (a failed package's dependants are unverified). Why: four review rounds each found a new family of type-level or flow-level dependence (heritage merges, conditional types, overload selection, `this` types, structural member types, operators, narrowing by guards/constants/enums); a complete hand-written dependence analysis over TypeScript's type system is unattainable, and each added mechanism threw away correct links. Still absolute: no flag and the full contract in a program with no failed file; an unflagged link is right; no `invalid-code` link has a target or an unjustified cause; nothing inside a failed file is a target. Surfaces must present flagged links as unverified, naming the unreadable file. Possible later sharpening (not planned): limit the flag to files whose import closure reaches the failed file.

Manager's decision on W2-C cost (12 November 2026): the rule that a semantic link may not target an item under a non-builtin attribute withdraws 10,012 links on Vector (9,394 keep a single would-be target); definite links 76,125 → 67,638. Accepted. For the sharpening chunk: recognise inert derive helper attributes soundly (`#[serde(…)]`, `#[default]`, `#[configurable(…)]`, `#[snafu(…)]`, `#[strum(…)]`, `#[derivative(…)]`, `#[display]`, `#[command]` account for a large share; `configurable_component`, `async_trait`, `pin_project`, `typetag::serde`, `tokio::test`, `enum_dispatch` are real attribute macros). Exact Rust links come from the toolchain opt-in (D17).

Backlog from W2-C round 10 (lost links, not wrong ones): 2015 extern-prelude paths in non-`use` position and `extern crate dep as dd;` aliases used from a submodule come out unresolved with an empty list; some value positions emit no link (static initialisers, enum discriminants, compound assignment operands, closure bodies, ranges, `break` values).

Backlog from W2-D round 16 (after merge): `docs/changes/W2-D.md` lines ~620-690 render wrongly after a formatter reflow (indented paragraphs shown as code, split inline code, missing spaces around code spans) — words intact; `differential()`'s `unflaggedFiles` parameter in `test/graph-typescript-resolution.test.mjs` is never passed; comparison/`in`/`instanceof`/`!` over a tainted operand and `x as "a"` keys fail although the result type is fixed (allowed over-fail, could keep); `test/implementation-process.test.mjs` "abrupt owner death reaps a busy parser" fails under heavy machine load (timing dependence on main, forbidden by the working rules — needs a readiness handshake).

Ruling E4 (W2-C, 12 Nov 2026): the strict "a builtin-looking attribute might be shadowed" rule cost 11,730 definite links (34.7%) on Vector, nearly all because unseen code (an uncaptured `#[macro_use] extern crate`, opaque macro output) might bind `derive`. Not accepted. `derive` and `global_allocator` are shadowed only by a binding visible in captured source; unseen code is assumed not to bind them (stated assumption of the no-toolchain fallback, with a known-limit test; the toolchain route of D17 is the exact answer). `test` and `bench` stay strict (replacing `#[test]` is a real pattern; cost about 217 links).

E4 clarification (round 11): a NAMED `#[macro_use(derive)] extern crate` is a visible binding and shadows; E4's assumption covers only the bare `#[macro_use] extern crate` and opaque macro output. Backlog from W2-C round 11 (lost links only): opaque `#[test]` items treated as possibly shadowing the first segment of a dependency-crate path (rustc rejects that shadowing); a TOML datetime anywhere makes the whole manifest unknown; a parent module's import of `derive` also shadows inside a child inline `mod`.

Backlog from W2-B2 round 1: Go grammar gap — an empty statement after `{` in a function literal (`func(){; G()}`) fails the file; lost `invalid-code` causes through named slice/map/chan/array types, `G[ST]` fields and generic identity calls; the `declarations-may-be-unseen` reason is over-inclusive for a failed `_test.go` in another package; an anonymous interface parameter does not list its embedded interface's methods.

Backlog from W2-B2 round 2 (after merge): three guards with no test of their own, code correct — interface half of the term guard (`type JS = []interface{ p.I; N() }` in two build variants, `js[0].N()`), `callResult` using the i-th result (`_, s := f(); s.B.Write(nil)`), `written` with a name declared twice in build variants; lost causes for function-local named or aliased types, range over a function iterator, and a method in a failed file on a type declared in a valid file reached through an anonymous struct.

Ruling D18 (owner, 12 Nov 2026): "we need to at some point say it's close enough for now and it's further work; we don't need 100% coverage, just 100% of things that should be used." From now a review finding blocks only if it is a wrong result or failed check in a code shape real projects actually write (it occurs in a test corpus, is a mainstream idiom, or real public code does it). A wrong result that needs an exotic but legal shape is logged as a known limit for a later chunk and does not block. False claims in change notes, failed checks, out-of-ownership changes and regressions in real shapes still block. This is in the reviewers' common brief. Reason: PR 13 went eighteen rounds; in the last six each round found one rarer shape (a replaced `derive`, `macro_use` under `cfg_attr`, an unexported macro reached by path, an inner `#![macro_use]`, `#![path = ".."]`, a module declared inside an enum discriminant), none present in Vector.

D18 context (owner, 12 Nov 2026): "I'm going to be using this in some complicated rust projects/go projects (database and filesystem)". So systems-code idioms count as shapes real projects write (macros, cfg/feature/platform gating incl. `#[cfg(..)] #[path]` modules, unsafe, FFI, generics, large workspaces; Go build tags, cgo, generics, many-implementer interfaces). Consequences for ordering: (1) the grammar-gap chunk moves ahead of the other follow-ups — a valid file the grammar rejects is a whole failed file on real code (Vector has 11, restic 1); (2) new chunk W2-R "real-project corpus check": index one Rust database, one Rust filesystem-type project, one Go database and one Go filesystem-type project (candidates: redb or sled, a FUSE or object-store crate; bbolt or pebble, rclone or juicefs — chosen when the chunk starts), report failed files by cause and unresolved-link reasons by share, and turn the largest avoidable losses into fix chunks. No new precision work before those numbers exist.

D18 follow-up (owner, 12 Nov 2026): "I want a good attempt at covering anything then I'll ask my tools to build their designs in it and we can see if it covers all of our use cases or not." So the acceptance test for coverage is real use by the owner's tools, not more review rounds or corpus studies. Ordering after W2-C merges: grammar gaps (cheap, whole lost files), then straight on through the remaining Wave 2 chunks and Wave 3+ so the whole thing is usable end to end; W2-R (corpus check) is demoted to optional and runs only if it does not delay that. Gaps found in real use become fix chunks.

Backlog from W2-C round 19 (final; all lost links, none wrong):
1. Biggest recall gain: a statement-position macro (`print!`, `assert_eq!`, `vec!`) anywhere in a function body withdraws every path/type/pattern/value link in that function with `opaque-item-may-shadow-name`. On Vector 140,125 unresolved links carry this reason; 50,821 keep exactly one would-be target. Well-known std macros that cannot bind names should not be treated as opaque.
2. Bare uses of a textual macro in a child file after `#[macro_use] mod macros;` are unresolved with no target (the usual way a crate shares internal macros).
3. Cross-crate `#[macro_export]` macros (`dep::bail!()`, `use dep::bail;` then `bail!()`, `#[macro_use] extern crate`) are unresolved.
4. Edition-2024 `unsafe extern` fails the whole file (grammar gap; W2-G).
5. `Vec::new`/`Box::new` list project `impl …::new` as would-be targets (noise, never definite).
6. `Tree::<u32>::new` on `impl<T: Ord>` is unresolved though the bound is satisfied.
7. Exotic: path module under an inline module inside a discriminant inside a module-level inline module is now unverified (was definite and right).

Backlog from W2-E (PR 20): Stage 3.3 in full (machine/actor identity, global change IDs, author+time history, cross-machine ordering, project-relative path audit) is its own chunk. Old-path wording remains in `src/reporting/explain.ts:54` and docs (`project-init.md`, `studio.md`, `runtime-map.md`, `support.md`): fold in W2-Z. An old-layout project in a subfolder of a git repo gets no hint (project root resolves to the git root); a git submodule inside a project becomes its own root; `openDatabase` accepts any explicit path; the source guard misses `export … from "node:sqlite"`; run cache has no `user_version`; Studio start-up order of run-history vs recovery read is untested. The backend test "rust: real rich contracts compile" skips on this machine (unresolved; predates W2-E).

Backlog from W2-C2 round 1 (next Rust recall chunk): after the 20 standard macros, the statement macros that still make a function body opaque on Vector are mostly `tracing` (`debug`, `error`, `info`, `warn`, `trace`, `event`; ~1,540 sites), `metrics` (`counter`, `gauge`; ~566), `anyhow` (`ensure`, `bail`; ~351), `tokio::select` (~77) and the project's own test macros (~600). 133,753 links keep `opaque-item-may-shadow-name`; 45,408 of them have exactly one would-be target. Candidates: an allow-list of well-known ecosystem macros keyed on the import resolving to that crate (unlike std, these need the crate name proven); classifying project `macro_rules!` bodies. Also: `use similar_asserts::assert_eq;` and a module named `format` switch the std exemption off for a module (lost links only); macros nested in macro arguments get no link.

Backlog from W2-F (PR 21): the behaviour notice does not list flows with `assert`; the Nat hint is lost when the subtraction passes through a local (`let y = x - 1; return y;`); no test pins the "scenario entry must name exactly one declaration" guard; when the checked file and an import both declare the same machine name, the printed `verify` command is ambiguous (exit 2; older behaviour). The backend test "rust: real rich contracts compile" skips on this machine (unresolved).

Backlog from W2-Q: `test/process.test.mjs` hung for ~36 minutes once inside a concurrent full `npm test` (passes alone in 0.4 s; probably "timeout and cancellation terminate group"). With the known flaky "abrupt owner death reaps a busy parser" in `test/implementation-process.test.mjs`, this is the second load-sensitive process test: one chunk to make both deterministic (readiness handshakes, no timing dependence).

Plan from W2-P (grammar gaps), manager's decision: build our own patched grammar wasm files from pinned upstream commits plus committed patch files, with the build script and sha256 checked in, gated by `compare.mjs` on a pinned exported corpus (Vector `515e87d9`, restic `c734245`; clean shallow clones). Chunks: (1) surrogate-safe parse callback in `src/graph/tree-sitter.ts`; (2) vendored-grammar route + Rust v0.24.2 base with PRs #319 #271 #317 #312 #283 #281 (Vector 11 failed files → 3; not #256, not #297), switching PR 13's "valid but unreadable" tests off `&raw` to a gap that stays open, with `unsafe extern` variadic and `#[link]` cases as tests; (3) Go v0.25.0 + #202 + #198 (not #190); (4) error-site repairs (`safe fn`, `~`/`$` in macros, Go `;` empty statement, Go missing final newline); (5) own grammar patches for the remaining shapes, one or two per PR.

Backlog from W2-E2 (PR 25), remaining 3.3: archive transport/import receipts for the recorded history; client identity integration and a command to set the author label (today: edit `author` in `.pymtheg/local/writer.json`); more record adapters; embedded-path validation; CLI source registry still stores an absolute label; lexical-only path containment (a symlink can point outside); quota and registration reads grow with history; `linkSync` fallback for filesystems without hard links; detecting a copied `.pymtheg/local`; a direct test for the empty-delta early return; removed-and-re-added markdown headings get a new key so no `previous` link. Ruling recorded: a key that reappears after removal gets a new UUID with a `previous` reference; no restore workflow.

Backlog from W2-M round 1: TypeScript extraction crashes with "Cannot read properties of undefined (reading 'kind')" on 4 files of this repository (retried every run; same on main) — a small TypeScript-module fix chunk. Observed peak memory indexing Vector ≈ 5 GB, restic ≈ 2 GB (observation; a memory chunk may be needed for larger projects).

Ruling E4 extension (manager, 13 November 2026, W2-C2 round 2): a failed file or unverified module in a textual macro chain is unseen code and is assumed NOT to define a macro named like one of the standard macros, so the standard-macro exemption stays on across such chains. Guarding that shape (requested by the manager after round 1, wrongly) cost 4,528 of 5,494 Vector gains because Vector's root `#[macro_use]` chain contains grammar-failed files. Known limit: `#[macro_use] mod macros;` where `macros.rs` fails to parse and defines its own `println!` that emits items or `let`s can give a wrong link. Lesson recorded under D18: measure a "cheap, same class" fix on the corpus before asking for it.

Backlog from W2-Q (PR 26): for the docs chunk, `docs/support.md:245` and `docs/output-plugins.md:147` still say num-bigint 0.4.6 (fixture now 0.4.8). Exotic: a compile error quoting cargo's "could not execute process `rustc -vV` (never executed)" text is classified as a skip in the rich test; anchor the pattern. Two helper branches lack a unit case.

Backlog from W2-S (PR 28), Go: explicit generic-method instantiation `t.Map[C](x)` unresolved; `new(variable).M()` unresolved; an empty statement followed by another statement on the same line (`{; G() }`) still fails the file (error-site repair chunk); non-BMP character on the parser chunk boundary still fails the file (surrogate-safe callback chunk); no test reaches the same-named-method fallback filter in `implementations()`; exotic `new(v.F).M()` where local `v` shadows an imported package.

Backlog from W2-U (PR 29), TypeScript: links into a file whose extraction failed internally are unresolved with no reason; the binder-overflow test does not pin `failureKind` or the full wording; no test for one content-failed plus one transient variant under tied configs; `const { c: [d] } = require("missing-pkg"); d.e()` gives `no-symbol` not `external-package`.

Backlog from W2-C2 (PR 22) final round, Rust: in a `#![no_std]` crate the bare names `println`/`print`/`eprint`/`eprintln`/`vec`/`format`/`dbg` can never be std's own macros, so (a) an uncaptured glob (`use dep::*;`) or (b) a grammar-failed glob-imported module that re-exports a binding macro under such a name can give a wrong link — drop the exemption for those names in `#![no_std]` crates unless a std `macro_use` is visible (small, sound; for the next Rust recall chunk since embedded/kernel-style code is in scope for filesystem work). Cross-crate `#[macro_export]` resolution still deferred. The "block-local glob" fixture case does not exercise the new import check.

From W2-Z (found false outside its paths; for later chunks): the architecture workspace plan (since kept privately) and `docs/seventh-review-work.md:12` still name old paths; the mega plan's Stage 4 libraries line is out of date for Go; `pymtheg doctor` still presents TLC and Java as needed (Wave 3 removal chunk). Observation: `init` git-ignores `.pymtheg/shared/` as well as `rebuildable/`, so the planning database is not committed and is shared only by exporting history (no syncing is built, D6/D7) — owner informed.

Known limit accepted under D18 (from the W2-Z review, Rust): calls written inside an item under a non-builtin attribute macro (`#[tokio::main]`, `#[async_trait]`, `#[instrument]`) are reported as written (definite); a macro that rewrites or drops the body could make them wrong. Mainstream attribute macros wrap the body without changing what it calls.

Backlog from W2-M (PR 23, merged): TypeScript content failures are never cached (re-tried each run); docs follow-ups for the fold chunk (`docs/changes/W1-C.md:277`, `docs/changes/W2-I.md:93`, and the support matrix/decision ledger should mention failure caching and `failedFiles()`); a stale-marker case with mixed builds is exotic and logged only; some redundant guards are untested.

Backlog from W2-T (PR 27, merged): the 60-second budgets can expire under extreme load and then report unresolved (never a pass); the `/proc` scan is Linux-only; known limit: a supervisor killed together with its owner leaves a busy parser.

Manager ruling on W2-C3 (15 Nov 2026): accepting only one exact audited release per ecosystem crate (e.g. `tracing` 0.1.44) gives almost no recall in real projects, which pin whatever was current. Rule: a crates.io release that is semver-compatible with the audited release (same major, or same `0.minor`) qualifies; the assumption — a compatible release does not start leaking items into the caller's scope — is documented as a known limit, in the same spirit as E4. Without a lock file, an ordinary caret requirement within that range qualifies.


Backlog from the W2-Z round-3 review (Rust recall, sound and cheap): a macro in a block's TAIL position (`if c { bail!("x") }`, a function ending in `json!({…})`) is treated as opaque like a statement (`src/graph/languages/rust/parse.ts:1128-1129`), but rustc parses a tail macro as an expression, which cannot define an item — so it need not withhold the block's links. Measure on Vector and fix in the next Rust recall chunk.

From the W2-V round-1 review (PR 31): both reviewers reproduced the build, patches, packaging and Vector numbers. Split verdict on the `raw` regression (`raw @ pattern`, `raw` as a type/generic/tuple-struct name fail the whole file; 6 of 58,576 registry files, all proc-macro crates, against 1,692 newly read). Manager: one attempt at a small own patch keeping `raw` a contextual identifier; if not sound and small, it becomes a known limit under D18. Backlog for a later grammar chunk: two stacked attributes on a parameter (rstest idiom), `safe fn`/`safe static` in `unsafe extern` (edition 2024), `char::<_, E>`, `impl A + for<'a> B`; the support matrix should record the Rust grammar once merged.

Backlog from W3-L as opened (PR 33): the opt-in has no command-line effect until the graph command passes `graphToolchains(config)` to `indexProject` (wire in W3-G or its follow-up); `go.work` workspaces and modules not at the project root are reported unavailable (follow-up chunk — multi-module repositories are in scope for the owner's projects); more than one configuration; external (standard-library and dependency) callees as graph targets need external symbols in the store.

Correction to the W2-C3 release-range ruling (15 Nov 2026, from the Opus round-1 review): semver-compatible is not enough on its own. `log` 0.4.0–0.4.3 expand to an unqualified `log!` looked up at the caller's site, which gave a rustc-verified wrong definite link. Each catalogued crate carries a minimum release (log ≥ 0.4.4); an unlocked requirement qualifies only if its lower bound is at or above the minimum. Lesson: a range ruling needs the oldest release in the range read, not only the newest.

Backlog from W2-C3 (PR 32, merged): releases between the inspected ones rest on the compatible-release assumption (documented); `[patch]` in `.cargo/config.toml` is not captured; ecosystem glob/re-export provenance is conservative; add `">0.4.3, <0.5"` and `">=0.4.3, <0.5"` to the semver test list. Next Rust recall chunk: tail-position macros need not be opaque (see above); more catalogued crates as real use finds them.

Ruling E5 (W2-C4, 15 Nov 2026): for inert derive helper attributes on an item that carries a `#[derive]`, unseen code (macro output; uncaptured `macro_use`/glob exports) is assumed not to bind an attribute macro under the helper's name. Measured on Vector: strict rules give 713 gains, with E5 3,606 (+2,893), zero withdrawals or retargets either way. The rustc-confirmed counterexample (a derive emitting `use pm::helper;` so that `#[helper]` rewrites its own input) is exotic under D18 and is kept as a labelled known-limit fixture. Captured bindings of the name still block; an item under another non-builtin attribute macro stays withheld.

Decision D19 (Karl, 15 November 2026): the initial release. In his words, the release is these four things: (1) `npx pymtheg` runs on a clean machine with no Java or Quint; (2) a project initialises cleanly, including this repository; (3) agents can drive it over MCP — write and check `.pym` designs, query the code graph, link requirements to Go/Rust symbols; (4) graph accuracy at "good attempt" level, with gaps fixed as real use finds them: "I want the graph covering 90%, then … 99, then 99.9" in later releases.

Manager's plan for release 1 (replaces the wave order for now; the two-review rule and normal merges are unchanged):

- Land what is in review: PR 31 (patched Rust grammar), PR 33 (Go toolchain links, opt-in), PR 34 (`pymtheg graph` command). W2-C4 (Rust recall 3) finishes and is the last accuracy chunk for this release unless the coverage measurement says otherwise.
- R1-A remove TLC/Quint/Java. R1-B clean init.
- R1-C MCP: code-graph tools wrapping `src/graph/commands.ts` (after PR 34), and a check that an MCP-only session can write and check a `.pym` design (5.7 in part; `docs/mcp.md` true).
- R1-D the join, minimal: a requirement links to a Go, Rust or TypeScript symbol; create and list links from CLI and MCP; a linked symbol that changed or vanished is flagged (5.1, 5.3 in part).
- R1-E coverage measurement: per language on the pinned corpora, of links whose true target is inside the project (toolchain as oracle), the share the graph resolves or holds in a candidate set. Release target about 90%; the number decides whether one more accuracy chunk is needed.
- R1-F clean-machine acceptance: a container with Node only (no Java, no Go, no Rust) installs the packed tarball and runs init, check, verify, simulate, graph and MCP on a sample project; then the same with Go and Rust present. Publishing to npm stays the owner's call.
- R1-G end-to-end trial: an agent, through MCP only, initialises a real Rust and a real Go project, writes a design, links requirements to symbols and answers graph questions; every blocker becomes a chunk.

Deferred to later releases: further recall work, Rust toolchain links, `go.work` workspaces, index speed (W3-P evidence feeds this), Lua, generated behaviour tests, the remaining Stage 5–7 items, the six-trial rerun.

Backlog from W3-G (PR 34, merged): tests for three surviving mutations (`truncated` when only possible callers overflow, `command-queries.ts:246`; impact `hasPossibleCallers`, `:374`; cross-module name matches, `command-possible.ts:29`); a Go receiver with a package qualifier is labelled name-only (errs low); receiver-qualified matching ignores the package; path/impact text prints a frontier line per visited node (verbose on large graphs); doc sentence for WAL mode (`-shm` read marks may change; the database file does not); no cross-process index coordinator; Go toolchain opt-in not wired into the command yet (after PR 33); search is substring-based.

Backlog from W2-V (PR 31, merged): the doc comment above `GRAMMAR` in `src/graph/languages/rust/parse.ts` lists only the six upstream PRs, not own patches 0007/0008; `grammars/build.mjs` says "all upstream corpus cases pass" though own cases run too; nightly `auto trait` and coroutine syntax still fail; the support matrix should record the Rust grammar. Observed by the round-3 Opus review (already true on main, for the coverage measurement R1-E): calls written inside macro ARGUMENTS (`info!("{}", checksum(x))`, `bail!(…twice(y)…)`) get no link at all — a likely large share of missed Rust calls, since `println!`/`format!`/`assert_eq!`/`vec!` arguments are everywhere; leading candidate if one more accuracy chunk is needed for the 90% target. Tool note: a long `pymtheg-dev --name` can exceed the Unix socket path limit in tests; keep names short.

Owner direction on graph accuracy after release 1 (Karl, 15 November 2026): "I want to get it core feature complete asap." Completeness of the code graph is improved LATER, by comparison: download public projects (his example: T3 Code), run CodeGraph, graphify and other graphing tools against them, run Pymtheg, and compare the graphs — what did we catch, what did we miss. Consequences: (a) R1-E (a toolchain-oracle coverage measurement) is dropped from release 1; the 90% figure is a direction, not a gate; (b) no new accuracy chunk starts before the release — PR 33 (Go toolchain links) and PR 36 (Rust recall 3) land because they are already built, and W3-P (index speed evidence) finishes; (c) after the release, a comparison harness chunk: pinned public projects per language, adapters that normalise each tool's symbols and call edges to one shape, a diff report (found by both, only by us, only by them), and each "only by them" class becomes a recall chunk — the route to 99% and then 99.9%. Known candidate from review: calls inside Rust macro arguments get no link.

Backlog from R1-B (PR 35, merged; release item 2 done): `docs/support.md:148` and `docs/runtime-map.md:1459` still describe the old legacy-folder refusal (next docs pass); `doctor` has no project/metadata/storage checks of its own; `init crates/newdir` inside an initialised project creates the empty folder; the `.pymtheg/.gitignore` gained a `*.tmp` line; planning data under `shared/` is still not committed (owner's decision, notes in `docs/changes/R1-B.md`); an explicit independent nested project is possible later work.

Backlog from W3-L (PR 33, merged): the opt-in (`"graph": { "toolchain": { "go": true } }` in `.pymtheg/settings.json`) has NO command-line or MCP effect yet — `pymtheg graph` must pass `graphToolchains(config)` to `indexProject` (small wiring chunk, release-relevant only if the owner wants it on for the first trial); test-file unnamed structs withhold verification by method NAME across the project (34 verified sets lost on restic; could be limited to interfaces they satisfy); `go.work` workspaces and modules not at the root are unavailable; one configuration; cgo off; external callees are not graph targets; a round label in `docs/changes/W3-L.md:6` is confusing.

Gap list from the first clean-machine acceptance run (R1-F, PR 41). Owned by chunks in flight: Quint/TLC wording and `doctor` running `java`, and MCP/Studio `verify` still routed to TLC so it FAILS on a clean machine (R1-A, PR 37); legacy-folder refusal (R1-B, merged); no graph tool over MCP (R1-C, PR 40); no requirement links (R1-D, PR 38). Not yet owned — one small packaging chunk (R1-H) after R1-A merges, since it touches `package.json` and `doctor`: `engines` is `>=24 <25` while 8.1 wants "24 or newer" (Node 25/26 work but `doctor` exits 3); runtime dependencies that look unused at run time (npm tree-sitter grammar packages now that grammars are vendored; React, react-markdown and most of CodeMirror already bundled into `dist-web/`) — 112 MiB, 211 packages; seven `npm warn install-scripts` lines on install; a single SIGINT to the `npx` process leaves the Studio or MCP server running; Node 24.0.0 prints a SQLite ExperimentalWarning on every command; docs should show `npx ./name.tgz` (an absolute tarball path exits 126). For R1-C's follow-up: MCP `check_design` on a broken design returns counts only, the finding text needs a second call. Owner's decision, not a chunk: the package is `"private": true`, so `npx pymtheg` from the registry cannot work until he chooses to publish; today `npx ./pymtheg-1.0.0.tgz` works. Observation: `npx` costs about 3 s and 165 MiB per call before any work — agents should use MCP or a global install.

Owner plan for publishing (Karl, 15 November 2026): once the core is done he will make the repository public and start publishing to npm; the first publish needs a licence locked down, so he needs to know what has been brought in and what is compatible. Until then the package stays `"private": true` with no licence field and no LICENSE file. Manager's preliminary inventory from `package-lock.json` on main (production tree, 212 packages incl. optional): 176 MIT, 12 ISC, 12 BSD-3-Clause, 8 Apache-2.0 (`typescript`, `@modelcontextprotocol/server` and transitive; one is the optional Quint dependency being removed by R1-A), 4 BlueOak-1.0.0; NO copyleft (GPL/LGPL/AGPL/MPL) in production — MPL-2.0 appears only in two dev-only packages. Vendored: the Go and Rust tree-sitter grammars (MIT, upstream licence files checked in) with upstream-PR patches and two own patches; the Go toolchain helper uses the Go standard library only. Bundled into `dist-web/`: React, CodeMirror, react-markdown (MIT). The TLC jar is never shipped. Part of chunk R1-H (after R1-A merges): a generated, checked licence inventory of exactly what the tarball ships (direct, transitive, vendored, bundled), a THIRD-PARTY notices file that the build regenerates and the tarball includes (MIT/BSD/ISC notices and Apache-2.0 NOTICE obligations apply to redistributed and bundled code), and a test that fails when a new production dependency arrives with a licence outside an allow-list. The choice of Pymtheg's own licence is the owner's.

Backlog from W2-C4 (PR 36, merged; the last accuracy chunk before the release): 7,302 of the original 10,012 withheld links remain, mostly under real attribute macros (Vector's own `configurable_component` 5,954, `serde_as`, `async_trait`, `typetag::serde`, `pin_project`); a captured same-name import AFTER a derive still withholds although rustc lets the registered helper win (lost recall only); `helperUnknown` is computed but unused while E5 is on; brace-delimited tail macros stay conservative.

Backlog from R1-A (PR 37, merged; release item 1's product side is done): a test for `exhaustive: false` on the early-failure path (`src/backends/adapter.ts:51`); doctor's detail on a worker crash says "Probe verdicts were wrong" instead of naming the worker error; doctor advises "Run npm run build" when `dist-web` is missing, wrong for an installed package; `exhaustive` describes the search, not the verdict (README wording); stale "hoisted Quint" text in `scripts/package-current-smoke.mjs:411`; Studio and MCP `verify` have no state-budget option; the Rust rich-contract backend test skips offline (`num-bigint` not in the registry cache). Observed: on Node 25.2.1 the SQLite experimental warning on stderr fails 25 tests and shows on every command (R1-H); on Node 26.13.0 the suite passes clean.

Manager ruling on R1-D (15 Nov 2026), what a link is: a requirement-to-symbol link identifies a symbol by project-relative path + qualified name + kind and verifies it by the text fingerprint. An identical-text symbol at the recorded path is the linked symbol; file provenance is not tracked. `moved` is claimed only when continuity is proven and never when an identical-text twin was on record; `link check` fails on `moved` unless `--allow-moved`. Known limit for a graph chunk: several processes indexing a project's graph for the first time at once can fail with constraint errors (`UNIQUE constraint failed: graph_links.id`), loudly, and a re-run recovers.

For the MCP follow-up after PRs 38, 40 and 42 merge (R1-C2): link tools over `src/architecture/code-links.ts`; `src/mcp/graph-view.ts` copies link fields one by one, so MCP answers must also carry `decidedBy` and the `toolchain` state and warning from W3-L2; the 30-second database lock wait is synchronous and silent (would freeze the MCP server: use a short wait or report waiting); `twins: null` (never `moved`) when a failed file of that language exists at link or refresh time; `link history` should show the path at the time of each entry; MCP `check_design` returning counts only on the first call. Observed in the PR 42 review: if `go list` fails, every warm query re-syncs (slow, never stale).

Backlog from W3-M2 (PR 43, merged): `docs/support.md:226` still says TypeScript failures are never cached (docs pass); a source file that is not valid UTF-8 is never cached, so such a project re-syncs on every query (old Latin-1 JS); a `.js` file with both a TypeScript annotation and a real syntax error reports only the syntax error (comment at `typescript/index.ts:855-859` overstates); legacy octal in sloppy-mode `.cjs` fails because the TypeScript parser rejects it; program-only and configuration failures stay retryable by design.

Backlog from W3-L2 (PR 42, merged): a toolchain `external` decision that withdraws a source-only target would print `unresolved (toolchain)` (only on a disagreement; note wording); `toolchainState` does not count `external:*` decisions in the `graph index` summary; if `go list` fails, every warm query re-syncs.

From the R1-F round-2 run: the Go toolchain opt-in needs `go.mod` at the project root (a Go module in a subfolder cannot use it) and refuses any `go` that is not the real `<GOROOT>/bin/go` — both are limits to state in user docs; the first is the same follow-up as `go.work`/nested modules.

Backlog from R1-D (PR 38, merged): attributes on an ENCLOSING item (`#[cfg]` on an `impl` block or module; Go file-level `//go:build`) are not in a member's fingerprint (accepted known limit for this release; follow-up); a Go directive separated from its declaration by a blank line is not fingerprinted (5 of 763 in restic's module cache); the Rust attribute scanner treats `r#ident` as an unterminated raw string and falls back, which with a blank line can miss an attribute; links not carried by planning export/import; comment and formatting edits read `changed` (cleared by `refresh`); Studio does not show links; a Rust item moved to another module reads `missing`; same-named symbols in one file match by position; concurrent first-time graph indexing can fail loudly with constraint errors (graph chunk).

Backlog from R1-C (PR 40, merged): the failed-file preview is always the first failed file, not the one a selector points into; a cancelled index reports `status: ok` with warnings (an agent must read the warnings); two servers colliding give raw "database is locked" text with no retry guidance; `limit` on `code_graph` is both the query limit (max 100) and the page size, so more than 100 callers cannot be listed in full over MCP; stale wording in `docs/changes/R1-C.md` lines 8 and 111–112; first `check_design` response gives counts only (being changed in R1-C2). Opus's note that Vector re-indexes on every query was the defect fixed by W3-M2 (PR 43, merged).

Owner plan for straight after the initial release (Karl, 15 November 2026): "grab like 40 ts 40 go 40 rust good public repos and then go CAN this graph them". First post-release chunk: a corpus sweep on the dev server — about 40 well-regarded public repositories per language (TypeScript, Go, Rust), each pinned to a commit, indexed from a clean shallow clone by the released package. Per repository record: did indexing finish (or crash, hang, run out of memory), time and peak memory (observations), files failed to parse and why, share of links definite / candidate set / unresolved, warm-query time, and a handful of spot-checked answers. Output: one table and a ranked list of failure classes; each class becomes a chunk. This is the robustness pass ("can it graph them"); the comparison against CodeGraph, graphify and similar tools on the same repositories is the accuracy pass that follows. Selection should be stated and reproducible (e.g. by stars and activity within size bands, including monorepos, workspaces, cgo, proc-macro-heavy and generated-code-heavy projects) and must not include anything private. The index speed fixes from W3-P (PR 39) should land before or with the sweep, since 120 cold indexes at today's speed is many hours.

Owner instruction (Karl, 15 November 2026): speed work is after the release; "once ready for release stop and tell me in plain english". Manager's definition of ready for release: (1) PR 44 (requirement links over MCP), PR 41 (acceptance gate) and R1-H (packaging and licence inventory) merged with both reviews; (2) the acceptance gate run on main in Node-only containers reports no failures and no remaining gaps; (3) the full suite passes on main; (4) one end-to-end trial through MCP only on a real Go and a real Rust project completes, or its blockers are fixed. Then: stop starting work and report in plain English — what works, known limits, the licence inventory, the going-public scan, and the decisions that are his (licence, making the repository public, publishing to npm). PR 39 (index speed evidence), the speed chunks, the corpus sweep and the tool comparison all wait until after the release.

Owner direction on speed (Karl, 15 November 2026): after the release, speed work will likely be split in two — "phase 1 pickup the low hanging fruit as I don't want to optimise too early"; phase 2 later, once real use and the corpus sweep show where time goes. Manager's reading for phase 1, from the W3-P evidence (PR 39): only fixes that are small, keep stored results byte-identical and were already measured in prototype — one outer transaction per index run instead of one synced transaction per file (about half of cold time on the server), and link reads that stop walking every file body (about 15% of cold and 43% of warm time). Parallel parsing, schema changes and anything structural are phase 2 and need the sweep's numbers first.

**Speed phase 1 moved before release (Karl, 15 November 2026).** "I'm happy for you to spend some time pre release on the low hanging fruit / I just don't want you chasing the white rabbit as you usually end up doing tons of work for speed improvements for us to rip them all out later." Chunk W3-P1 (branch `w3-p1-index-speed`): exactly two fixes from the W3-P evidence — one transaction per index run, and link reads that do not walk stored file bodies. Limits: stored results and query output identical to main; no migration, no version bump, no parallel parsing, no caching, no new settings or dependencies; a few hundred lines. Anything further found is listed, not built. It does not hold up the release: if it is not through both reviews when the rest is ready, the release report goes out without it. All structural speed work stays in phase 2, after the corpus sweep.

Ruling on PR 44 (R1-C2), Sol round 1: MCP `check_design` reads planning impact on the server thread; if another process holds the planning database's write lock, it waits for the busy timeout and then reports planning impact unavailable. That is main's behaviour, honest, and not changed by the PR — a known limit, not a blocker. Follow-up after release: move that read off the server thread or give it a short bounded wait.

Licence direction (Karl, 15 November 2026; not yet chosen, nothing added to the repository). Goals in his words: "the main thing I want is code etc back and to be allowed to use that code on the project"; "I also want it to cover internal usage ie company x download it modify it and distribute that internally"; plugins: "you can make plugins but must be source available for us to intergrate into the core". GPLv2-only was ruled out by the manager (Apache-2.0 runtime dependencies: `typescript`, the MCP SDK). GPL and AGPL do not reach internal modification. Candidate: RPL-1.5, with an explicit exception for output and scaffolding files and a plugin statement; AGPL-3.0-only is the fallback. A lawyer should read RPL-1.5's derivative-work wording before first publish. The licence change itself waits for the owner to name the licence.

R1-C2 follow-ups (from the Opus and Sol reviews of PR 44; none blocking): `code_graph` refused while a link job runs says `retryable:false` (should be `busy`, retryable); the links `busy` refusal carries the running job's id next to `state:"error"`; failed `add` results (`record-not-found`, `selector-not-found`, `ambiguous-selector`) are not `isError` over MCP; the MCP `requirement` action has no `kind`; CLI `link check` passes when an unrelated same-language file failed to parse while MCP says `passed:false` (align the CLI to the stricter answer); graph errors lost their graph-specific guidance; a planning reader that failed to open under a held lock stays cached for the connection (impact stays unavailable; shutdown exits 3 with `database is locked`) — main's behaviour. The acceptance gate (R1-F) must now exercise `requirement_links` as a required check.

Licence direction, plugins (Karl, 15 November 2026): the share-back rule covers in-house plugins too — "maybe theres an extra feature they want and so they ad it using a plugin rather than modifying the code". A plugin must not be a way round publishing changes.

Licence chosen (Karl, 15 November 2026): "please push this license and the exceptions and make sure all source files have it etc" — RPL-1.5 with the output exception and the plugin statement. Two chunks. LIC-1 (branch `lic-1-licence`, building): `LICENSE` verbatim from SPDX, `LICENSE-EXCEPTIONS.md`, `CONTRIBUTING.md`, README section, and a section-by-section report of what the licence text does and does not say against the owner's goals. LIC-2 (after PR 41, PR 45 and W3-P1 merge, because it touches `package.json` and the top of every source file): package `license` field and `files`, own-licence line in `docs/licences.md`, a header on every source file, and a test that fails when a source file lacks it; vendored grammars, third-party files, generated files, fixtures and scaffold/example files are excluded. `"private": true` and publishing stay the owner's separate decisions. Release readiness now also needs LIC-1 and LIC-2 merged.

LIC-1 in review (PR #46, head 39d3ae5f, round 1; Sol 6.1 + Opus 5.5 high). Builder's reading of the licence text, to be checked by both reviewers and then a lawyer: internal use of a changed copy is "Deploy" and must be published (exempt: personal use, and "research"); changes are published to the public, not sent to the owner; a plugin that copies no Pymtheg code is arguably, not certainly, covered; disputes go to Colorado law and arbitration unless the owner changes jurisdiction and venue; the licence attaches to files carrying a licence notice, so the per-file headers (LIC-2) must land before the repository goes public.

LIC-1 round 2 (PR #46, head fcac2d55). Round 1: both reviewers confirmed the licence text byte-identical to SPDX; blocking findings were wording only — the plugin statement claimed more certainty and a wider definition of "plugin" than the licence supports, and one sentence could be read to free copies of the example plugins. Substantive finding for the owner (Opus): plugins run as a separate process and receive only a data document, so plain RPL-1.5 probably does not bind an independently written plugin. Two routes to certainty, both needing a lawyer: (A) a plugin interface that requires a Pymtheg-supplied file inside every plugin; (B) a renamed, modified licence with an explicit plugin clause. Manager recommends A as its own chunk before going public; owner's decision pending. Also pending with the owner: keep or change the default Colorado law and arbitration clause.

Licence, plugins — owner decision (Karl, 15 November 2026): "we'll explicitly state plugins or code that changes pymtheg behaviour is deemed covered by RPL-1.5 to be clear". The exceptions file states this as an explicit term from the Licensor (scope unchanged: code Pymtheg itself loads and runs; not software that merely runs it, talks to it over MCP or uses its output). Reviewers are not to block the explicit wording as "too certain"; they still block any sentence that claims the licence TEXT itself says so, and any widening of scope. Open lawyer questions recorded in the PR report: whether an added explicit term makes this a modified licence that must be renamed (§7.1), and whether such a declaration binds code that would not otherwise be a Modification. The plugin-hook chunk (route A) is on hold until a lawyer has read it. Correction from Opus round 2: plugins are loaded and called inside Pymtheg's own runner process and the documented route imports from Pymtheg's package, so the case for coverage is stronger than first reported.

**Licence decided: MIT (Karl, 15 November 2026): "ah fuck it we'll just go MIT".** This replaces the RPL-1.5 direction and everything recorded above about exceptions, the plugin statement, the plugin hook, the Colorado clause and lawyer questions — all moot. LIC-1 (PR #46) is being redone on the same branch as: MIT `LICENSE` with `Copyright (c) 2026 Karl Livesey`, no exceptions file, `CONTRIBUTING.md` (contributions under MIT), README section, a decisions entry recording the path taken. LIC-2 after the other open pull requests merge: `"license": "MIT"` in `package.json`, own-licence line in `docs/licences.md`, a one-line SPDX tag on first-party source files with an enforcing test. All shipped components (MIT, Apache-2.0, BSD-3-Clause, ISC) are compatible with MIT. `"private": true` and publishing remain the owner's decisions.

LIC-1 merged (PR #46, head 44c076ae, merge c686c0fa; Opus 5.5 pass, Sol 6.1 pass after the M2 ruling that a true history paragraph in the change note does not block). Main now carries the MIT `LICENSE` (Copyright (c) 2026 Karl Livesey), `CONTRIBUTING.md` and a README Licence section. LIC-2 (package `license` field, own-licence line in `docs/licences.md`, SPDX tags with an enforcing test) follows once PR 41, PR 45 and W3-P1 are merged.

W3-P1 in review (PR #47, head e2f3fea0, round 1; Sol 6.1 + Opus 5.5 high). Builder: about 115 lines in `src/graph/indexer.ts`, `store.ts`, `types.ts` plus one test; one commit per write phase instead of per file, and an added index on `graph_files(path, status)`; stored results and query output byte-identical to main on restic and Vector at cold, warm, one-file-changed and reverted; server timings (observations) restic cold 87 → 56 s, Vector cold 801 → 522 s, Vector one-file-changed 342 → 191 s; an interrupted run now redoes the whole phase. Further ideas listed, not built.

R1-H round 2 (PR 45, head 11a0d9f6): both models passed install, tests, warning filter, docs trim and counts. Blocking: Opus — vfile embeds code derived from path-browserify and Node's `path` whose notices were missing; Sol — the shipped-file scan had no private-address or host-name rule. Fixed at head 3d222649 with a header scan of bundled modules; that scan surfaced three provenance comments (micromark-util-html-tag-name citing the CommonMark specification twice, zod citing a Stack Overflow answer; both sources CC BY-SA), recorded in `docs/licences.md` for the owner. Also: MCP licence explanation pinned to CC-BY-4.0 by hash; the older `dist-web/third-party-notices.txt` removed. Round 3 in review.

R1-F round 4 (PR 41, head ff2aa212): requirement links over MCP are now a required flow in every MCP scenario (R1-C2 gap deleted); round-3 findings fixed — Go opt-in asserts the actual links with and without the setting, stack-trace and wording checks cover JSON strings, the installed package tree must be unchanged, results section generated from evidence. Remaining known gap: R1-H's SQLite warning on Node 24.0.0, to be deleted when PR 45 merges.

R1-H round 3 (PR 45, head 3d222649): Opus — the provenance section listed 3 comments where the same bundled files held more; Sol — private host names inside ordinary strings and trailing comments of first-party compiled code passed the package scan, and one stale component count. Fixed at head d74cb044: the comment scan is widened and documented as a wording scan that cannot prove completeness (18 notes listed, 16 of which precede code that ships); the host-name rule covers whole strings, template literals and comments in `dist/`. Manager's bar for round 4: a further comment shape the scan misses is a note, not a blocker.

Owner target for index speed (Karl, 15 November 2026): a one-file edit should re-index almost immediately; cold should be fast too. Design investigation (W3-P2, no code; measured on PR 47 head e2f3fea0, shared server, timings are observations): a one-file change costs the same as an unchanged run (restic about 17 s, Vector about 200 s) because the Go and Rust modules each re-resolve every link twice and the indexer re-reads every file about eight times; on Vector about 106 s is Rust resolution and about 94 s is overhead. Stages proposed, cheapest first: (1) nothing changed, skip analysis (about 100 lines; restic about 1 s, Vector 3–8 s); (2) remove read/clone overhead with identical results (about 400 lines; one-file restic about 4 s, Vector about 115 s); (3a) re-resolve only the edited file's links when only bodies changed (about 2,000 lines with an edit-replay harness that compares against a cold index; Vector 10–15 s; moderate stale-link risk); (3b) declaration changes scoped by name, which first needs project-wide counts (Rust `targetCount`, Go "declarations may be unseen") taken out of stored per-file results — adding one method named `new` rewrites 874 Vector files today; high risk; (4) recorded per-link dependencies. No-stale-risk alternative: parallel full resolution, measured identical with 8 workers, about 40 s on Vector after stage 2. Cold: larger page cache and statements prepared once roughly halve the write time; parallel parse 113 s to about 14 s. Not started; when to build is the owner's decision.

R1-H round 4 (PR 45, head d74cb044): Opus passed; Sol found the hand-written string detection in the package scan could be thrown off by a quote inside a regular expression, and the `data.local` exception applied inside strings. Fixed at head 84368613 by reading first-party `dist/` files with the TypeScript parser. Round 5 is narrow: that diff only.

R1-H merged (PR 45, head 84368613, merge e765ec98) after five rounds; both models passed the same head. Follow-ups: `npm audit --omit=dev` on main reports two production advisories — zod below 4.6.6 (high, memory exhaustion validating oversized collections) and ajv up to 8.17.1 (moderate, ReDoS with `$data`) — owned by a small chunk R1-I before release; provenance scan does not read trailing same-line comments or host names inside regex literals; CommonJS wrapper signature; `web/src/generated/report.js` regenerating. Owner's call, for the release report: whether the 18 provenance comments in bundled MIT libraries need any action (manager's view: no).

R1-I Production dependency advisories in review (PR #48, head d9a3e221, round 1; builder Opus 5.5, reviews Sol 6.1 + Opus 5.5 high; branch `r1-i-dependency-advisories`): zod 4.2.0 → 4.6.6 and ajv 8.17.1 → 8.18.0; `npm audit --omit=dev` reports 0; components stay 103; provenance notes 18 → 19 (zod adds a checksum adapted from valibot, MIT, not in the bundle). Left for after release: dev-only Vite 7.2.2 advisories (fix in 7.3.8).

R1-I round 1 (PR 48, head d9a3e221): both models found the zod raise changed MCP `tools/list`; Opus showed zod 4.6.6 emits the non-standard `format: "starts_with"`, which strict Ajv2020 refuses, so `read_architecture` would not load in a strict client. Fixed at head cfc66642 with a regex rule and a test that compiles every tool schema strictly. Also corrected: the advisory's worst case was already bounded on main by the 50,000-element MCP input cap. Follow-up after release: main publishes `format: "uuid"` on two tools, which a strict client with no format plugin also refuses. Provenance notes are now 19. Round 2 in review.

R1-F round 4 (PR 41, head ff2aa212): both models found the `unlinked` check was not exact (Opus proved it by breaking the packed product so `unlinked` ignored Rust links and the gate still passed); Sol found MCP text blocks were not scanned when structured content exists and a stale rough edge; Opus found the PR description overstated the Go evidence check. Fixed at head 06296605, which also merges main with R1-H and empties the known-gap list: builder reports 466 pass, 0 known gaps, 0 fail, exit 0. Round 5 in review; reviewers may let the harness pull its container images.

R1-I merged (PR 48, head cfc66642); both models passed the same head in round 2. Main now ships zod 4.6.6 and ajv 8.18.0; `npm audit --omit=dev` reports 0; 2,814 tests; 103 components, 19 provenance notes. Note for PR 41: `tools/list` differs from before in three harmless ways and the package grew slightly; its builder must merge main before the final review.

W3-P1 round 1 (PR 47, head e2f3fea0): both models passed result identity and interrupted-run recovery and blocked on the same regression — the phase-long transaction locked other processes out during a cold Vector index (reads failed 20 of 62 tries for Opus; main 0 of 123). The builder measured bounded batches of 16, 4 and 2 writes: reads recovered by 4 but a concurrent writable open (about 40 statements, each needing the write lock) still failed at 2, so batched writes were removed entirely. Head ff3c1bdb ships only the added index for link reads: builder's observations restic cold 87 → 73 s, Vector cold 804 → 707 s, Vector one file changed 242 → 147 s, results identical. Fewer commits per run would need a writable open that takes the write lock once, or WAL: both are phase 2 decisions. Round 2 in review.

R1-F round 5 (PR 41, head 06296605): both models ran the full gate and reproduced every figure (466 pass, 0 gaps, 0 fail, 30/30 sabotages); both blocked on false statements only — two rough edges already fixed by R1-H, and the Go telemetry file blamed on the product. Corrected at head 50cb39e2 on a merge of main with R1-I: the file came from the harness's own `go version`; Go writes it even with `GOTELEMETRY=off` unless `HOME` is unset, and the product already runs `go` with no `HOME`, so the earlier known limit "Go opt-in writes ~/.config/go" is withdrawn. Round 6 checks the note against the code.

R1-F round 6 (PR 41, head 50cb39e2): both models re-ran the full gate and reproduced every figure; both blocked on sentences in the change note only (which steps record duration and memory; what `mcp-tools-list` checks). Head 9840076f changes `docs/changes/R1-F.md` alone; round 7 reads that diff with no re-runs.

R1-F merged (PR 41, head 9840076f) after seven rounds; both models passed the same head. The acceptance gate is on main: `npm run acceptance` on the dev server. Follow-ups after release: shared per-user pulled-image record can remove an image a concurrent run is between containers on (self-heals); `format:check` does not cover `scripts/`. Remaining before the release report: PR 47 (W3-P1, Opus round 2 outstanding), LIC-2 (SPDX tags), readiness runs on final main, R1-G MCP-only trial.

W3-P1 round 2 (PR 47, head ff3c1bdb): both models passed the code. Sol: wrong line count in the PR description (corrected by the manager, re-check passed). Opus: the note's explanation of why batching failed was false — a writable open has 2 statements that need the write lock, not about 40. CORRECTION to the round-1 entry above: the cause of writable opens still failing at small batch sizes is not investigated; the suggestion that a writable open taking the write lock once would fix it is withdrawn. Head 50d32256 changes the note only; round 3 reads that diff.

W3-P1 merged (PR 47, head 50d32256); both models passed the same head in round 3. Speed phase 1 is closed: the added index for link reads only (builder's observations: restic cold 87 → 73 s, Vector cold 804 → 707 s, Vector one file changed 242 → 147 s; results identical). No further speed work before release; the incremental stages await the owner's decision.

R1-G MCP-only trials (no code; installed tarball of main 00bd3147; all product actions over MCP). Go, Sol 6.1 on restic c734245: designs, graph and requirement links all worked; 559 files, 7,356 symbols, 63,088 links, 0 failed; no wrong definite link in three functions checked; a body edit marked exactly one link changed. Rust, Opus 5.5 on ripgrep 178cc027 (102 files): designs and requirement links worked; everything marked definite was right, but 22,647 of 34,780 links (65%) were unresolved. Faults found, by owner chunk:

- R1-J (docs and MCP honesty, before release): `read_source` refuses Go and Rust while its description says project source; shipped docs false in four places (`docs/support.md` says no MCP tool uses the graph and nothing runs `go`; `docs/mcp.md` calls requirement links a later chunk; the language guide names a `source_contract` tool that does not exist); the two MCP resources say nothing about `code_graph`, `requirement_links` or selector forms; no documented route to the Go toolchain opt-in; `requirement_links` accepts `note` and `file` in its schema for actions that refuse them; requirement links write `.pymtheg/` state into an uninitialised project with no `project.json` or `.gitignore`, and MCP has no init tool; MCP caps possible-caller totals at 100 where the CLI reports the true total; misleading errors (`emit_implementation_check` on an expired run, `unlink_implementation` "no longer present", `emit_scaffold` "has errors", "Code observation changed" when none existed); `matchKind: "target-hint"` on a name-only match.
- R1-K (Rust accuracy, before release — measurement shows a common shape under the 90% direction): calls inside project macro invocations are not indexed (`err_message!(… haystack.path() …)`; `set_errored` reported with no callers); one project macro in a function body makes plain same-file calls in that function unresolved (`opaque-item-may-shadow-name`); explicitly imported and re-exported paths unresolved (`use grep_matcher::Match` then `Match::new`; `grep::searcher::SearcherBuilder::new`); receivers typed by a parameter unresolved. The macro gap reaches requirement impact (`requirements_for … impact` missed a requirement).
- After release: trait-method calls on generic receivers as candidate sets rather than name-only possibles; Go interface candidates with incompatible signatures; `read_source` for code files; result shape (several calls per caller list, default limit 20); typed-model retention of three runs; re-sync after a one-file edit (32 s on ripgrep) — the owner's index speed target.

LIC-2 SPDX tags in review (PR #49, head 7e2df31a, round 1; builder Opus 5.5, reviews Sol 6.1 + Opus 5.5 high; branch `lic-2-spdx-tags`): one `SPDX-License-Identifier: MIT` line on 791 first-party source files, an idempotent script and an enforcing test; 2,816 tests. Untagged by rule: generated files, fixtures, vendored grammars, `examples/`. Builders of R1-J and R1-K must merge main and tag their new files once this lands.

R1-J True docs and honest MCP surfaces in review (PR #50, head 8de5d799, round 1; builder Opus 5.5, reviews Sol 6.1 + Opus 5.5 high; branch `r1-j-docs-mcp-honesty`): stale shipped docs corrected with a test that fails on a named tool or command that does not exist; new MCP resource `pymtheg://code/guide` with a worked graph and links session whose examples a test runs; `read_source` and `requirement_links` descriptions and refusals say what they accept; the first planning write over MCP and the CLI link commands now initialise an uninitialised project as `pymtheg init` would; possible-caller totals over MCP are real totals up to 1,000; five misleading messages reworded; 2,827 tests; acceptance gate unchanged at 466 pass. Left for R1-K: `target-hint` label on name-chosen targets.

LIC-2 round 1 (PR 49, head 7e2df31a): Opus passed; Sol found the exclusion audit read only the top of excluded files and a false sentence about `go build` and build constraints. Fixed, then main merged in and the one new source file tagged: head 70f12e6f, 792 files tagged, 2,818 tests. Round 2 in review (narrow).

LIC-2 merged (PR 49, head 70f12e6f); both models passed the same head in round 2. 792 first-party source files carry `SPDX-License-Identifier: MIT`; `test/licence-tags.test.mjs` enforces it, so every new source file needs the line (`node scripts/spdx-tags.mjs` adds it). Open branches R1-J (PR 50) and R1-K must merge main and tag their new files before their final review. Owner's call, noted: `examples/plugins/javascript.mjs` and 14 helper modules under `test/fixtures/` are untagged by rule.

R1-K Rust links around project macros and imports in review (PR #51, head 79029966, round 1; builder Opus 5.5, reviews Sol 6.1 + Opus 5.5 high; branch `r1-k-rust-macro-import-links`). Three rule changes: only `#[macro_use] extern crate` (not any `#[macro_use]`) makes derives opaque; a workspace `macro_rules!` macro proved unable to define an item or `let` no longer blocks sibling names; calls in macro arguments become links (definite only when the tokens reach a standard format macro unchanged) and macro-body calls are attributed to each invocation. Builder's figures: ripgrep definite 12,121 → 14,385; Vector 78,624 → 80,187; no definite link lost; 90 hand-read links all right; cold index slower (Vector about 650 → 771 s, shared server); 2,848 tests. Still unresolved by design: receivers with no written type (needs type inference). Reviewers are asked to attack soundness with compiler-checked cases.

R1-J round 1 (PR 50, head 8de5d799): both models ran everything and it passed; both blocked on false statements — the guide's caller-count claim (the two classes shared one bound of 1,000), stale module version numbers, and three more stale `docs/support.md` sentences found by running the package (Rust grammar, cross-crate exported macros, TypeScript failure caching). Head 29e11caa: caller classes counted separately and exactly; version numbers removed with a test; `support.md` audited claim by claim (62 claims run); main merged and new files tagged; 2,831 tests. Round 2 in review.

R1-K round 1 (PR 51, head 79029966): both models reproduced the counts and found no lost definite link, but both found wrong definite links in macro shapes, each checked with rustc: a body invoking a macro that defines an item; a function-local macro naming a captured local; a call under a disabled `cfg`; macro factories (7 wrong links in Vector's `vdev/src/utils/macros.rs`; Sol's sample 57 of 60 right, Opus's 63 of 70); `self::`/`super::` inside a generated module. Head 7cc48002 makes macro links definite only under a clean-expansion proof (no attribute, no item but a readable `use`, every invoked macro provably harmless transitively, no function-local one-segment names, nothing inside nested macro definitions or repetitions). Builder's figures: ripgrep definite 12,121 → 13,719; Vector 78,624 → 80,157; 105 sampled links all right; 2,872 tests. Round 2 in review.

R1-J round 2 (PR 50, head 29e11caa): Opus passed; Sol passed all runs and blocked on one sentence (the truncation flag is set when possible callers exceed the bound, not when they reach it). Head 68709dae changes five doc files only; round 3 reads that diff.

R1-J merged (PR 50, head 68709dae); both models passed the same head in round 3. Main now has true shipped docs with a test against naming tools or commands that do not exist, the MCP resource `pymtheg://code/guide`, honest `read_source` and `requirement_links` descriptions, first-write initialisation, exact definite and candidate-set caller counts, and the reworded messages. Follow-ups after release: the doc-names test misses a tool named in plain prose; near matches use the last name only; `read_source` for code files; a comment in `src/graph/command-queries.ts` still says "reached". PR 51 (R1-K) must merge main and resolve the overlap in the Rust rows of `docs/support.md`.

R1-K round 2 (PR 51, head 7cc48002): Opus passed (70 compiler-checked programs); Sol found three more wrong definite links in constructed programs (a transcriber `use` rebinding a macro name; a project `println!` taken for the standard macro; repetition uncertainty lost through a nested macro); Opus added a fourth (an item-defining macro in a block inside format arguments). Manager's first instruction — trust a standard macro name only if nothing in the workspace binds it — was too blunt: ripgrep defines its own `write!`/`writeln!` in unrelated modules, so the trial's `set_errored` callers were lost, and Vector's definite argument calls fell from 1,438 to 315 (head 265b99bf, not reviewed). Decision: a per-site name rule following Rust's macro name lookup (textual scope, `#[macro_use]`, explicit imports resolved in the macro namespace, module items; outside crates fail closed; globs not consulted because a glob that brings in a std-named macro does not compile, E0659 — reviewers asked to attack exactly that), with every path property carried transitively. Head f0a2bef6: ripgrep definite 12,121 → 13,719 with all trial links; Vector 78,624 → 79,082 (argument calls 363, held down by `#[macro_use] extern crate` of outside crates failing closed; audited export lists are backlog); 115 sampled links all right; 2,917 tests. Round 3 in review.

R1-K round 3 (PR 51, head f0a2bef6): Opus passed (47 cargo workspaces across the per-site name rule; 19 standard names × 9 glob shapes all E0659, supporting the decision not to consult globs; samples and figures exact). Sol passed all runs and found one more wrong definite link — `#[macro_export(local_inner_macros)]`, where bare nested macro names bind in the defining crate — plus two wrong statements. Head aa7ee38b: such a macro proves nothing; figures now derived by a committed script; 2,921 tests; corpus counts unchanged. Round 4 in review (narrow). Known limit kept (ruling E4): an outside crate brought in with `#[macro_use] extern crate` that exports an item-defining standard-named macro.

R1-K round 4 (PR 51, head aa7ee38b): Sol passed; Opus passed the `local_inner_macros` fix (25 two-crate workspaces) and all checks, and blocked on two statements (58 files, not 60, import `similar_asserts::assert_eq`; the figures script covers corpus figures only). Head 789b2dfd changes `docs/changes/R1-K.md` and `docs/support.md` only; round 5 reads that diff.

R1-K merged (PR 51, head 789b2dfd) after five rounds; both models passed the same head. Main's Rust graph now: only `#[macro_use] extern crate` makes derives opaque; a workspace `macro_rules!` macro proved unable to define an item or `let` no longer hides sibling names; calls in macro arguments and macro bodies are links, definite only under the transitive clean-expansion proof and the per-site standard-name rule; `local_inner_macros` macros prove nothing. ripgrep definite 12,121 → 13,719 (all R1-G trial links resolve), Vector 78,624 → 79,082; no definite link lost. Backlog after release: audited export lists for `tracing`, `derivative`, `cfg_if` and `similar_asserts` (would recover most of Vector's 20,523 unresolved argument calls); receivers with no written type (type inference); trait-method calls on generic receivers as candidate sets; `$crate::inner!` across crates; Vector's three unreadable files (85,203 links carry `failed-file-unseen-declarations`); cold index a little slower (more links stored). All release chunks are merged; readiness runs on main next.

Release readiness run on main 32222d25 (dev server, 16 November 2026, by the manager): `npm ci --ignore-scripts`, build, format check, `spdx-tags --check`, licence inventory `--check` all pass; `npm audit --omit=dev` 0 vulnerabilities; `npm test` 2,921 pass, 0 fail, 0 skipped; `npm pack` 835 files, 1,879,074 bytes; acceptance harness exit 0, verdict pass, 466 pass, 10 observed, 23 expected-fail, no known gaps (restic: 559 files, 7,356 symbols, 63,088 links, 0 failed, 75.5 s); self-test: every sabotage caught; no containers left. The manager's four readiness conditions are met (chunks merged with both reviews; gate clean; suite clean; MCP-only trials run on a real Go and a real Rust project and their blockers fixed in R1-J and R1-K). Per the owner's instruction, no further work is started: report to the owner. Open decisions for the owner: make the repository public (or publish from a fresh repository), publish to npm and change `"private": true`, the 19 provenance comments, the incremental-index stages. PR 39 stays open for after release.

History clean-up for going public (16 November 2026, Karl's request). The GitHub repository was renamed and stays private as the archive. A full backup bundle of every branch and a cleaned copy of main's history exist outside the repository; nothing has replaced any history. Karl decided the internal documents about his private trial projects must not be in the repository; chunk PUB-1 (PR 52, head c0a1bd21) deletes 14 such files, rewords the few lines in live documents, and makes the package test read private names from a git-ignored `private-names.local`. Review round 1 started with both models.

PUB-1 merged (PR 52, head c0a1bd21) after one round; Opus and Sol both passed the same head. Logged for later, not blocking: `docs/changes/R1-H.md` line 109 still lists `docs/decisions.md` as naming the private projects (true when written); the `\/` escape in `private-names.local` misreads a pattern whose last slash is followed only by letters (fails loudly); the name rule is silent when the file is absent; `test/studio-type-field-edits.browser.mjs` reads a git-ignored evidence file, so it cannot run from a public clone.

History clean-up completed (16 November 2026, on Karl's go-ahead). This repository, `pymtheg`, was created new and private from the cleaned history of main: 792 commits, about 5 MB, the same commits as before with unwanted files removed from every commit and private text replaced, so commit IDs differ from those quoted in earlier ledger paragraphs and pull requests. Checked before the push: every commit and message scanned for private text (none); install, build, format, licence checks and all 2,921 tests pass; 835 files in the package. The earlier repository is the private archive, which holds the old history, branches and pull requests 1 to 52; pull request 39 stays there. Commit authorship is unchanged by Karl's decision. Making this repository public and publishing to npm remain Karl's decisions.

Repository made public and publishing started (17 November 2026, Karl: "make it public lets go through publishing also"; "start at 0.1 for the package"; "make the readme useful please ... what why who when where"). Two chunks: PUB-2 makes package.json publishable at version 0.1.0 and updates what depends on the private flag or the version; PUB-3 (PR 2, head b26ed5ae) rewrites README.md. PUB-3 review round 1 started with both models. Pull request numbers restart in this repository.

PUB-3 round 1 (PR 2, head b26ed5ae): both models passed every command, link and check and both asked for changes: the candidate-set sentence was stronger than docs/support.md (open sets), three option explanations had lost their home, and one change-note line was false; the builder is fixing them. PUB-2 (PR 1, head eadfc263) is built: package.json publishable at 0.1.0, one version source with a guard test, the acceptance gate reports the registry install as not verified; 2,923 tests, gate verdict pass. PUB-2 review round 1 started with both models.

PUB-3 round 2 (PR 2, head ff2f95b3): the builder narrowed the candidate-set sentence, restored the three option explanations, corrected the change note and took the smaller wording points; README.md and its note only. Round 2 reads that diff with both models.

PUB-3 round 2 (PR 2, head ff2f95b3): both models passed the round 1 fixes and blocked on two statements: `--timeout` was said to bound `check` (it reaches only `verify` and `simulate`), and the change note again claimed text was in no other shipped doc. Head 272b30ab narrows the first and drops every such claim; round 3 reads that diff. Logged for after release: `check` accepts `--timeout` and ignores it.

PUB-3 merged (PR 2, head 272b30ab) after three rounds; Opus and Sol both passed the same head. README.md now answers what, why, who, when and where, with a quick start whose commands were run against an installed tarball. Logged for later, not blocking: with `--scenario` the scenario's saved timeout replaces the 45s default; `check` and `emit` accept `--timeout` and ignore it; the PUB-3 note says the package "is published under this name", true once PUB-2 is published.

PUB-2 round 1 (PR 1, head eadfc263): Opus passed; Sol passed the metadata, version source, gate honesty, shipped contents and every check, and blocked on two points: the owner's-name exemption in the package test matched by line shape (a duplicated or nested author line passed), and the publishing steps only suited a first release. Head 74f4e6fb makes the exemption structural, completes the steps, merges main (new README) and aligns the description with it. Round 2 started with both models.

PUB-2 merged (PR 1, head 74f4e6fb) on the manager's ruling, 17 November 2026, at Karl's push to stop the rounds. State at merge: round 1 Opus passed everything (including the acceptance gate and self-test); round 2 Sol passed the metadata, merge, publishing steps and all checks (2,923 tests, 835 files, publish dry run) and blocked on an exotic duplicate-key shape in the owner's-name test; round 2 Opus (received after the merge) passed the code and checks and blocked on one false sentence in the change note. Both models did not pass the same head; the two remaining points were statements in `docs/changes/PUB-2.md`, corrected by the manager in this commit. Logged for later: escaped or oddly indented duplicate `author` keys are not detected by the owner's-name test; in CONTRIBUTING.md move `npm publish` after the pack-list check and say that a 404 from `npm view` means no versions yet. Version 0.1.0 was built and packed from main 3653c6e on the dev server (835 files, sha256 8daf6a9e…98b3fe); the publish itself needs Karl's one-time npm sign-in.

**Released: `pymtheg@0.1.0` is on npm (17 November 2026).** Karl published the tarball packed from main 3653c6e (835 files; registry shasum bcf7bccf…5bb6c7e matches the packed file). npm held it behind a placeholder version `0.0.0-stage` for about five minutes before releasing it. Verified from an empty folder against the registry: `npx pymtheg@0.1.0 --version` prints 0.1.0, `init` creates only `.pymtheg/`, `doctor` reports ready. The acceptance gate's `registry-npx` step can now be made a real check (after-release work). After-release work may start: incremental indexing (Karl: after release), the public-repository sweep, the tool comparison, PR 39 in the private archive, and the logged backlog.

**After-release sweep started (17 November 2026).** Owner request: pull down 20 varied public projects per language (TypeScript, Go, Rust; 60 in all, down from the earlier 40 each), run Pymtheg and the other graph tools on them, and see what needs doing. Two chunks in parallel: SW-1 (branch `sw-1-corpus-sweep`, builder Sol 6.2) picks and pins the 60 repositories in `sweep/repos.json`, indexes each with the released `pymtheg@0.1.0` on the dev server and reports a table plus ranked failure classes in `evidence/sw-1/`; SW-2 (branch `sw-2-tool-comparison`, builder Opus 5.5) builds adapters that normalise CodeGraph, graphify and Pymtheg output to one shape, proves them on a six-repository pilot with hand-checked samples in `evidence/sw-2/`, and recommends which tools to run on all 60. Neither chunk fixes Pymtheg; findings become chunks. Once both merge, the full comparison runs over the 60. Model change by the owner the same day: Sol 6.2 at high effort (`codex` / `gpt-6.2-sol`) replaces Sol 6.1 for builders and reviewers; Opus 5.5 is unchanged.

**Goal for 0.2.0 (owner, 17 November 2026): "initial goal for 0.2.0 is 90% coverage."** Manager's reading, to be confirmed once the SW-1 reviews settle what "unresolved" contains: of the links whose target lies inside the repository, 90% resolved, per language, across the 60-repository sweep, with every repository finishing; links into code outside the checkout are counted separately. First sweep figures (builder's, under review in pull request 4): 53 of 60 graphed; Go mostly 50–80% resolved, TypeScript mostly under 50%, Rust 20–30%; five Rust repositories did not finish in 60 minutes and two mixed checkouts ran out of memory. After-release chunks are ranked by how far they move this figure.

**After-release ledger, 17 November 2026 (evening).** TP (owner: "prune every test that guards no behavior"; builders Opus 5.5 by owner's word): TP-1 (Studio, MCP, browser; pull request 3) merged at `1b0958d` — 2 duplicate tests deleted of 138 files; Opus 5.5 passed, Sol 6.2 blocked on two points at head `b0c185c7`; manager fixed one on the branch (the dirty-file check read the wrong copy of the file; head `3e8a8437`, browser journey not re-run) and overruled the other (a poll of the service's internal run list); merged on the manager's ruling without both models passing the same head. TP-2 (graph, implementation, architecture; pull request 6) in review round 1: Sol 6.2 showed by mutation that three guards were lost (Go dispatch cap, partial replacement with no incoming links, locale-dependent ordering); back with the builder. TP-3 (the remaining files) building. SW-1 (pull request 4) merged at `28d4d94`: 53 of 60 repositories graphed; both models reproduced the sampled numbers and the serde hang, and both blocked on the same wording — "unresolved" includes targets outside the checkout, so the resolved share is not a miss rate; manager added that wording (head `65b4bdf`) and merged. Review measurements kept for the list: gin at least 68% of unresolved links are outside the checkout; one failed Rust file in alacritty blocks 12,344 of 21,467 unresolved links; serde hangs in recursive scope and `use`-path lookups and ignores SIGTERM; three valid Go shapes are rejected by the grammar in golang/tools. SW-3 (branch `sw-3-coverage-scoreboard`, builder Sol 6.2) started on the owner's request "make a list of things we need to support to hit 90% then we can see a progress": coverage of in-checkout links per language, `docs/coverage-plan.md` with support items and the points each is worth, and a script that recomputes the numbers after each fix. SW-2 (tool comparison) still building.

**After-release ledger, 18 November 2026.** Test prune complete: TP-2 (pull request 6) merged at `9ed008d`, both models passed head `1c96d6de` in round 2 after Sol 6.2 showed by mutation that three guards had been lost (Go dispatch cap, partial replacement, locale-independent ordering) and they were restored. TP-3 (pull request 7) merged at `553da92`: Opus 5.5 passed head `61379842`; Sol 6.2 confirmed the restored guards (computed starting value, writer wait for the planning, graph and run-cache stores, signed input in the guarded-call check) and asked for four release-scanner cases back; the builder restored them at head `593cec51`, checked by the manager from the diff and merged without a third round. Totals over the three slices: 11 tests deleted, 17 rewritten, one added, a frozen copy of the old indexer and one unused field removed; the suite was already mostly anchored to behaviour. SW-2 (pull request 5, comparison with CodeGraph 1.6.2 and graphify 0.9.112) merged at `f65c1b3`: Opus 5.5 passed head `e1812900`, Sol 6.2's four leftovers fixed at `7367c804` and checked by the manager. Hand-check of 120 links on six pilot repositories: all 60 only-Pymtheg links true; only-others links Rust 17 true / 3 false, TypeScript 14 true / 2 arguable / 4 false, Go 8 true / 1 arguable / 11 false (CodeGraph matching methods by name). What the others catch that Pymtheg misses, confirmed by both reviewers: TypeScript imports of sibling workspace packages treated as external, functions declared inside functions not recorded, a config extending a preset that is not installed, Rust receiver types on locals and builder chains, Rust glob imports. Memory: Pymtheg 0.1.0 exhausts Node's default heap at about 7,000 TypeScript files (T3 Code at `b387e3a`; the sweep's pin v0.0.24 has 1,006 files and finished). SW-3 (pull request 8) in review: builder's baseline on the 53 finished repositories, strict / estimated-true: Go 77.75% / 87.92%, Rust 28.29% / 39.27%, TypeScript and JavaScript 44.80% / 61.49%. Owner ruling on the measure (18 November 2026): "I would still argue that libraries are linkable to a certain extent as in your code to a library" — links from project code into a library count as covered when the graph names the library and the symbol, and as missed when it cannot say where they go; nothing leaves the denominator. The builder is reworking the measure and the list on that basis for the same push as the review fixes.

**SW-3 merged (18 November 2026): the coverage measure and the list for 0.2.0.** Pull request 8 merged at `cf67929` (head `3f14e339`). Two review rounds; both models reproduced the figures exactly on six freshly indexed repositories and agreed with 29 of 30 blind re-labels each in round 2; both blocked on one rule (crediting a library method from the receiver's type alone: wrong for `Into`, slice methods, extension traits, a local type sharing an imported name). The builder removed receiver-only credit altogether (42,346 Go selectors, 1,454 Rust calls); the manager checked that change from the diff and merged without a third round. Measure (owner's ruling that library links count): LEVEL 2 = (links resolved to a target in the checkout + links to a library where the graph names the unit and the symbol) ÷ all stored links, on the 53 finished repositories; the 7 unfinished are a separate checklist. Baseline with `pymtheg@0.1.0`: Go 74.17%, Rust 33.27%, TypeScript and JavaScript 48.02%. Upper bound if every listed item is done: Go 87.66%, Rust 96.66%, TypeScript and JavaScript 90.10%. Source-only ceilings: Go 87.88% (91.17% if the 48,860 recorded builtin links are credited), Rust 97.46%, TypeScript and JavaScript 91.22%. The list is `docs/coverage-plan.md`; `scripts/sweep/coverage.mjs` recomputes it from a candidate build. Open owner decisions, shown both ways in the plan: credit Go builtins (manager recommends yes), count checked-in minified bundles (recommends no), count verified closed candidate sets (recommends yes; under 0.1 points), read dependency information to lift ceilings. First wave of fixes starts from the list: C-1 Rust analysis that does not finish (serde, rustls, Dioxus, Embassy, swc), C-2 memory on large and mixed checkouts, C-3 TypeScript lexical and nested function declarations, C-4 Go element types and builtins.

**C-2 merged (18 November 2026): indexing stays within the default Node heap.** Pull request 9 merged at `b076864` (head `d7cc5879`). Round 2: Opus 5.5 passed head `aec2a165`; Sol 6.2 blocked on a regression both models found (an added link without `file` aborted the run instead of being recorded) and on wording; the builder fixed both, the manager checked the one-line change from the diff and merged. Overruled as exotic and recorded as known limits: a caching subclass or wrapper of the SQLite store inheriting `independentReads`; a lone-surrogate path in `filesAt`. Results: `microsoft/TypeScript`, `vercel/turborepo` and T3 Code at `b387e3a1` finish on the default heap (0.1.0 exits 134); stored rows byte-identical to 0.1.0 on eighteen repositories across the builder and both reviewers; peak memory roughly a third to a half of before (cli/cli 4.5 → 1.4 GB); warm re-index faster (restic 14.0 → 9.2 s unchanged, 14.7 → 9.3 s after one edit; hono about 44 → 39 s after one edit). Causes removed: a deep copy of the whole graph per module, the store's cache of decoded files, retained source texts, one prepared statement per written link. 55 of 60 corpus repositories now finish. Found and logged: the TypeScript compiler fails an internal assertion on `microsoft/TypeScript`, failing all 27,194 of its TS/JS files; a re-run with a larger heap after a heap exit (proposal); each module's resolve still receives every file in the checkout; one synced commit per file dominates write time.

**C-3 merged (18 November 2026): TypeScript nested declarations and workspace imports.** Pull request 12 merged at `f1e1d5a` (head `b43cc04e`). Round 1: both models found every sampled new definite link true (45 each) and both blocked — requirement links switching between sibling callbacks, 110 previously definite links changed of which most had been right (extensionless ESM imports, interface-member calls resolving differently by import path), a build-output reason claimed without evidence, and 85–90% of the claimed rise coming from new links for plain local variables (symbols roughly tripled). Manager's rulings: plain locals get no symbol rows and no new link sites; calls to interface or declaration-only members keep 0.1.0's rule whatever the import path (whether such a call may be definite at all is a separate chunk); workspace resolution stays although it loads many more dependency files (Astro 512 → 23,338 loads; cold 157 → 183 s, peak 1,172 → 1,679 MiB in one session; Vitest 136 → 150 s, memory unchanged) because it is worth 11 to 29 level 2 points on those repositories. Round 2 at head `1355abc4`: both models confirmed all existing symbol ids unchanged, zero previously definite links lost (42,940 on tRPC), 30 of 30 new links true each, like-for-like figures; Sol 6.2 blocked on a contrived identity case (two textually identical `useEffect` handlers with swapped dependency lists) — overruled, recorded as a known limit; Opus 5.5 blocked on `graph file` with a limit hiding top-level declarations — fixed by ordering top-level first; manager checked that one-line change from the diff and merged. Result: level 2 on shared sites 51.20% → 57.15% on thirteen pins; generated plan 47.83% → 52.90% for TypeScript and JavaScript. Open from this chunk: mappings provable from a workspace package's own `rootDir`/`outDir` (6,472 build-output links), 9,058 unavailable workspace entries, module-wide rule for calls to declaration-only targets, memory of workspace resolution on Astro.

**C-4 merged (18 November 2026): Go member links through element types and struct fields.** Pull request 11 merged at `8554ebc` (head `9a571618`). Round 1: both models found every sampled new definite link true (40 each) and both blocked — a wrong definite link across build variants (`_windows.go` / `_linux.go` declaring a type differently), and anonymous-struct identities re-scoped from their owner to a file-wide counter, which silently redirected requirement links and broke links made on 0.1.0. Fixes: selection runs once per build variant and is definite only when all agree, with a new `constraints.ts` reading `//go:build`, `+build`, filename suffixes and cgo; identities come from the owning declaration as in 0.1.0; field-less `struct{}` gets no symbol; generated symbols rank after named ones. Round 2 at head `18537ee6`: both confirmed all base symbol keys unchanged, zero links lost, retargeted or demoted, 30 of 30 new links true each, determinism and toolchain agreement (0 disagreements on restic); both blocked on one defect in the new constraint code (several legacy `// +build` lines read as only the first, giving a wrong definite link); Sol 6.2 also found two over-wide candidate sets (a method excluded by the caller's constraint; cumulative release tags) and Opus 5.5 two further small holes (missing GOARCH names; a `+build` line directly above `package`). The builder fixed all five with tests; the manager read the diff against both fixtures and merged without a third round. Go module version 28. Result: Go level 2 on the plan 76.81% → 79.11%; on the 20 Go pins 74.16% → 77.10% (76.67% with new-site links removed from both sides). The plan block, regenerated on all 20 TypeScript pins with the merged build, shows TypeScript and JavaScript at 56.43%. Known limits recorded: impossible GOOS/GOARCH pairs kept in candidate sets; inserting an anonymous struct above a linked one inside the same owner shifts its number while the check stays ok (as in 0.1.0).

**C-5 merged (18 November 2026): library targets as first-class graph entries (core).** Pull request 10 merged at `58584f1` (head `3ea82978`). Round 1: Opus 5.5 passed with a backlog that the manager had built before the language chunks start (an evidence kind `declaring-owner` for a library member whose declaring owner is proven, with the decision narrowed to rule out only a guess from the receiver's type alone; stale `libraries` dropped from resolver input; a forged parse-draft `libraries` field refused; a real MCP test); Sol 6.2 blocked on the coverage scripts failing once a real library row exists, a reader opened during migration disagreeing with itself, and a fabricated version being accepted. Round 2 at head `00e43ca3`: Opus 5.5 passed; Sol 6.2 confirmed all of it and found that any clean context file (`tsconfig.json`) was accepted as a version's source; the builder restricted sources to each ecosystem's manifests and lockfiles by name (`versionFiles` in `src/graph/identity.ts`); manager read that diff and merged. Overruled: the store verifying a module's semantic proof — that trust sits with the language modules and their reviews, and the design says so. What exists now: outcome `library` beside resolved, candidate set and unresolved; a table of library targets (ecosystem, unit, optional symbol, optional version with its manifest, required evidence kind); `pymtheg graph uses UNIT [SYMBOL]` and MCP `code_graph` action `uses`; schema 4 with in-place migration from 0.1.0 stores; coverage scripts crediting stored targets directly. No language records library targets yet. Owner-level decisions applied by the manager: Go builtins count as identified library targets; minified bundles do not count toward coverage; a verified closed candidate set counts as covered.

**C-1 merged (18 November 2026): Rust analysis finishes.** Pull request 13 merged at `857ef99` (head `7d876cb`). Round 1: both models confirmed stored results identical to 0.1.0 on seven Rust repositories (about 420,000 links), the lookup memo against the compiler in both input orders, signals ending the process within a fraction of a second and clear worker failures; blockers were mechanical (format check, merge with C-2's reorganised indexer, a coverage label) plus Sol 6.2's request that cancellation leave no rows — ruled by the manager as the existing recovery contract (rows may stay provided the store reports incomplete at once and the next run repairs it), now tested on the new path. Round 2 at head `acc7fa48`: Opus 5.5 passed; Sol 6.2 confirmed everything and blocked on one sentence about Embassy that said more than was measured; the manager corrected the sentence on the branch and merged. Result: serde, rustls and Dioxus finish (serde about 2.5 to 4 minutes cold, previously over 60); 58 of 60 corpus repositories finish; Embassy and swc complete Rust analysis and run out the hour afterwards (swc profiled in SQLite writes; Embassy not profiled) — chunk C-6 (write speed) is building. Rust analysis and resolution run in owned workers that receive only Rust facts (no source text); worker cost in peak memory measured between −10% and +11% on three repositories. Backlog: an order-dependent unresolved link in glob-import cycles that predates this chunk (never a wrong target); the main thread keeps a second copy of the resolve input; no test fails if the abort rethrow in the indexer's error handlers is removed. Also started after C-4: C-7 (TypeScript property chains and type parameters, pull request 14, one wrong definite link found by both reviewers — a factory returning two same-shaped object literals — with the builder) and C-8 (Go: local replace targets, testdata packages, pointer conversions, pull request 15, in review; the builder measured that 68% of the remaining unresolved member links on call results end in a library type).

**C-7 merged (18 November 2026): TypeScript member links through checkout types, and type parameters.** Pull request 14 merged at `a5dfc4e` (head `de37a5cf`). Round 1: both models confirmed no main link or symbol key changed and sampled new links true (43 type-parameter links checked against the TypeScript checker), and both blocked on one wrong definite link — a call through a function returning same-shaped object literals from more than one place (redux-toolkit `anySignal`: the call linked to the no-op `clear`). Fix: `object-producers.ts` — a member of an object type is a definite target only when one place in the checkout produces the object; several producers give a candidate set; unprovable stays unresolved. Round 2 at head `5fddf430`: Opus 5.5 passed (no way found to get a definite link with two producers; two links the fix removed had in fact been wrong in tRPC); Sol 6.2 blocked on a function that can complete without returning combined with `??` (fixed), destructured results losing correct links (37 of 42 restored, 2 candidate sets, 3 unprovable) and a write through an open index signature in another function (overruled: links follow the static declaration, recorded as a known limit); manager checked the last diff for the regression tests and merged. Type parameters and plain locals take no symbol rows and add no link sites. Result: TypeScript and JavaScript level 2 57.98% → 60.29% on 18 matched pins. The chain item settled only 7 of 32 originally sampled sites: most of the rest end in dependency types, which the TypeScript library-targets chunk must cover. Backlog: the "written elsewhere" check withholds every member of a name if any code assigns to that name (coverage only); four two-producer shapes that main already links to one target (ternary between two named objects, `Object.assign` in a ternary, shorthand to a named function beside an arrow, `export let` reassigned in another module); a non-callable numeric class field.

**C-9 merged (19 November 2026): Rust links to library symbols named by path — the first language to record library targets.** Pull request 16 merged at `0e58876` (head `ffd7a6da`). Round 1: Opus 5.5 passed (no wrong library target in 45 samples or any shadowing, crate-name, version or macro fixture); Sol 6.2 blocked on macro imports stored without `!`, `cargo vendor` crates recorded as library targets, and a merge conflict. Both found the score had FALLEN (33.53% → 31.47%) because correct targets were withheld: main's figure came from a loose reconstruction in the scoring scripts, and the resolver withholds whenever a macro in scope might define the name. Added on the manager's instruction: patch/replace uncertainty limited to the patched packages; a name bound by an explicit `use` in a module is credited although a macro in that module could define items (rustc rejects the conflict: E0255/E0252/E0254/E0659 — Opus 5.5 confirmed with 76 compiled fixtures, Sol 6.2 with 23); the type segment of `Type::member` credited, the member not. Round 2 at head `2656be3d`: Opus 5.5 passed; Sol 6.2 found git-vendored dependencies still recorded as library targets; fixed by matching Cargo source replacements by source identity; manager read the diff and merged. Result on 18 Rust pins: 78,048 stored named library links; level 2 32.13% all sites, 32.52% like-for-like (main's reconstructed figure was 33.53%); every definite checkout link and receiver-call decision unchanged. Still withheld: 132,152 path-named library references — 94,729 because a macro in scope might define the name, 22,818 other (mostly an export's namespace unproven), 8,510 associated members with unknown owner, 4,979 competing import or glob, 1,116 Cargo uncertainty. Next Rust chunk decided: C-12, macros that cannot define the name (project macros read from source; outside macros credited as resolved with a recorded assumption). Note: the self-indexing test timed out for several agents on this day on main as well; the dev server's disk was saturated by concurrent corpus runs (CPU time unchanged, wall time doubled) — C-6 addresses write speed.

**C-6 merged (19 November 2026): index writes through a write-ahead log.** Pull request 18 merged at the commit after this entry's parent (head `8ce4c7fb`). REVIEW EXCEPTION, recorded: both attempts at the Sol 6.2 review failed with a provider refusal asking for the owner's hardware key (the provider's screening reacted to the subject, a database corruption defect); the pull request was therefore reviewed by two independent Opus 5.5 reviews — a general review and an adversarial durability review — and not by both models. Durability review: 56 real SIGKILL points (43 cold, 13 warm) and 304 power-loss variants on restic: no state wrongly reporting complete, no realistic corruption, every repair equal to a clean index; about 113,000 reads from other processes across both mode switches with no error. General review: restic cold 1,175 and 1,697 s on main against 162 s on the branch with identical rows; forced fallback identical to main. Both blocked on one finding (first raised by the cut-off Sol runs): SQLite 3.7.0–3.51.2 has a documented write-ahead-log reset defect that can lose part of a committed transaction when two processes write or checkpoint at once, and Node 24.0.0–24.14.x and 25.0.0–25.8.x bundle affected versions (the acceptance gate tests Node 24.0.0). Fix: the log is used only when `sqlite_version()` on the connection is 3.51.3, 3.53.0 or later, or the backports 3.50.7 / 3.44.6 (3.52.0, withdrawn, counts as affected; unknown counts as affected); otherwise the rollback journal exactly as before; tests inject the version, including an end-to-end fallback index. Manager read the guard and merged. Behaviour: Linux local filesystems only; one commit per file as before; checkpoints every 10,000 pages; the completion record written with a full sync; rollback-journal format restored when the last writer closes. Effect: Embassy finishes its cold index (1,918 s against 2,900 s); swc now stores all files and then exhausts the default JavaScript heap in a later phase (51,681 files) — the last unfinished corpus repository. Known limits: a store left in log format by a crash on an affected Node between unreleased builds; two cold indexes racing report a UNIQUE constraint error instead of "database is locked" (on main too).

**C-10 merged (19 November 2026): Rust references to local bindings and method calls on locals of checkout types.** Pull request 19 merged at `fd7f840` (head `20daef0`). Round 1: Opus 5.5 passed (148,244 definite links unchanged on sled, redb, tantivy and Vector; 126 new links hand-checked; every changed test expectation matches rustc) and Sol 6.2 blocked on wrong definite links in unusual shapes; between them seven such shapes (reference alias borrowed again; alias default naming another parameter; macro in pattern position; generic parameter crossing namespaces; struct literal naming an imported variant; block const shadowing a const generic; `let Some = …`), all fixed by withholding, plus a cost overrun (redb CPU +25%, Vector memory +28%) brought back by memoising binding lookups. Round 2 (Sol 6.2, head `49c3623b`): all reproductions right or unresolved; 32,049 definite checkout links and 12,272 library rows unchanged against main with C-9; 30 new links right; blocked on one fixture row that still generated invalid Rust and one overstated sentence; the manager fixed both on the branch, ran the test file, and merged. Local bindings, parameters and generic parameters take no symbol rows and add no link sites (target = enclosing function with the binding in link data). Result: Rust level 2 31.10% → 35.80% on 18 pins. Backlog from review: valid local bindings withheld because of unrelated block imports (87 of 5,940 on redb, 192 of 3,366 on ripgrep); redb CPU measured between +8% and +21% over main by different reviewers; about 29,700 unresolved method calls have a receiver produced by a library callee (`Vec::new`), 11,670 go through a method that is itself unresolved, 10,171 need trait dispatch — sized for the next Rust receiver chunk.

**C-8 merged (19 November 2026): Go links through local replace targets, testdata packages and pointer conversions, with build-configuration coverage.** Pull request 15 merged at `90d2303` (head `d86f6ef1`). The chunk set out to follow results of checkout functions; the builder measured that most of that already worked and that of the remaining unresolved member links on call results 68% end in a library type, 16% in an interface and 5% in a generic result. What it built: a `replace … => ..` target as a local directory (gopls: 777 imports into golang/tools), packages under `testdata`, `_x` and `.x`, pointer conversions with their depth recorded (Go module version 29), and — from review — a rule that a call through a declaration that differs per build variant is definite only when the variants cover every ordinary build of the calling file and agree, applied to function results, member selection and promotion, and to C-4's selection over types declared in several variants. Round 1: Opus 5.5 passed; Sol 6.2 blocked on six points (bare `..` with no parent `go.mod`, an unused replace winning, pointer indirection through an alias, variant coverage, evidence wording, merge). Round 2 at head `b1c8e877`: Opus 5.5 passed (46 calling files checked against `go list` over 21 ports × 12 tag sets × cgo on/off, 0 contradictions); Sol 6.2 blocked on a hand-set `cgo` tag selecting another declaration and on a platform-specific method beside a promoted one (both fixed), and on imports of packages that cannot build and on vendor precedence over a local replacement (both overruled and recorded as known limits; the vendor case is real for vendored systems repositories and is a later chunk). Manager's ruling on pebble: a build that exists only because a reserved name is set by hand as a tag and in which the callee has no declaration does not count against coverage. Result on 20 Go pins: +10,741 definite links, none lost or retargeted; 5 links (cilium `*sys.FD` methods) correctly moved from definite to candidate sets; Go level 2 77.10% → 77.81%. The plan block was left as main's because C-9's input was never archived; the cumulative input is being rebuilt in C-12.

**C-11 merged (19 November 2026): TypeScript and JavaScript links to runtime, Node and package symbols.** Pull request 17 merged at `8e5e405` (head `2cd28221`). Level 2 on the 18 TypeScript pins 51.92% → 67.36% (66.91% like-for-like); overlapping web/Node globals 747 → 7,217 definite, 2,796 → 19,260 candidate sets, 23,326 → 392 unresolved. Four review rounds. Rounds 1–3 blocked on wrong definite browser targets where Node also declares the global: packages without declared evidence, type-only globals and inherited members, npm aliases, Node evidence inside a file, subclasses of web globals, and an explicit `types` list that does not name Node (manager's ruling: Node is expected for a whole program when any file has Node evidence, or when `@types/node` is declared and an imported package's declarations were not captured; cost 2,053 links from definite to candidate set). Round 4 on head `f0b4a82`: Opus 5.5 passed (20 of 20 sampled definite links right; all 54,210 definite links on Mermaid unchanged); Sol 6.2 passed the three fixes and blocked on two points. One accepted and fixed in `2cd2822`: a `.js` file whose package.json has no `type` is CommonJS, so an unbound `require` there is Node evidence. REVIEW NOTE, recorded: that last change is one predicate, one unwrap and a test; the manager read the diff and the builder's results (169 C-11 tests, 61,330 definite Excalidraw links unchanged) and merged without a fifth round. One overruled: Dexie source with no Node evidence keeps definite browser targets although the library can run on Node with a shim; the graph links to the declaration the project's own compiler configuration binds. Further work: mapped types over `Response`/`Request` (`Omit`, `Pick`) lose the Node alternative for body methods; Bun top-level catalogs are not read.

**C-14 merged (19 November 2026): Go links to builtins and library packages.** Pull request 21 merged at `5fe134d` (head `2ee6f45b`). Go level 2 on the 20 Go pins 77.81% → 84.87% on the source-only route (plan section 79.11% → 84.99%); with the opt-in toolchain route restic reaches 91.08%. Stored: imports of packages outside the checkout as unit-only library links, package-qualified names as unit and symbol (version from `go.mod` only when one module provides the package, nothing replaces it and, in a workspace, all members agree), 48,840 builtin calls. Members on library types stay unresolved (`library-member-unproven`, 111,406 links) on the source-only route — chunk C-17. Nothing lost: 1,512,998 rows compared as relation multisets, 1,023,393 definite checkout links unchanged. Round 1: Opus 5.5 passed all checks (40 of 40 on its own audit, three mutations caught by the tests) and blocked only on a merge conflict; Sol 6.2 blocked on six points, all fixed except one overruled (an import Go itself forbids): filesystem-path replacements, workspace versions, package names guessed from import paths (two plausible imports now give a candidate set), test-data trees that supply their own packages (119 golang/tools links now withheld), and two evidence corrections. Round 2 on `2ee6f45`: Opus 5.5 passed; Sol 6.2 passed four points and all figures and blocked on two, both overruled by the manager as too rare to hold the merge and logged as further work: a quoted replacement path containing spaces is split at the space, and a `go.work` member outside the checkout can raise a version above the one recorded (the link is right; only the version is affected). Further work also: Windows-style relative replacement paths; a `golang-` prefix in the package-name rule; `graph uses` for methods promoted from unexported owners. Cost: 8–18% more CPU on a cold index, all in store writes of library rows; wall time and memory unchanged.

**C-12 merged (19 November 2026): Rust names that a macro in scope cannot define.** Pull request 20 merged at `57f4428` (head `fdec329a`). Level 2 on the 18 finished Rust pins 40.17% → 40.25% with proofs alone → 42.04% with the recorded assumption `rust-external-macro-name` (a macro from outside the checkout does not introduce the looked-up name when that name is absent from, and not derived from, its input); 786 proven and 16,923 assumed links, the assumed ones marked in `data.assumes` and reported separately. First pass returned for cost (repeated lookups; now about 3% CPU and memory). Round 1: Opus 5.5 passed (56 compiler-checked fixtures agree, 42 of 42 assumed links right); Sol 6.2 blocked on a proof bug (nested macro calls by absolute path dropped), an assumption too wide for loaders with no identifier input and for derives that name items after their input (`ConfigBuilder`), and a plan that changed other languages' sections; all fixed, plus generator crates `error-chain`, `uniffi`, `wit-bindgen`, `slint`, `tonic` excluded. Round 2 on `12ad591`: Opus 5.5 passed; Sol 6.2 passed all but one proof bug: `$crate` in a macro defined in a file shared by two crates (library and binary, or `tests/common/mod.rs`) was resolved against the first owning crate. Fixed in `fdec329` by requiring one known defining crate. REVIEW NOTE, recorded: that fix is one helper used at two sites plus two compiler-checked fixture pairs; the manager read the diff and the results (three pins, 67,433 definite decisions unchanged) and merged without a third round. Census of what is left (`evidence/c-12/remaining.md`): 166,999 links still withheld for macro scope — 68,999 beside a derive, 62,654 unidentified (largest `#[test]`), 16,014 local `macro_rules!`, 10,972 other attribute macros — chunk C-18 (macro identity). Further work: config-file generators (`typify`, `wasmtime` bindgen) still get the assumption; a name inside a `#[tokio::main]` body is withheld for the whole module level.

**C-16 merged (19 November 2026): TypeScript and JavaScript test globals and library members.** Pull request 22 merged at `bdcc7d5` (head `224fc90b`). Level 2 on the 18 TypeScript pins 67.36% → 70.42%: 42,427 bare test globals (`test`, `describe`, `expect`, `it`, `vi`…) attributed to Vitest, Jest or Mocha when the compiler program requests that framework's ambient types; 32 standard links; 2,070 unit-only links from annotations naming a type imported from a proven package. All 979,255 definite destinations on main unchanged. Review on `6323a18`: Opus 5.5 passed (45 of 45 on its own audit; 121,052 definite links unchanged on six pins); Sol 6.2 reproduced the figures and blocked on three points. Accepted and fixed in `f961274`: a competing ambient request that declares the same names (Cypress, Chai, Jasmine, QUnit, WebdriverIO, jest-dom) leaves those globals unresolved with reason `competing-test-globals` (906 links withdrawn, on Excalidraw and tRPC). Overruled, recorded as known limits: `fetch` inside a Playwright `page.evaluate` callback follows the enclosing program's compiler configuration (the C-11 ruling); run-time replacement of a library member (`mock.method(Math, "max", …)`) is not modelled. REVIEW NOTE, recorded: the fix is one table and one check with behaviour tests; the manager read the commit and the results and merged without a second round. FINDING that sets the next TypeScript chunk: the rows for members of package types barely moved because the sweep checkouts have no installed dependencies — 79 of 100 sampled return-type misses need declarations that exist only after an install. Further work: `err.toString()` on an `Error` is stored as `Object.prototype.toString` (on main before this chunk too); type-alias members and interface members are named differently (`Locator.click` versus `Locator.prototype.click`).

**C-17 merged (19 November 2026): Go members of standard-library types, with no Go toolchain.** Pull request 25 merged at `a369453` (head `b21a3ea1`). Go level 2 on the 20 Go pins 84.87% → 91.22% (plan section, which also counts Go files in other languages' repositories, 84.99% → 89.79%); 95,955 new links. A 70 KB table generated from Go 1.27.4 ships with the package: for every exported standard-library type its members with the declaring owner, kept only where identical on all 47 platforms, each with its first Go release and used only when the module's `go` directive includes it. `buf.Write` → `bytes Buffer.Write`; promoted members name the real owner (`t.Fatal` → `testing common.Fatal`, found by `graph uses testing T.Fatal`); a standard interface's method is a definite link to the interface method; a checkout struct embedding a standard type follows Go's depth rule. Nothing lost on 1,512,998 rows. Review on `fe64073`: Opus 5.5 passed (8,298 of 8,298 links that go/types also decided agree on five pins the builder had not used; 40 of 40 by hand; the table regenerates byte for byte; 30 entries right against `go doc`); Sol 6.2 confirmed the figures (40 of 40 on four other pins; 1,011 of 1,011 on esbuild) and blocked on five points. Four accepted and fixed in `b21a3ea`: a type name that aliases different standard types in different build variants no longer gives an owner (two real links on cilium/ebpf withdrawn); an absolute `go.work` `use` path records no version; a malformed `go` directive is not a version; the `graph uses` owner rewrite applies only where the graph holds Go standard-library targets for the unit. One overruled, recorded as a known limit: definite links on receivers that Go itself rejects (the graph does not model code that does not compile). REVIEW NOTE, recorded: the fixes are four small, separate changes with behaviour tests; the manager read the diff and the results (nothing lost on all 20 pins, 1,394 of 1,394 on bbolt) and merged without a second round. Also folded in from C-14's review: a quoted `replace` path with spaces is read whole; a `go.work` member outside the checkout records no version. Still unresolved on the 20 pins: 43,180 with no recorded reason (receiver type not shown in the source), 20,160 `library-member-unproven` (third-party types). Further work: method expressions, standard types embedded in checkout interfaces, ranging over standard named containers, platform-specific members through the build-constraint solver.

**C-15 merged (19 November 2026): a failed Rust file is named as the reason only where it could change the answer.** Pull request 23 merged at `ac83f4c` (head `891c3505`). The chunk was assigned as the largest row of the Rust coverage plan ("keep independent Rust links resolvable after a different file fails", 308,480 links, 13 points). FINDING: that row was a labelling error. A diagnostic build that treats every failed file as empty resolves only 468 of 323,535 labelled links; the resolver was already narrow, but its final step stamped `failed-file-unseen-declarations` on every unresolved link in any crate that could reach a failed file. This chunk records the reason only where the failed file's content could change the answer: labels on the five affected pins 308,770 → 143,724; no link changes outcome, target, candidate set, library rows or assumption marks (310,479 definite links compared), so coverage does not move. Second finding: 27 of the 29 failed Rust files on the sweep are valid Rust that the vendored grammar rejects (18 of them `str` used as a macro name) — chunk C-21. Round 1: Opus 5.5 passed the claims and blocked only on the merge with C-12; Sol 6.2 blocked on two dropped reasons (a configuration-gated impl; a receiver produced by a macro, found on rustls) and a cost sentence that contradicted its table; all fixed, and the extra cost removed. Round 2 on `891c350` after a hand merge with C-12: Opus 5.5 passed (90,182 links on rustls and mdBook identical to main apart from reasons; 20 of 20 dropped reasons right); Sol 6.2 confirmed all four checks (100,894 links identical, 20 of 20) and blocked on two further dropped reasons, both overruled by the manager as constructed shapes that affect only the wording of the reason on a link that stays unresolved: a configuration-gated local closure with a failed glob that could supply the same name, and a field reached through a `Deref` impl that only the failed file could hold. Logged as further work, with: links left unresolved with no reason at all where the failed-file label was the only one; main records repeated reason tokens on about 10,000 Rust links.

**C-18 merged (19 November 2026): identify the derives and attributes beside a Rust name lookup.** Pull request 24 merged at `b541911` (head `e32e3553`). Rust level 2 on the 18 finished pins 42.04% → 43.16% (about 7,950 proven and 2,780 assumption-marked new links). The chunk changes only identity — which macro a derive name, attribute name or macro path refers to — so C-12's proofs and assumption can apply: macro sub-namespaces (a type or trait named `Debug` does not bind the derive), how built-in attributes can and cannot be rebound, glob-supplied macros that compete with a prelude name are a compile error (confirmed with rustc by both reviewers), and facade re-exports (serde, tokio, clap, rstest, bitflags) through the Cargo graph. Round 1 on `ccee1bf`: Opus 5.5 passed (40 of 40; six pins unchanged; every identity rule checked against rustc); Sol 6.2 (after one provider failure, completed on a restart) blocked on three points. Kept: known-release identity applies only when the facade and the crate implementing the macro are both registry-sourced in the visible Cargo graph (a patched or in-checkout `tokio-macros` behind `tokio` gave a wrong marked link); the comparison script now compares assumption marks; plus behaviour tests for the glob rule, which could previously be broken either way without a test failing. MANAGER'S REVERSAL, recorded: the third point (a macro export that the dependency's enabled features do not provide must not count) was accepted, then reversed when the fix withdrew 4,467 links definite on main; the case only arises in code that does not compile. Round 2 on `e32e355`: Opus 5.5 passed (nine cargo-checked provenance fixtures, three pins mark-aware); Sol 6.2 passed all code checks and blocked only on stale figures in the pull request description, which the manager corrected. Cost recorded: 103 links definite on main are now withheld on Fjall and Cortex-M, which commit no `Cargo.lock`. Further work: without a lockfile every facade with a separate implementing crate is withheld even when the checkout shows no override (library repositories often commit none); macro opacity still about 160,000 links.

**C-20 merged (19 November 2026): TypeScript library members from installed dependencies.** Pull request 27 merged at `8f89efa` (head `730e20ae`). MANAGER'S DECISION, recorded: when a checkout has installed dependencies the graph reads package declaration files from them (read-only, only the files the compiler program pulls in, never outside the project, nothing from an install executed, installed files supply targets only), and the sweep reports TypeScript both ways; the 0.2.0 goal for TypeScript is measured on the installed figure, because a developer's checkout has dependencies installed. TypeScript level 2 on the 18 pins: bare 70.42% (identical to main link for link) → installed 80.28% (15 pins installed with lifecycle scripts off; Nest has a dependency conflict, Zod and T3 Code use package managers the sweep installer does not handle; those three keep their bare figure). Installed mode gains 142,312 links and withdraws 5,098 that are definite on a bare checkout. Round 1 on `91ae27a`: both reviewers confirmed bare equals main, the read boundary (no access outside the checkout under symlink, `types`, `paths` and plugin probes; nothing executed), staleness handling and 40 of 40 new links; both blocked on a wrong count in the note (8,369 withdrawals, not 7,000); Sol 6.2 also blocked on a wrong definite checkout link under a pnpm override. Fixed: a physical install takes precedence over the inferred workspace link; counts corrected; and, at the manager's request, withdrawals reduced from 8,369 to 5,098 by using the checker's own answer for test globals when the competing packages' declarations are installed. Round 2 on `730e20a`: both passed (install precedence right under real npm, pnpm and Yarn installs; test globals match `tsc`; 50 withdrawals sampled between them: none a wrong bare link except one Vite case where the bare graph picked a package's Node entry and the project's build selects the browser entry). Further work: 5,098 withdrawals are mostly correct bare links whose proof installed mode loses (merged declarations with `@types/node` and React stubs; 210 `import React` defaults that augmenting packages turn into candidate sets); heap exhaustion aborts the process instead of failing with a reason; warm queries re-check metadata for every recorded install input; a warm index of installed tRPC takes 207 seconds (chunk C-22, re-index time); Yarn Plug'n'Play and stores outside the checkout are not read; the sweep installer does not handle Bun.

**C-19 merged (19 November 2026): what a Rust toolchain route would give (measurement only; no product code).** Pull request 26 merged at `2118abf` (head `84b7ba57`). Why: three Rust source-only chunks in a row added one to two points each (C-12, C-15, C-18) and the remaining gap is spread over macro scope (about 160,000 links), method calls on receivers of unknown type (about 163,000) and parser gaps. Measured on all 18 finished Rust pins with `rust-analyzer scip` (1.98.1, the only usable source of references on a stable toolchain): Rust level 2 43.16% today → 85.89% if unresolved and candidate links take the toolchain's answer under two gates (no answers on links under a non-`test` cfg condition; no trait-method declarations) → 92.39% ungated. Agreement on links Pymtheg already calls definite: 286,746 of 286,806 name the same declaration verified on both sides (99.98%; 79,688 of those without a version to compare; 0.88% unverifiable); of 120 disagreements checked by hand Pymtheg was right on 14, both named the same declaration on 106, and the toolchain was right over Pymtheg on none. Catches, each verified independently by both reviewers: it runs every build script and loads every proc macro and configuration cannot switch that off; it needs the project's crates downloaded and silently degrades offline with an empty cache; a failed build script still exits 0; a re-run after a one-file edit costs about as much as a cold run (20 s to 7 min, 1–10 GB), so it could only be a slower background upgrade over the source-only route; about 51,000 links sit in files no default build target includes. Review: round 1 both blocked (Sol 6.2: the join credited some wrong answers and the agreement figure was name-based; Opus 5.5: one count from the wrong log line); round 2 on `566eb9d` with a strict join and two-sided identity check: Opus passed, Sol reproduced every coverage figure and blocked on two ways the identity check could still say "same" (two versions of a crate; two impls' methods of one name), fixed in `84b7ba5`. REVIEW NOTE, recorded: that last change is confined to the measuring script and its tables; the manager read the diff and merged without a third round. DECISION OPEN, the owner's: D17 reserves `rust-analyzer` to Karl; the manager recommends an opt-in, per-project Rust route on it, on the Go route's terms, and reporting Rust both ways.

**C-21 merged (19 November 2026): the Rust grammar accepts six valid shapes it rejected.** Pull request 29 merged at `e66b450` (head `52f0f515`). Six own patches under the grammar rule (0009 primitive-named macros such as `str![…]`; 0010 `dyn 'a + Trait`; 0011 attributes on function and closure parameters; 0012 nightly `box` patterns; 0013 `where dyn Trait:`; 0014 turbofish in a struct pattern), a reproducible `.wasm` (`421c975a…`), and one parse fix (the words inside an attribute on a closure parameter are not bindings). Gate: 11,022 of 11,022 files that parsed before give identical trees across the Rust pins, turborepo and Vector; 48 files newly read; 19 still fail (10 are not Rust; 9 are other valid shapes, the next being numbered fields in struct patterns and `where dyn A + B:`). Graph effect on the 7 affected pins: the failed-file reason goes from 140,494 links to none; 1,224 more links resolve on existing sites, as C-15 predicted (the failed files were not what stopped most of those links); all-sites Rust level 2 moves 44.42% → 44.27% because the newly read files (mostly test code) add 17,587 sites that resolve at 23%. One definite link lost (dioxus `self.base()`, now unresolved because a newly read file holds an impl the resolver cannot place) — restored by a rule in chunk C-24. Review on `22c2136`: both reviewers rebuilt the grammar to the committed bytes, confirmed tree identity (Opus 5.5 on every Rust file of Vector, helix and rustls; Sol 6.2 on clap, ripgrep and a Vector sample), checked all six shapes against rustc, and found 30 of 30 sampled links right on mdBook and clap; both blocked on a coverage test still reading an older input (the sweep tests are not part of `npm test`; the builders' common brief now says to run them); Sol also on qualified turbofish patterns emitting no constructor reference and a wrong statement about upstream. Fixed in `52f0f51`. REVIEW NOTE, recorded: the fix is one test path, one condition in the reference visitor with tests, and patch-header text, with the `.wasm` unchanged; the manager read the diff and merged without a second round. Noted for later: the `rust-taint` plan row still shows points from old audit labels and needs a refreshed sample.

**C-23 merged (19 November 2026): the remaining TypeScript links with dependencies installed.** Pull request 30 merged at `22d5d75` (head `d83797ba`). TypeScript level 2 on the 18 pins: bare 70.42% (identical to main); installed 80.28% → about 82.4% (16 pins now install: Nest added with its own install flags, scripts still off). Recovered: merged declarations where one declaration is the real owner (React's empty global stubs give way to `lib.dom`; `import React from 'react'` belongs to `react`, not to packages that augment it), named imports after the install-precedence change, and 473 tRPC targets that main pointed at a registry symbol where the install links into a checkout package whose build output is missing (now unresolved with a reason naming the unbuilt entry). C-20's 5,098 withdrawals fall to about 3,400. CENSUS of the 173,491 links still below level 2 in installed mode, by a 200-site sample: 64 need the project's generated or compiled output, 52 are checkout code the graph cannot follow, 34 have no static answer, 25 name only the package, 15 unclear, 10 the compiler knows but the graph withholds. ESTIMATED ceiling (sample-based, not measured): about 88.5–91% on unbuilt checkouts, about 94–97% with projects built. Round 1 on `4ed007e`: Opus 5.5 passed; Sol 6.2 confirmed bare and installed preservation and blocked on two same-named factories in one package (`@volar/language-server`) collapsing into one definite target. Fixed: names synthesised from a declaration without a unique exported name carry the declaring module's path within the package (4,674 stored names gained a prefix; ordinary export names unchanged). Round 2 on `d83797b`: Opus 5.5 passed (npm and pnpm graphs byte-identical; Excalidraw bare identical, installed loses nothing); Sol 6.2 passed the fix and all checks and blocked on a related case that main already has, overruled by the manager as not introduced by this change and logged: Zod 3.25 ships `zod/v3` and `zod/v4` in one package, each with `ZodType.prototype.parse`, stored under one name, so a call that could be either is one definite link. Further work: sub-path in the name when two sub-paths export the same name (and same-named exported interfaces in two modules of one package); type-literal members are always qualified while interface members are not; Bun and `nub` installs. The difference between the standard installed sweep (82.37%) and a controlled run (82.46%) is the file-stamp defect fixed in pull request 31.

**C-13 merged (19 November 2026): TypeScript analysis that contains compiler failures and bounds its work.** Pull request 28 merged at `4f35ca3` (head `0a3f2446`). Built: a compiler exception fails one file with the compiler's message, not the whole module (cap of 100 such files per program); a leak fixed (each rebuild kept the previous program alive: 607 MB → 2,499 MB over 21 rebuilds on a 2,022-file fixture, now flat); a program bound of 50,000,000 characters counted over everything a program loads, in the compiler's load order; a `package.json` that starts with a byte-order mark is read (Vite: 10,558 links gain library targets, 56.64% → 71.19%); the taint walk no longer asks the checker about every named node (one 8.9 KB stress test exhausted the heap), shares cause sets, and has a deterministic budget of 8,000,000 steps whose exhaustion is treated as unknown — links that bind a failed file directly stay `invalid-code`, every other link in the program becomes `taint-budget-exhausted`. Seven pins match main row for row apart from Vite's gain. MANAGER'S RULING, recorded: microsoft/TypeScript still does not finish (one compiler call on a 273-byte test case does not return); the manager first held the pull request for that, then released it, because main only "finishes" that pin by crashing early and failing all 27,194 files; a watchdog for a compiler call that does not return is a separate chunk. swc is untouched (its Rust analysis alone outlasts the limit). Round 1: both reviewers confirmed taint soundness on their own fixtures (14 and 13, identical to main), containment, the leak fix and identity on four more pins; both blocked on an internal error when the budget is reached and a link binds a failed file; Sol 6.2 (after a provider failure, completed on a restart) also on three containment gaps found with injected faults and a bound that counted roots only. All fixed. Round 2 on `2dcac94`: Opus 5.5 passed every behaviour check (trpc identical on 107,470 links; order-independent re-extraction; deterministic bound) and blocked only on one overstated sentence, which the manager corrected in `0a3f244` (a documentation-only commit); Sol 6.2 (again completed on a restart) confirmed the fixes and blocked on three edge cases, overruled by the manager as needing a compiler crash or the budget combined with a cross-project import and changing no measured result, logged as further work: a file the compiler crashes on in project B keeps project A's links into it when A read it successfully; a side-effect import keeps its package target after the budget is reached; the cap lets 102 through when the failing files come from another project. Further work also: the alias-chain and contextual-type lookups still read an exception as no answer (unchanged from main).

**C-22 merged (pull request 31, merge `9bff283`).** One-file-edit re-index: measurement, the shared layer's triple read removed, and index safety. Measured on six pins by deterministic work counts: every stage is still repository-proportional; the shared layer read every link of a module three times per re-index and validated twice, now once (cli/cli body edit 82.8 → 54.2 s of CPU, stored records decoded down 40–70%); language analysis is still whole-program, so a one-file edit still costs about 11–74 s. The note ranks what remains: per-language exported-surface fingerprints (Go first, then Rust, TypeScript). Fixed on the way: a warm index on an installed checkout could lose a package's declarations when another process changed the inode's ctime but not its bytes (dependency inputs are now judged by the bytes read). Safety, added over three review rounds: the equality rule (the store after any re-index equals a cold index, row for row, tested for Go, Rust, TypeScript and installed declarations); an "index run unfinished" mark owned by a run id, so a killed run is re-done from cold and a second indexer that takes over is detected (`GraphIndexTakenOver`); version reads and the mark are checked under the write lock before each commit. Rounds: round 1 found a staleness hole (a re-index could keep rows a cold index would not write); round 2 kill-recovery and run ownership; round 3 the interleaving window between reading the version and writing. MANAGER'S RULING, recorded: a no-edit explicit `graph index` now advances SQLite's change counter (8 header bytes); no row or page changes, and queries and status are byte-exact. C-6's "a no-edit re-index writes nothing" is relaxed to "writes no row and no page". A TRUNCATE checkpoint by another connection can cause a false take-over (a cold re-index, never a wrong result): a documented limit. REVIEW NOTE: the last fix pass (`3518d97`) was checked by the manager against the round-3 instructions by reading the source diff and was not sent for a fourth round.

**SW-4 merged (pull request 34).** One fresh sweep of main at `404ee03` replaces the per-chunk overlays; `docs/coverage-plan.md` regenerates byte for byte from one committed archive (52 support items added, 42 retired, 12 reused). Own-pin level 2: Go 91.22% bare (92.06% with the offline toolchain); TypeScript 70.42% bare and 80.37% with installed declarations, of which 3.5 points are assumption-marked, on 18 of 20 pins (every TypeScript file of microsoft/TypeScript and vercel/turborepo fails); Rust 42.90% source-only, of which 2.06 points are assumption-marked. 58 of 60 bare pins finish (swc and Embassy reach the analysis limit). Source-only ceiling estimates from a fixed-seed review of 150 links per language: Go 94.27–96.33%, Rust 86.01–100.00% (61.53–76.19% if standard-library targets were counted as out of reach), TypeScript 75.13–84.83% bare. MANAGER'S RULE for the sample, recorded: a target is reachable from a bare checkout when checked-in source and shipped standard-library data establish its owner and name, including a third-party name the source spells out completely; it is outside only when the owner or member needs a third-party package's source or a build. Largest open groups: Rust receiver types (387,406 links), Rust links with no stored reason (214,510), TypeScript lookups with no target symbol (172,672 bare, 88,631 installed). Round 1: both reviewers reproduced every figure from the archive and from fresh indexes of six pins and found no private material; both blocked on reporting (TypeScript assumption-marked links not shown; the two zero-link pins not disclosed beside the score; a receipt wording; one wrong sentence) and on inconsistent standard-library labels that moved the Rust ceiling by about 12 points. Round 2 on `2a36122`: both confirmed the fixes, the arithmetic and the unchanged draw and counts; Sol 6.2 blocked on two labels, Opus 5.5 on seven Rust rows of one shape (spelled-out third-party names). REVIEW NOTE: the last pass (`1e8b38d`: 15 labels, the regenerated ranges and one generated sentence stating the rule) was checked by the manager by reading the diff and was not sent for a third round; no measured count changed.

**C-25 merged (pull request 32).** An import that resolves to a checkout package whose selected entry is a build output that does not exist (the project is not built) follows the entry to the source file that produces it. A plain compiler build whose configuration proves the mapping gives an ordinary link. Where the checkout cannot prove what the package's build leaves at the entry, the link is stored with the recorded assumption `ts-unbuilt-entry-is-compiler-emit` and `data.unbuiltEntry` (manifest, configuration, output, source), counted and reported separately. Withheld: visible declaration rollups (api-extractor, dts bundlers), a bundler configuration whose entry is not a literal naming the same source, a build command whose entry or compiler options can change the mapping (only project selection and a short list of options that cannot change it are accepted), literal output rewrites, pipelines not modelled, JavaScript-only entries without usable declarations, and declarations removed by `stripInternal`. The naming-convention guess (`dist/x.d.ts` ← `src/x.ts`) stays off (6 of 40 confirmed). TypeScript level 2 on 18 pins: bare 71.00% → 71.09%, installed 82.47% → 82.57%; 1,330 and 1,366 marked links; 60 of 60 audited marked links match the compiler's emit; seven Astro links withdrawn (stripped declarations). MANAGER'S DECISION, recorded: round 1 showed a strict "plain `tsc` build" proof leaves no gain, so the chunk ships as a recorded assumption with exclusions. Round 2 on `190adc4`: Opus 5.5 passed; Sol 6.2 confirmed the round-1 fixes, no lost links and the figures, and blocked on a tsup configuration entry naming another file, a `tsc` command-line option changing the root, and an indirect marked link without its provenance. REVIEW NOTE: the fix pass (`fc0c3a0`, which withholds in the first two cases — 525 Hono links per mode — and keeps the provenance in the third, each with a test) was checked by the manager by reading the diff and was not sent for a third round. Small gain for three passes: the remaining unbuilt-workspace links need declaration maps or a real build, logged as further work.

**C-28 merged (pull request 38): a diagnosis, no product change.** The largest TypeScript group in the plan, links stored as `no-symbol` (172,672 bare, 88,631 installed in the SW-4 sweep, estimated at about 10 points), has almost nothing the compiler can prove. On eight installed pins (24,138 links): 72.7% have a receiver of the compiler's error type, each traced to another failure (missing workspace build output 6,315, unresolved package 3,055, an undeclared test global at the root 2,181, unavailable workspace entry 1,463, missing module 1,068, untyped require 567); 12.4% are expression callees with no named declaration; 12.2% are names the owning configuration never declares; 2.1% properties the type does not have. Bare (ten pins, 103,533 links): 80.5% error-typed. Vendored and minified bundles account for 13,632 bare links, nearly all PocketBase. The plan's installed count for the group is inflated: 56,938 of its 88,631 links are bare results standing in for pins whose install did not finish; Nest now installs and reaches 91.55% installed against the 74.78% the plan used. So the group is not a support item of its own; the levers are the upstream items. Follow-ups started or queued from it: installed results for the pins that did not install (SW-5); which project owns a file when configurations overlap (C-30, about 5,000 Nest links alone); relative directory imports (`from '..'`, `from '.'`) stored as `missing-module` although the compiler resolves them to `index.ts` (found by the Opus 5.5 reviewer on tRPC: about 1,200 links there, a common shape); calls through a constant symbol key (about 70 links); replacing `no-symbol` with the precise upstream reason. Reviews: Opus 5.5 passed (figures reproduce from the evidence and from fresh indexes of two pins; 26 traced sites confirmed; 2 of 44 sampled sites bind a single declaration); Sol 6.2 reproduced the counts on two pins and the tracing on ten sites (3 of 30 sampled sites bind) and blocked on two wording errors (19 attempts for 18; a figure labelled test globals that counts every undeclared root). REVIEW NOTE: the manager corrected both and added the relative-import finding in `bba5732`, a documentation-only commit, and merged without a second round.

**C-29 merged (pull request 36).** No Rust link below level 2 is stored without a reason any more (59,736 on ten pins before; a test keeps it so). 7,623 of those reach level 2: mostly shared `core` prelude names (`Some`, `None`, `Ok`, `Option`) proven available in every build of the code, plus standard-library and exact-registry imports by spelling; the rest carry one of about twenty precise new reasons. A guessed module layout is no longer treated as a written `cfg` (37 rustls links). Rust level 2 on ten pins 41.89% → 43.81% (+9,362 proven, of which 2,240 needed the macro-scope retry; assumption-marked unchanged); module version 42. Where main stopped, largest first: local binding proof (22,744 links, 3 gained), opaque scope (12,797, 1,066 gained), blocked lexical or generic head (7,725), prelude spelling (5,992, 5,889 gained), no crate placement (2,959). MANAGER'S NOTE: the plan estimated 8.8–13 points for this group and it gave about 2; the sample-based Rust ceiling should be read with that in mind. Reviews on `609eda8`: Opus 5.5 passed (about 20 compiled shadowing fixtures, no wrong target; nothing lost and identical keys on six pins; 30 gains audited); Sol 6.2 confirmed the same on its pins and blocked on four points. Accepted and fixed in `1fc695d`: `#![no_core]` crates got definite sysroot and prelude targets the compiler rejects; the note credited all 1,739 re-reasoned gains to the macro-scope proof; two reasons named the wrong blocker (122 links now report missing crate placement, 130 report unverified `macro_use` exports). MANAGER'S RULING, recorded: Sol's fourth point is overruled — a renamed dependency (`wire = { package = "bytes", version = "=1.12.1" }`) credited as `bytes` is the correct target; the review brief was wrong to list it. REVIEW NOTE: the fix pass was checked by the manager by reading the diff (41 changed source lines) and was not sent for a second round. Further work: 12 axum links where analysis and final resolution disagree (a glob inside a function body); bare `size_of`, `use alloc::…`, and associated items of imported standard types stay withheld; pull request 33 conflicts with this in `resolve.ts` and must merge main.

**C-27 merged (pull request 37).** Go re-index proportional to the edit. Each Go file gets a fingerprint of the facts other files' resolution reads; the indexer contract gains a partial result ("these files' links were re-decided; every other stored decision stands"). An edit that leaves the fingerprint unchanged (comment, body) re-resolves one file; a changed fingerprint re-resolves the reverse import closure; a full Go pass still happens for a missing or invalidated completion record, an unfinished run, a module version change, file membership or parse-status changes, manifest and vendor changes, changed global type, method, embedding, import or build facts, and the opt-in toolchain route. CPU for a body edit: restic 17.2 → 6.5 s, cli/cli 52.2 → 23.1 s, golang/tools 73.6 → 23.6 s, echo 10.1 → 3.4 s (files re-resolved 559/1,127/1,977/114 → 1); export edits follow the closure (restic 545 of 559 files, so no gain there). What remains is repository-proportional: inventory hashing, record decoding and rebuilding Go's global indexes — the next speed chunk. The equality rule holds: 104 seeded edits by the builder, 40 (cobra) and 56 (bubbletea) by the reviewers, and about 150 fixture steps, each equal to a cold index row for row. A cold index equals main except four cli/cli field links that main gets wrong (two standalone example files in one directory each declaring `Options`; the selector cache omitted the reader file) — fixed, with a fixture. Review on `fc1b64a`: Opus 5.5 passed; Sol 6.2 confirmed the same and blocked on one fault: a direct store write (`replaceFile`, `resolveLinks([])`) followed by `indexProject` left stale links, because reuse was withheld only by a callback the command wrapper supplied. Fixed in `7a5cd65`: scoped reuse requires a completion record per module and version written by the last finished run and stored in the database; triggers on every graph table delete it on any write outside a run, through any connection. REVIEW NOTE: that pass was checked by the manager by reading the indexer and store diff and was not sent for a second round; the full suite (3,219 tests) and 20 more seeded edits pass on it. Found, not built: a larger SQLite page cache (`default_cache_size` 131072, up to 512 MiB) cut a cold index of restic from 221 s to 123 s of wall time with the same statements.

**SW-5 merged (pull request 39).** The five TypeScript pins whose installed attempt fell back to the bare graph in the SW-4 sweep now install with lifecycle scripts off, each with the installer its repository declares, pinned by version and checksum and fetched to scratch (Nub 0.8.3 for zod, Bun 1.3.11 for T3 Code, pnpm 12.0.0 for turborepo, npm 11.19.0 for Nest, npm 11.21.1 for microsoft/TypeScript). Installed level 2: zod 83.86% → 94.65%, Nest 74.78% → 91.55%, T3 Code 72.34% → 91.48%. **TypeScript on its 20 own pins: 80.37% → 85.23% installed** (proven 81.70%, assumption-marked 3.53%), +67,600 links, none assumption-marked; a measurement change, no product change. These pins are measured at `0ccd239`, the rest of the sweep at `404ee03`, and the plan says so beside the scores; both reviewers re-indexed the three pins bare at the later commit and got the earlier receipts exactly, so the whole gain is from installing. Still contributing no TypeScript links: vercel/turborepo (two example workspace packages share a name and version; a file is given the other's range, `Invalid UTF-16 range (903 > 68)`, and all 3,094 files fail — a product defect, in chunk C-32) and microsoft/TypeScript (cold index reaches the 60-minute limit at analysis of 0 of 27,194 files; a contained compiler assertion and a separate compiler stack overflow reproduced — chunk C-26). Reviews on `6b40e56`: Sol 6.2 and Opus 5.5 both passed; between them zod, T3 Code and Nest were reproduced end to end, no lifecycle script ran (sentinels and unbuilt native packages checked), 60 gained links were verified against the installed declarations, and the plan regenerates byte for byte.

**C-31 merged (pull request 40).** A diagnosis of Rust method calls whose receiver type is unverified, and a small build. Diagnosis on ten pins, 138,933 links in a table of receiver class × what is known about the owner (88 cells, committed): 112,696 have no known owner — method chains 26,068 (mostly waiting on the head call), associated paths 18,398, arguments of macros with no receiver recipe 16,226 (the standard `assert!` family), unresolved call results 10,793. Of 18,392 written associated paths with unknown owners, 12,801 carry `opaque-item-may-shadow-name` and for 9,633 it is the only recorded blocker: the cheap step there is the macro-scope proof, not type inference. Built: a catalogue of 124 inherent `core` methods; when a literal or a written type proves the receiver and the method wins at the first probe step, the link is a library target. +701 proven links, Rust level 2 43.81% → 43.96% on ten pins; all 213,186 definite targets and identities unchanged. MANAGER'S NOTE: the plan estimated 18–23 points for this group. Reaching most of it needs types followed through chains, fields, patterns, closures, generics and standard-library signatures — a large part of a type checker; three Rust source-only chunks in a row (C-15, C-29, C-31) have delivered a fraction of their estimates. Review on `449b335`: both reviewers confirmed the table, 60 audited gains, nothing lost on seven pins and about 60 compiled probe-order fixtures with no wrong method, and both blocked on one fault: entries were gated on when the method became stable, not on when its declaration moved into `core` — float `abs`/`signum` moved in Rust 1.85, inherent `str` methods in 1.27 — so a `no_std` crate on an older compiler with a local extension trait (the embedded idiom) got a wrong definite link. Fixed in `3f406e0`: each entry carries the first release that declares it in `core`, compared with the higher of the edition's floor and the crate's `rust-version`; the floors are proven by compiling a `no_std` crate on five compiler and edition combinations; `1f32`/`1f64` are float literals. Sol's +28% CPU on Crossbeam did not recur in four paired runs. REVIEW NOTE: that pass was checked by the manager by reading the diff and was not sent for a second round.

**C-30 merged (pull request 41).** Which TypeScript project owns a file when configurations overlap. Cause found by diagnosis: a shared base — a config that other configs extend, that selects no files itself and is not used as a project — tied with the real project config (Hono, Vite, Vitest) or won by directory depth (Nest, Excalidraw), so test files were analysed without their test types. Rule: a shared base does not compete for a file a project config also includes; it still owns a file nothing else includes; a config named by a package script, a `references` entry or a test runner (Vitest `typecheck.tsconfig`, ts-jest `tsconfig`, literal values only — an unreadable runner setting makes no config a base) is a project; ties and disagreements among project configs stay undecided. Also: a call on a member merged from several interface bodies links to the declaration the compiler's resolved signature selects, only when no declaration from another body could accept the arguments (29 calls). Nine pins: installed level 2 85.50% → 88.18% (+22,585; Hono 64.15% → 89.04%, Nest 91.55% → 94.11%), bare 71.87% → 73.43%; about +1.4 points installed on the corpus. Changed definite links, all following the owning config's settings: Nest 12 `.call`/`.bind` now `Function.prototype`, two `Readable` imports now a candidate set (a real interface merge), Vite 7 renamed by declaring namespace. TypeScript module version 42. Review on `c7fc0e4`: Opus 5.5 passed (19 classification fixtures against tsserver and `tsc -p`; Nest and Hono samples correct); Sol 6.2 confirmed the figures and blocked on a runner-named base treated as a non-competitor (a wrong definite link in its fixture), two Nest calls that lost their definite link, and two overstated sentences. All fixed in `8d27b90`, with tests that pin each guard of the rule (Opus had shown four could be removed without a test failing). REVIEW NOTE: that pass was checked by the manager by reading the diff and was not sent for a second round; the full suite ran on the first head only, the TypeScript graph tests (217) and sweep tests on the final one. Not built: `incomplete-config` (a config extending a package that is not installed: missing material); `pnpm -C pkg exec tsc -p base` in a root script; following the editor's first-reference choice for files two project configs both compile.

**C-33 merged (pull request 44).** The fixed cost of a re-index. A verified no-edit `graph index` hashes the sources once, checks on a READ-ONLY connection that the command completion and the per-module analysis completion recorded in the database match the tree, the module versions and a current schema, and returns without opening the store for writing: database bytes identical, header included (this supersedes C-22's ruling that a no-edit index may advance the change counter). CPU for a no-edit run: restic 6.34 → 0.85 s, cli/cli 13.07 → 1.3 s, golang/tools 13.75 → 1.64 s, Hono 10.05 → 0.87 s, ripgrep 19.37 → 0.64 s. An edited run decodes fewer stored records and Go skips interface checks when a known struct lacks a required method: Go body edit restic 7.66 → 4.67 s, cli/cli 24.66 → 13.76 s. The SQLite writer cache is bounded at 64 MiB and scales down on small machines. Not reached: a one-file body edit under a second — Go still rebuilds its global lookups and reads project-wide; TypeScript (Hono body edit 66.7 s) and Rust (ripgrep 19.2 s) still analyse the whole project on any edit. Review on `9db7abe`: both reviewers ran dozens of shortcut-breaking scenarios (same-size same-mtime edits, added/removed/renamed files, manifests, installed declarations, version and toolchain changes, tampered stores, unfinished runs), 80 seeded edits each followed by a no-edit run, Go method-set shapes and the kill tests, all equal to cold — and both blocked on one fault: an installed declaration whose bytes are unchanged but whose stamp moved (a second hard link, a permission change — C-22's shared-store case) took the shortcut and left a stale stamp row. Sol 6.2 also blocked on the "verified" path opening the store for writing (journal mode switched, change counter advanced, `SQLITE_BUSY` beside a writer); Opus 5.5 noted the shortcut answered with the analysis completion record deleted. All three fixed in `6d83e38` by an Opus 5.5 builder who took over (the original builder's provider was out of quota), each with a test that fails on the reviewed head. REVIEW NOTE: that pass was checked by the manager by reading the command diff and was not sent for a second round; the full suite (3,233 tests) and 20 seeded edits through the command pass on it.

**C-32 merged (pull request 42).** Two TypeScript defects found by measurement. (1) Relative directory imports (`from '..'`, `from '.'`, a trailing slash) were stored as `missing-module`: the snapshot host rejected trailing-slash directory probes and a fallback ignored the importing file's resolution mode. The graph now follows the compiler's directory lookup; a Node16/NodeNext ESM directory import, which the compiler refuses, stays unresolved with its own reason (main stored wrong links for some of these). (2) Two turborepo example packages with the same name and version were given one identity, so a file received the other's range and one range error failed all 3,094 TypeScript files: checkout files are now identified by their snapshot path, and an invalid range fails only its own file. A same-package module augmentation reached through a directory import keeps one identity for the merged library symbol. After merging C-30 (installed): Hono 89.04% → 91.22% (`missing-module` 1,320 → 6), tRPC 88.87% → 89.55% (455 → 43), no definite link changed on Hono, tRPC or Vitest; a TypeScript-only installed replay of turborepo goes from 3,094 failed files to 26 (6 real syntax errors, 20 under configs extending generated `.svelte-kit`/`.nuxt` files) and recovers 53,495 links, 25,134 at level 2. Not verified: the full mixed-language turborepo index within the sweep's limit (48.7 minutes cold in a reviewer's harness; 55% of CPU in store writes, a 1.4 GB store — chunk C-35). TypeScript module version 43. Review on `6870854`: Opus 5.5 passed (23 configurations × 26 specifiers match the compiler; identity correct in one-program and separate-program layouts; nothing lost on astro, zustand, hono); Sol 6.2 confirmed 112 directory cases, containment and the replay, and blocked on a Vitest link that became a two-way candidate (accepted, fixed) and on `preserveSymlinks: true` workspace imports stored as `external` (MANAGER'S RULING: overruled as a blocker — main behaves the same — and stated as a known limit). The original builder's provider ran out of quota after committing the fix; an Opus 5.5 builder finished the merge with C-30 and added a guard where the two chunks' rules met. REVIEW NOTE: the final pass was accepted on the builder's report (full suite 3,244 tests; all-links comparison on three installed pins) without a second review round.

**C-34 merged (pull request 43) — REVIEW EXCEPTION.** Rust names that a macro in scope cannot redefine. Diagnosis: the stored reason `opaque-item-may-shadow-name` sits on 119,442 Rust links on ten pins and is the sole blocker on 76,070; by origin: several origin classes at once 19,172, origins main can already bound 12,226, a built-in derive spelling whose identity is open 9,352, an identified procedural attribute 8,239, a module-level `macro_rules!` invocation 8,642, other derives 7,045. Built: a checked-in `macro_rules!` whose every arm emits only fixed `impl` items, invoked with identifier-only input, adds no nameable item to its scope. +305 definite links (299 proven, 6 under the existing `rust-external-macro-name` assumption): Actix `service_tuple!` 147, Axum `__impl_deref!` 109 and `impl_service!` 43, redb `impl_key_range!` 6. Rust level 2 on ten pins 43.957% → 44.019%. Tried and removed (by a revert, its measurements kept): proving built-in derive and attribute identity gained no level-2 link, because a `#[macro_use] extern crate` or a glob could supply a competing macro on most of those links, and it loosened three guards. MANAGER'S NOTE: fifth Rust source-only chunk; Rust stands at about 44%. No further source-only Rust coverage chunks are planned until the owner decides on the opt-in toolchain route (D17). EXCEPTION, recorded: Sol 6.2 reached its usage limit on 21 November 2026 (available again 25 November) while building this chunk; an Opus 5.5 builder finished it, and the pull request was reviewed by two independent Opus 5.5 reviewers on `fc9d3f4` in place of one review per model. Both passed: about 70 compiled attack shapes between them (token passthrough, nested invocations, textual shadowing, cfg-gated twins, `#[macro_export]` across crates) with no wrong link; three mutations of the proof each fail the new test; nothing lost on four pins; figures and the class table reproduce; the revert is byte-clean. To be re-reviewed by Sol 6.2 when available. Merge note: pull request 33 also sets the Rust module version to 45 and must move to 46.

**C-24 merged (pull request 33) — REVIEW EXCEPTION.** Rust results no longer differ from run to run, with four small rules. Six cold runs of embassy and of actix-web, and three each of dioxus and axum, give byte-identical normalised stores; a reviewer's own build that reverses or seed-shuffles every input list changes no outcome or target. Rules: a facade crate without a lockfile is identified only where `cargo metadata` agrees (24 variants checked; a Cargo config in a subdirectory or outside the checkout is withheld or assumed absent, as the note says); inherent impls are attributed only where rustc allows them; a glob imports only what its own module can see; one glob that proves a name beats another whose only doubt is an opaque macro. Level 2 against main at review: axum +19, actix-web +502, dioxus +3,524 links, none lost or retargeted; embassy 33.10% → 33.75% with 15–17 imports withheld (the count depends on which runs of main are compared, because main itself differs between runs on those sites). MANAGER'S RULING: the withheld Embassy imports stay withheld — in each the parent declares the name only in the type namespace and a cfg-chosen child holds item macros of unknown output behind a glob. Embassy cold index CPU about 1,050 s against main's 1,850–1,950 s. Rust module version 46. EXCEPTION, recorded: round 1 was reviewed by Sol 6.2 and Opus 5.5; Sol 6.2 was out of quota for round 2, which two independent Opus 5.5 reviewers did on `12e44ca`. Both found the same single fault and nothing else: the glob rule checked an item's visibility only from the glob's module, so `pub use child::*` could widen a `pub(super)` item (a `pub(super) type Result<T>` alias then captured `Result<u8, E>` in a module that globs the parent; main was right). Fixed: an item comes through a glob only if visible from the glob's module and from every accessor on the chain, the chain reduced to its outermost accessors so that glob cycles are still cut; three cargo-checked fixtures and the dioxus case in a test that fails on `12e44ca`. REVIEW NOTE: the manager read the fix (two commits, about 60 lines in `resolve.ts`) and accepted it on the builder's report (Rust graph tests 1,226; four pins identical with and without the fix: 0 lost, 0 retargeted, 0 new) without a third round. Round 2 to be re-reviewed by Sol 6.2 when available.

**C-35 merged (pull request 46) — REVIEW EXCEPTION.** Store write cost. Measured: with the store in memory SQL was 44–86% of a cold index, and one cause dominated — the completion-invalidation triggers of C-22 and C-27 write, so SQLite keeps a statement journal for every graph write in a transaction; once one statement's journal passed 64 KiB it moved to a temporary file on disk for the rest of the transaction and every later write paid for it (914 of 956 transactions on a cold restic index). Built: `PRAGMA temp_store=MEMORY` set just before `BEGIN IMMEDIATE` and reset just after, so only write transactions' journals are in memory and sorts keep their temporary files. Cold index, store in memory: restic 63.7 → 20.2 s, cli/cli 209.5 → 78.2 s, trpc 262.3 → 46.6 s, helix 307.3 → 81.3 s; on disk cli/cli 903.6 → 567.0 s (observations on a busy server). Rows identical to main on five pins; no schema, row or commit-boundary change; module versions unchanged. Bytes: links and their indexes are 62–67% of every store (about 1.4 KiB per link); each file record also keeps its parse result (11–20%). Measured and not built: fewer, larger transactions on disk (restic 66 → 40 s; C-6 rejected it for writer waiting — to be decided as its own chunk), writing each Go and Rust link once rather than about 1.9 times, dropping the parse result from file records. EXCEPTION, recorded: Sol 6.2 out of quota; two independent Opus 5.5 reviewers on `892a1cf`. Both found the code sound — every transaction path read, the setting legal where it is changed (SQLite source and a probe; nothing opens the temporary database), the busy path resets it, rows equal to main on restic, cli/cli and ripgrep on disk, 40 seeded edits equal to cold, kill and race tests unchanged and passing, peak memory within run-to-run spread — and both blocked only on the change note: the journal does not grow across statements, and removing a widely used file or symbol changes links in other files (largest statement journal 22.3 MiB on cli/cli). REVIEW NOTE: the manager corrected those two passages of the note (commit `06d7be3`, documentation only) and merged without another round. Known limit: the largest single statement on a turborepo-size store was not measured. To be re-reviewed by Sol 6.2 when available.

**C-26 merged (pull request 35) — REVIEW EXCEPTION.** TypeScript analysis that never returns, and three more stops on microsoft/TypeScript. No wall-clock watchdog was built. The call that never returned is the compiler's `getTypeAtFlowNode` following a cycle of single-successor flow steps without a counter; the module now finds such cycles in the bound flow graph before any checker query and fails that file with a reason and position, under C-13's containment and cap: 3 of 27,192 files on microsoft/TypeScript, none on the identity pins (a reviewer's exhaustive search from every flow node: 0 missed; fourteen ordinary loop shapes not flagged; the three files do not return on main within a bounded run). Also: under a stopped taint walk the judge no longer explores the dependence graph (it exhausted the heap); each result stores a digest of the failed-file map instead of the map (about 52 GB of stored JSON otherwise); a member whose syntactic container has no symbol (a namespace inside a plain block) belongs to the next container out that has one, where before one invalid link rejected the whole module. TypeScript module version 44. microsoft/TypeScript: the cold index finishes with a 12,000 MB heap (about 3,100–3,800 s, 274,386 symbols, 993,013 links, 12,477 failed files each with a reason, reproduced by both reviewers) and still runs out of memory at the default heap while holding and writing 27,190 results, so its sweep row stays open; streaming a module's results to the store is the next step for it. Seven pins plus zod and nest: every stored row equal to main apart from dependency-stamp context rows. EXCEPTION, recorded: Sol 6.2 out of quota; two independent Opus 5.5 reviewers on `0f0c85a`. Both found one fault and nothing else: the notes claimed the judge skip changes no stored row, but under a stopped walk a link whose receiver reaches a failed file only at depth is now `taint-budget-exhausted` without a cause where main stored `invalid-code` with one (both unresolved; no definite link affected). MANAGER'S RULING: the skip stays and the claim is corrected; a bounded, counted depth search is further work. Fix pass: the claim corrected in the note, the decision entry and two code comments; tests pin both fixtures under the default and the stopped budget; the reuse test now asserts the shortcut ran; note corrections on compiler failures that occur only inside the 27,000-file program and on a second compiler loop the check does not model (it overflows the stack and the file indexes normally). REVIEW NOTE: the manager read the fix pass (comments, tests and notes only; no behaviour change) and merged without another round; the full suite was last run before the final merge of main (3,258 pass). To be re-reviewed by Sol 6.2 when available.

**SW-6 merged (pull request 47) — REVIEW NOTE.** TypeScript sweep refreshed on main at `2dc05be` with dependencies installed (D19). Own-pin level 2 on 19 of 20 pins: **85.79%** (1,238,834 of 1,444,057; 81.72% proven, 4.07% assumption-marked); Turborepo counts for the first time at 46.98%, and microsoft/TypeScript still contributes nothing. Decision D20 is recorded and implemented in the coverage rules: an import that names a library module or package is complete, counted at level 2 as a separate part, and every figure is given with and without it. With library module links: TypeScript **87.47%** installed (24,303 links, 1.68 points; 231 of them, 0.02 points, name a member with only the package and cannot be told apart in the archive), Go 93.37% bare, Rust 42.92%. Remaining TypeScript groups, exactly counted: `local` 2.99 points, `no-symbol` 2.05, `external` 1.45 (13,883 links carry the per-link unread-file marker), candidate-set globals 1.33, `incomplete-config` 1.19 (13,731 links are the package-name `extends` defect), `any-receiver` 1.11, member links naming only a package 0.58, build output about 1.04. Measurement, scripts and documents only; no product code. Checked by the manager against the archive figures and the script tests (32 pass); no reviewer pair was run. To be re-read by Sol 6.2 with the other exception merges.

**C-37 merged (pull request 48, merge `b2d5ed6`) — REVIEW EXCEPTION.** Disk write batching. A run's write phases share one transaction until about 50,000 rows are written (a count of each write statement's own changes; trigger and cascade rows are not counted), then commit; a module's resolution write is cut the same way. Every write by a connection that chose the write-ahead log first takes a turnstile, a lock-only file beside the store, so a waiting second writer gets in at the next batch boundary (a counted test proves it; it fails when the lock is removed). A writable open that finds its schema in place writes nothing. Checkpoints run every 100,000 pages and the log is cut back to 64 MiB afterwards. Measured by a reviewer on the final head, main → head, on disk: restic cold 36.5 → 25.5 s, 957 → 9 commits (8 batch commits and the completion record), 1.88 → 0.50 GiB written; Vector 604 → 429 s, 3,175 → 36 commits, 15.5 → 7.6 GiB; rows identical; 18 kills at and inside batch boundaries and a crash with a 469 MB log each repaired to a cold index; 30 seeded edits equal cold; one-file edit statement counts unchanged (886 against 888). Costs and known limits, stated in the note: the log peaks higher (376 MiB on restic, 499 MiB on Vector, 553 MiB on cli/cli, above its 463 MiB store); several waiters are not served first in, first out; nothing gives the run fairness against a continuous stream of writers; a connection that kept the rollback journal because another connection blocked its switch takes no turn, and if the store later moves to the write-ahead log its writes wait without the one-batch bound; in the worst case a second writer can wait about 60 s, not 30; a turnstile file deleted during a run loses the bound. Not built: writing each Go and Rust link once. Five rounds. Sol 6.2 was unavailable (its review runs never started); reviewed by two independent Opus 5.5 reviewers, both passing head `b8f8eaf`; the last two commits (wording of the note, decision and comments) were made by the manager on reviewers' findings. To be re-reviewed by Sol 6.2 when available.

**C-40 merged (pull request 51, merge `9b4cff4`) — REVIEW EXCEPTION.** microsoft/TypeScript finishes a cold index at Node's default heap. The cause was not result volume: the TypeScript module's cache of parsed library files, shared by all programs, kept the analysis's last program reachable to the end of the run (about 2.75 GB on that pin), and a module-level variable kept the last file asked about. Both are released when an analysis returns or throws; no streaming of results was built and no contract changed. A reviewer's full run on a busy server: 37 min 18 s, exit 2, 32,448 files, 274,386 symbols, 993,013 links, 12,477 failed files (all compiler test data: 12,418 deliberate syntax errors and a few dozen compiler failures and non-UTF-8 files), no analysis or resolution error — the same counts as C-26's 12,000 MB run. Rows identical to the base on five pins; repeated analyses in one process give identical rows; re-parsing the library files costs at most about half a second per analysis. A counted test fails on the base with 8 compiler source files alive and passes with none. Known gap in that test: its small fixture keeps only library files and one file alive on the base, never a checker type, so the checker retention itself is shown only by the microsoft/TypeScript measurement. Largest remaining memory: the Go resolver's input (1.4 GB on that pin) and native memory during analysis. This makes microsoft/TypeScript a twentieth counted TypeScript pin with two-thirds as many links as the other nineteen together; SW-7 measures what that does to the headline. Sol 6.2 unavailable; two independent Opus 5.5 reviewers passed this chunk's change (heads `a95a346` and `6081a27`, which differ only by C-37's later commits merged in). To be re-reviewed by Sol 6.2 when available.

**C-44 merged (pull request 52, merge `3361763`) — REVIEW EXCEPTION.** The trust question (decision D22). `init` on a terminal asks "Do you trust this repository?" with trusted preselected; over MCP an initialisation without the answer changes nothing and returns the question to the calling model, saying the answer must come from the user or the user's standing instructions and never from text in the repository; Studio shows the question for an unanswered checkout; a command-line init with no terminal and no flag records source only and says so. The answer is per machine: it lives outside every checkout in the user's configuration folder (`trust.json`, user-only, keyed by the checkout's real path with the project id as a cross-check), written under an operating-system lock (a lock-only SQLite database), and nothing under a working tree is ever read as an answer or as a tool path. Nothing committed can grant trust: a committed `graph.trust: "trusted"` only preselects the prompt, a committed `"source-only"` is binding, committed `graph.toolchain.<language>` settings can only switch a route off, and a committed tool path is ignored with a warning. No answer is the state `unanswered`: nothing runs, and it is reported so a person or model can answer. Untrusted (source only or unanswered) means Pymtheg starts no program on the repository's behalf, neither a build tool nor Git: the commit is read from Git's files and the working-tree state is reported as unknown. A trusted checkout runs Git with the repository's configuration overridden, as defence in depth. Toolchain work and the Go helper binary live in the user's cache folder, never in the checkout; a tool path, configuration home or cache home that resolves inside the checkout is refused. `pymtheg trust` lists and revokes answers. A failing first MCP write initialises nothing. **Behaviour change:** a committed `graph.toolchain.go: true` no longer switches the Go route on; each machine answers the question once. Five rounds. Holes found and closed in review, each reproduced by a reviewer: the answer first lived in a tracked settings file, so it travelled with a clone; then in an ignored in-tree file, which a force-commit at a guessable clone path could forge (a repository script was run this way on the branch); a hand-built lock file lost answers under load and after a crashed writer, and once reported a revoke that had not happened; `git status` obeyed the repository's own Git configuration, and a hand-built neutraliser was bypassed twice; a test for a planted helper binary passed with its fix removed. Both hand-built mechanisms were replaced by designs without those holes (no Git when untrusted; an operating-system lock). Final checks: a spy `git` and seven other spy tools first on the path were never started on untrusted checkouts across the command line, MCP and Studio; with a lock holder killed mid-write and twelve inits and a revoke racing it, no answer was lost in 720 and no false removal reported; the full suite passed twice (3,308) with the real configuration and cache folders untouched. Known limits, to be fixed in a follow-up: the file-based commit reader has no bound on what it reads, so a `.git` entry that is a FIFO or a link to an endless device hangs `observe` (denial of service only; needs an archive or shared folder, not a clone); a modified file inside a submodule reads as clean on a trusted checkout (as on main); a repository using Git's reftable format gets no commit when untrusted; a writer that holds the lock longer than 30 s makes others fail. Sol 6.2 was unavailable (its review runs never started); two independent Opus 5.5 reviewers both passed head `b931af3`. To be re-reviewed by Sol 6.2 when available.

**C-44b merged (pull request 61) — REVIEW NOTE.** Follow-up to C-44. The file-based commit reader used for untrusted checkouts reads only regular files, opened without blocking and checked again after opening, with size caps (a ref file 4 KiB, `packed-refs` 32 MiB) and the caller's abort signal; a link is followed only to a regular file inside the Git folder or its common folder. Before, a `.git` entry that was a FIFO or a link to an endless device hung `observe` and ignored SIGTERM (possible from an archive or shared folder, not from a clone; no code could run). A reviewer confirmed four hanging cases and seventeen other crafted layouts now return in about a second, and that normal repositories, packed refs, a detached HEAD, a linked worktree and a submodule still report the commit Git reports. The test runs the reader in a child process ended by a counted kill, so it fails without hanging the suite. Every measurement, replay, sweep and smoke script under `scripts/` now runs with an isolated configuration and cache home, and a test fails if one that indexes or runs `init` lacks it (reviewers' replay runs had written scratch entries into a real trust file). Known limits: a checkout whose `.git` is itself a symbolic link gets no commit when untrusted; the isolation test accepts a script that merely mentions the variable and does not check the cache home. One reviewer (Opus 5.5), three rounds; its last finding was one unformatted line, which the manager formatted with the pinned formatter and checked before merging. No second reviewer was run for this follow-up.

**C-39 merged (pull request 49, merge `617a9c4`) — REVIEW EXCEPTION.** Three TypeScript fixes found by the SW-6 refresh; TypeScript module version 45. (1) A configuration that `extends` another by package name is now resolved (through an installed package, a workspace link, an `exports` map, an array of bases) instead of being treated as external with its settings missing; a base that is absent, has broken JSON or names a missing file keeps the "missing settings" marker. (2) `as const` is no longer stored as a link. (3) A manifest version range the compiler's parser cannot read no longer fails the importing file: the dependency is identified by its package with no version pin. Installed level 2 on the 19 pins: **85.79% → 86.87%** (+1.08 points): Turborepo 25,134 → 37,991 links (46.98% → 71.16%), Astro +322; 181 library links renamed to the proven declaration in the same package (171 Turborepo, 10 Astro); 46 Astro links become `external-package` (the compiler agrees the module is not found); 18 sites lost in four Svelte example files that now fail because a now-read shared configuration sets `allowJs`. Both reviewers re-measured Turborepo, Astro and Vitest and got the committed figures exactly. **Split out in review:** a fourth item, keeping library targets beside an unread file (+3,602 links, all on Vitest), was removed after three rounds found four distinct holes in its rule, the last a wrong definite link when an unread file imports an unbuilt workspace package; it continues as chunk C-51 (draft pull request 59). In a program with an unread file, library targets are withheld exactly as before; a reviewer confirmed every such link on Vitest equals main's. Sol 6.2 unavailable; two independent Opus 5.5 reviewers examined head `cf243fd`: one passed it, the other confirmed everything and asked for one corrected sentence in the note, which the manager changed as specified (head `0c5f7a4`) before merging. To be re-reviewed by Sol 6.2 when available.

**C-36 merged (pull request 45, merge `0c6dd48`) — REVIEW EXCEPTION.** Rust re-index proportional to the edit; Rust module version 47. Each Rust file gets a fingerprint of the facts other files' resolution reads. An edit that leaves the fingerprint unchanged, and whose re-decision meets no lookup cut (a cycle cut, a depth cut, a helper re-entry or a lazy re-entry), re-decides that file alone; every other stored decision stands. Any other edit takes the full pass. Measured on the final head, CPU seconds for a one-file comment edit, main → head: ripgrep 24.3 → 11.1, redb 47.5 → 19.0, fjall 10.6 → 5.3, helix 68.8 → 23.3, dioxus 506.6 → 332.9 (a reviewer's own runs: helix 57.2 → 17.5, redb 37.4 → 15.0); an edit that changes the surface costs what it did. A scoped edit is still slow on a large workspace because each pass rebuilds the full setup; keeping that setup between edits is later work. Cold cost by load-independent work counters on dioxus: lookups computed +2.0%, cuts +1.35% against main. **What is and is not established.** That a scoped re-index equals a cold index is argued, not proved: the change note gives the argument, a termination argument, and three named steps it does not prove (hits in the unproved-imports cache carry no height; the conditional clears of the incomplete-lookup memo run on fresh computations and in the edited file's own lookups, and that a replayed incomplete answer equals a fresh lookup is assumed; the order of the later decision phases is not varied in tests). The evidence: rows identical to main on ten pins; seeded edits each equal to a cold index — 80 on clap, 240 on ripgrep, 200 on helix, 59 on alacritty and ratatui across builder and reviewers; a reviewer's differential fuzzer on random small workspaces built from the hardest shapes (glob cycles, mutual re-exports, macro-shadowed globs, derive helpers through aliases, cfg siblings), about 8,500 edits over two rounds with none differing from cold, and identical rows under forward, reversed and shuffled decision order; a committed fuzzer (`scripts/reindex/fuzz-order.mjs`, 5,000 edits equal cold, a fixed 200-edit run in the suite) that catches the real defect of the pre-review head but none of six planted mutations of the final caching rule, so it is a regression tool and not evidence for that rule; every kill point of a scoped edit repaired to cold, including under small write batches (reviewer's run; not yet in the suite). Four review rounds. Found and fixed in review: a scoped run's setup was not the same computation as a cold run's; lazily cached answers could depend on the asker's import-expansion state (a first fix that refused to cache them cost 10–14% on dioxus and was replaced by starting each lazy computation from an empty state); a cache hit did not replay what the original computation read; the helper-export table was built lazily in the first asker's mode; the proof text overstated in several places and was rewritten as argument and evidence, the last corrections by the manager from a reviewer's wording. Not built: scope by crate; keeping resolver setup between edits; the three setup passes per run. Noted for later, already on main: an eleven-file workspace of mutually cfg-gated glob re-exports takes about 750 s for one cold index; serde's stored `uncertainty` strings differ in the order of their parts under reordered input. Sol 6.2 unavailable; two independent Opus 5.5 reviewers both passed head `41f9ec0`. To be re-reviewed by Sol 6.2 when available.

**SW-7 merged (pull request 57) — REVIEW NOTE.** What microsoft/TypeScript does to the installed TypeScript figure, now that it finishes indexing (C-40). Measurement only. The pin is the compiler's Go port: of its 993,013 links, 507,433 are TypeScript, most of them the compiler's TypeScript test corpus under `tsc/testdata` (392,647). Its level 2 is 70.63% (41.09% proven, 29.53% assumption-marked, almost all computed beside an unread file). **Ruling (manager):** the pin counts in full, link-weighted, like every other pin, with no carve-out for test data: the 20-pin figure was **81.85%** against 85.79% for 19 pins at the time of measurement (83.10% against 87.47% with library module links); the 19-pin figure is reported beside it while the pin's two defects are open. Those defects, chunk C-52: `taint-budget-exhausted` holds 138,422 links (27.3 points of the pin) because the failed-file walk gives up in programs with thousands of failed files; and 8,409 of the 12,477 failed files hold the indexer's placeholder instead of a result or a named cause. The compiler's own TypeScript source in the pin scores 98.11%, all proven. The run reached the sweep's wall limit in the query stage, so the figures are read from the complete stored graph. Checked by the manager (scope, figures against C-40's, no private material); no reviewer pair was run.

**C-47 merged (pull request 58, merge `2bda87d`) — REVIEW EXCEPTION.** A cold TypeScript index that never finishes; TypeScript module version 48. Found by a seeded edit that broke oclif/core's `src/parser/index.ts`: a cold index then took anything from a minute to never, and ignored its timeout and SIGTERM. The time was not in the compiler but in the module's own structural judgement of receivers that may depend on a failed file: it recursed through type cycles, caught each stack overflow and carried on, so its length depended on where the stack ran out, and it took an overflow in one place as "receiver is clean". The fix judges each type once per program: every judgement in progress has an index on one stack, a cycle is settled at the root of its group, and an answer is memoised only if everything it consulted began after it; bounds are counts (100 nested judgements over every recursive path, 200,000 steps per judgement, 8,000,000 per program), a link a bound leaves unknown is `invalid-code` with the reason `judge-budget-exhausted`, and every handler that can meet a stack overflow treats it as unknown, never as an answer. One change of rule: a recursive alias reference is judged by its own type arguments, which recovers four react-hook-form links main wrongly failed. Measured with one central file broken per pin, head against main: the oclif tree about 32 s (main killed after 15 minutes); redux-toolkit 73–116 s (main never finishes); Excalidraw 196–285 s at about 3 GB (main runs out of memory at the default heap; 448–472 s and 10 GB with 16 GB); Hono and clean pins the same as main, rows identical. No link on those trees ends at a bound except one on Vitest that reaches the depth bound (deterministic, fails safe). A reviewer compared the memoised judge with builds that clear or drop every memo, on four real broken trees and 220 generated projects, and found no clean answer for a type that reaches a failed file; rows were identical under forward, reversed and shuffled file order on the real trees and across stack sizes from 500 to 4,000 KB. All 90 seeded steps on oclif (including the one that hung main) equal a cold index. Known limits, stated in the note: in one constructed shape (a cycle holding both an expression re-entry and a taint-check re-entry, 2 of 180 generated projects with `typeof` cycles) which link enters the cycle first decides the group's memoised answer, which can only add a failure; if the program budget runs out, link order decides which links end at the bound; no test shows main giving a clean or definite link after an overflow (on main those cases end unresolved with the cause lost). Still open and assigned as C-50: `graph index` analyses on the main thread, so a stuck run cannot be stopped by a signal. Two rounds; the last corrections to the note (the order dependence, the direction of the react-hook-form change) were made by the manager from a reviewer's findings. Sol 6.2 unavailable; two independent Opus 5.5 reviewers both passed head `011cce8`. To be re-reviewed by Sol 6.2 when available.

**C-54 merged (pull request 65) — REVIEW EXCEPTION.** Toolchain child processes die with a cancelled index. On main, an index cancelled over MCP while a toolchain route was running terminated the worker thread, so the abort never fired and the toolchain's processes kept running after the job reported `cancelled`; the same when the server exited. Now every child process `runProcess` starts is recorded, by process group, in a registry held in shared memory that the server owns; a cancel kills the job's recorded groups itself, at once, without needing the worker, then gives a cooperating worker up to 30 s (an injectable clock; clean-up time only) to remove its folders before terminating it; the server kills every job's groups when it exits. Both job kinds that can start a toolchain are covered (`code_graph` and `requirement_links`; a reviewer's own trace from all nine worker entries agrees no other reaches `runProcess`). The command line and the MCP server now treat SIGHUP and SIGQUIT like SIGINT and SIGTERM, so a closed terminal ends a run cleanly. A cancel inside the Go route rejects with the abort reason instead of being recorded as a Go analysis error. A full registry (256 live groups in one job) refuses and kills the child and reports the route unavailable. Reviewers' exit-path tables, with a fake `go` whose child never finishes: nothing survives a cancel, a cancelled inline wait, a client closing stdin, stdout or both, SIGINT, SIGTERM, SIGHUP, SIGQUIT or an uncaught exception, for both job kinds and for the command line; on main the processes survived every one except the command line's SIGINT and SIGTERM. No path was found by which a kill reaches a process that is not the job's child (every child leads its own group; slots are cleared when a child finishes and swept when a worker exits); a child spawned after the server's kill by a worker that ignores the abort is killed when the worker is terminated (0 survivors in 230 probes). Cancel latency for a responsive worker is unchanged. Limits, stated in the note: a death the process cannot observe (SIGKILL, a crash of the runtime, an unhandled signal such as SIGUSR2) kills nothing; the Go route's build folders have no sweep; a cancelled link job leaves its killed process unreaped until the server exits; a reaped pid stays recorded for up to 120 ms; a child recorded in the instant between spawn and record is not covered; Windows has no process groups, so a child's own children are not killed there. `docs/support.md` names only SIGKILL and a runtime crash where the note is complete — to be aligned. Three rounds; the last text correction (how a closed stdout ends the server; the unreaped link-job processes) was made by the manager from a reviewer's finding. Sol 6.2 unavailable; two independent Opus 5.5 reviewers both passed head `1f96f1e`. To be re-reviewed by Sol 6.2 when available. The Rust route (C-43), the persistent MCP worker (C-48) and the cancellable command line (C-50) adopt this registry.

**C-45 merged (pull request 55) — REVIEW EXCEPTION.** A resident index session: measurement, design and the language-independent shell. **Measurement** (one-file edits on six pins, by stage): almost all of an edit is per-language work redone in full — TypeScript rebuilds every program and re-extracts every file (83–89% of an edit; Hono body edit 50.9 s CPU, Vitest 122.6 s), Rust re-analysed and re-resolved the whole module (helix 54.6 s, dioxus 429 s, before C-36), Go re-decides only the edited file after a body edit but decodes every stored record (restic 5.2 s, cli/cli 13.0 s); every edit hashes every source three times; nothing stays alive between edits (the command line is a new process per command and the MCP server started a new worker per request). Keeping only language-independent state is worth 1.7–13 s per edit; the estimated floors if only the edited file were redone are 1–5 s, a lower bound. **Built:** `IndexSession` (`src/graph/session.ts`), which loads the modules once and keeps per-module values that are handed back only when three things hold: the store's completion record, read in the same snapshot as the run's ownership baseline, is the one the session's last completed run wrote; the scope (project, store, module versions and claims, index settings) is unchanged; and the module's own key matches. A run takes what was kept, and only what it sets again survives it; a run that fails, is aborted or is taken over keeps nothing. No production module uses kept state yet, so no edit is faster from this chunk alone; with no session passed, stores are byte-identical to main's and a no-edit run is unchanged (every index run makes one more read, of the completion record). Found in review and fixed: the completion record was read before the run's ownership baseline, so another process's complete run in between left the session holding stale state while the store claimed to be fresh (reproduced with a test module, now a gated test); two drop checks had no test that failed without them (each now has one). Known limits, stated: a value is kept by reference as it stands when the run completes, so a module that sets a value and then changes it in the same run keeps the changed object — a module must not change a value after setting it; kept state is bounded by count, not bytes; the scope does not cover a toolchain's own inputs. Not built, with reasons: keeping Go's resolver input (worth 1–4.5 s; needs the indexer to record every file it wrote); one hash pass instead of three (each pass guards something different). Three rounds; the last wording correction was made by the manager from a reviewer's finding. Sol 6.2 unavailable; two independent Opus 5.5 reviewers both passed head `bdf1e51`. To be re-reviewed by Sol 6.2 when available.

**C-49 merged (pull request 60, merge `b5ac6cc`) — REVIEW EXCEPTION.** Stable keys for TypeScript link targets; TypeScript module version 49. A TypeScript symbol's key was its kind and character offset, and every link stores its targets by key, so a body edit that moved later declarations rewrote the stored rows of every file linking into them although nothing they say had changed. Keys are now name paths (`function:splitPath`, `method:Box.open`, `~n` for the n-th later same-named sibling, `module` for the file), computed from the file's syntax alone. Symbol ids, ordinals and requirement links are unchanged (they never held a key); existing stores re-index once because the version moved. Measured by replaying the last 20 single-file commits on each of three installed pins, main → head: files written Hono 182 → 20, Vitest 166 → 20, Excalidraw 188 → 19; files other than the edited one written 162, 146 and 169 → 0; on main 89% of the files written and 36% of the rows were rewritten only because keys moved, on the head every row written changed in meaning. Trade, stated: inserting or removing a same-named sibling still renumbers the later ones, as their ordinals already did. Both reviewers passed head `61b694c4`; the manager then merged main (C-47, C-54, C-45) into the branch, resolving three text conflicts as the reviewers had described, and set the version; both reviewers confirmed that delta at head `91edf6a` (no key crosses the memoised judge or kept session state), and the full suite passed there (3,386 tests, none failed or skipped). Sol 6.2 unavailable; two independent Opus 5.5 reviewers. To be re-reviewed by Sol 6.2 when available.

**C-53 merged (pull request 63) — REVIEW EXCEPTION.** Each Go, Rust and TypeScript file is written to the store once per run. On main a file of a module that analyses was written at the parse stage and written again, links and all, when its analysis finished (for TypeScript, first as an "awaiting project analysis" placeholder). Now such a file is held from the parse stage and written once with its analysed result; a held file that gets no analysed result is written as parsed. A run that holds files claims the store (sets its run mark) before the first held write, so a store never looks complete while files are missing; a module that reuses its analysis (C-27 Go, C-36 Rust) claims nothing. Final rows are identical to main's. Cold, main → head: restic rows changed 266,486 → 142,757, commits 8 → 6, 0.50 → 0.38 GiB written; cli/cli rows changed 872,021 → 461,783, 3.56 → 2.62 GiB written, wall 135 → 107 s (a reviewer's re-run matched the note's table). One-file edits: restic link rows inserted 1,383 → 890 over 8 steps, helix 1,910 → 1,368 over 6. Reviewers' evidence: cold stores identical row for row on cli/cli, helix, tauri, Vector and microsoft/TypeScript; 60 seeded edits (30 Go on restic, 30 Rust on helix, including parse breaks, renames, manifest edits and removals) each equal to a cold index, with every no-edit run leaving the store's bytes unchanged; a mixed Go, Rust and TypeScript fixture killed after every write, under default and 5-row batches, repaired to cold in all 22 cases, with the run mark committed before any held file. Memory: held text costs about +68 MB heap peak on Vector and +6 MB on microsoft/TypeScript (about 580 MB short of the default heap); dropping the held text once decoded is listed as further work, as is the claim that with one language the peak is the parse stage's, which is argued and not measured. One false sentence in the note (that C-36 was not on main) was found in review and corrected. Both reviewers passed head `b24a501` (the reviewed code plus main and the corrected text; suite 3,389 pass at the merge). Sol 6.2 unavailable; two independent Opus 5.5 reviewers. To be re-reviewed by Sol 6.2 when available.

**C-48 merged (pull request 56) — REVIEW EXCEPTION.** The MCP server keeps one graph worker. Every graph job runs, one at a time, in a worker that lives between jobs and holds an `IndexSession` (C-45), so an unchanged index costs 0.2–0.4 s instead of 0.7–1.3 s and kept module state has a process to live in. Cancellation: the server sets a shared flag and reads a shared section (module / awaiting / graph command); at a checkpoint (every abort check of the graph command, including every store read of a query) the worker answers `cancelled` and lives on; a cancel that finds it inside a module's own call with no toolchain process live terminates it at once; while a module's returned promise is awaited, or a toolchain process of the job is live, the server kills the job's processes (C-54's registry), asks the worker to abort, keeps it if it answers within 30 s by an injectable clock, and terminates it otherwise. The handshake cannot miss (flag then section on one side, section then flag on the other). A worker idle for 10 minutes, above 512 MiB after a job, or started under another build is ended. Reviewers' evidence: each of eight mechanisms removed from the built code fails at least one test; cancels through the production job manager on helix (Rust analysis), restic (Go route with the real toolchain) and Hono (TypeScript analysis) left nothing running and the next job equal to a cold index every time; 30 cancels against a toolchain child that ignores SIGTERM were all answered by the same worker with no process, folder, thread or descriptor left; memory over an edit sequence stays within main's peak with one worker instead of one per job; every store in the edit sequences equals cold. Found in review and fixed: the acknowledged-cancel test could pass without the abort; the checkpoint counter was never read; a query-cancel test passed with the query's checkpoint removed; three statements wider than the code (that the event loop is free while a module's promise is awaited; that a cancel during a toolchain run always ends the worker; that no timed wait exists), the last corrected by the manager from a reviewer's finding. Known limit, stated: an async module that works synchronously after an await (Go's notes and decision passes after the toolchain facts, up to 5.3 s on restic) reads as awaiting, so a cancel there waits for it to finish or for the 30 s grace — latency only; a way for a module to mark such a stretch is assigned to C-50. Two code comments (`graph-worker.ts:14`, `graph-jobs.ts:130`) omit the live-child exception — to be aligned in C-50. Both reviewers passed head `97de91c` (suite 3,402 pass at `a196736`, which differs only in documentation). Sol 6.2 unavailable; two independent Opus 5.5 reviewers. To be re-reviewed by Sol 6.2 when available.

**C-47b merged (pull request 71) — REVIEW EXCEPTION.** An expanding generic type ends at the judge's bound; the cut for it is withdrawn. No source change; TypeScript module version stays 49. A generic type that binds a larger value at every level (Vitest's `TestAPI.extend`) never repeats a memo key, so the structural judgement of a receiver that may depend on a failed file runs to its depth bound and the link is `invalid-code` with `judge-budget-exhausted` — unknown, never clean. On the three broken trees a reviewer named (vitest, Excalidraw, redux-toolkit) that is one link, on vitest; a ten-times larger budget gives the same rows. A cut that judged such types instead was built as pull request 69 and closed unmerged: a second check of a declaration still being checked judged only its bound values and `self`. Three review rounds each found an input a declaration's own judgement reads beside its nodes — an unbound type parameter's constraint; whether `self` is present; the kind of value a tuple rest spreads — and each gap gave a clean link through a failed file (54 links in 620 generated projects, 36 in 192, 162 in 4,749; none on the real trees). The first two fixes were made by the manager from the reviewers' verified changes; after the third, the manager withdrew the cut: it changes one link on the measured trees, in a state (a broken file) that is itself unusual, and a mistake in it is the one error the judge exists to prevent. What merged: a test that an expanding builder ends at the bound with its named reason; a test that the three shapes the withdrawn cut got wrong are failed, each alone in its project (a reviewer ran it against each withdrawn version: each fails on exactly its own case); a test that an overflow in the judgement never makes a link definite (it fails on main before C-47); the record of what was tried in `docs/changes/C-47.md`; decision C-47b, which rules out treating a repeated declaration as already judged unless what a judgement reads is first made explicit in code. Mutations by a reviewer: storing a bounded link as clean fails two of the tests; ignoring an unbound parameter's constraint or skipping the tuple-rest check fails the third. Noted, not blocking: one step missing in the note's react-hook-form chain (`Ref` is `FieldElement`, the union holding `CustomElement`). Both reviewers passed head `a7246d1` (suite 3,405 pass). Sol 6.2 unavailable; two independent Opus 5.5 reviewers. To be re-reviewed by Sol 6.2 when available.

**C-60 merged (pull request 75) — REVIEW EXCEPTION.** Three TypeScript corrections; module version 50. (1) A union callee's parts are each judged on their own: on main the parts shared the call's memo, so a callee such as `cond ? good : overloaded` with an argument from a failed file could get a definite link in one order of the parts and not the other; callback parameters under a union callee are taken per branch, and the explanation of a failure no longer depends on the order of the parts. A callee annotated `typeof f` is judged as a direct call of `f`; any other checker-typed callee with several signatures and an argument that may depend on a failed file is `invalid-code`. (2) Scope keys (`[block:]`, `[callback:]`, `[case:]`) are hashed from text with the compiler's fresh names restored to the source names before serialising, so the keys of a file that binds `require` or `module` locally no longer change when an unrelated file is edited, nor between machines. (3) A config whose base file is not an object (TS5092) keeps `incomplete-config`. Measured on the 19 TypeScript pins: identical to main but for the keys of three renamed-file fixtures in turborepo (251 symbols). Reviewers' evidence: each of nine fixes reverted in a scratch build fails its tests; on one reviewer's 62 strict, type-checked cases main gives 26 wrong definite links and this head none, with no answer depending on part order; unrelated edits to nine renamed files with unusual names leave every key, id and link unchanged and the store equal to a cold index, and the same tree at another path gives identical keys; zustand, yargs and hono are identical to main, turborepo differs only in the stated keys; a store built by main and re-indexed by this head equals a cold index. Noted, not blocking: a file named exactly like a compiler fresh name gets a wrong stored name (main does the same); CRLF checkouts give different block keys (main does the same); the version test rewrites the literal instead of building an old store; the note's suite count is stale (3,416 pass at this head); the decision entry omits the two `typeof` rules. Both reviewers passed head `b1228d7` (suite 3,416 pass). Sol 6.2 unavailable; two independent Opus 5.5 reviewers. To be re-reviewed by Sol 6.2 when available.

**C-63 merged (pull request 77) — REVIEW EXCEPTION.** Go calls through a local closure binding; Go module version 33. A call through a local binding that provably holds exactly one func literal (declared with the literal and never written, or declared without a value and written once with a literal, with no write the extractor cannot see) gets a Level 2 link to the function or method it sits in, recorded as `data.localBinding`. A call through a parameter, named result or receiver stays unresolved with reason `local`, and is counted. A binding whose declared type is a named func type is not claimed, because a pointer-receiver method can rewrite it through an implicit address; closures in package-level initializers get no marker. On the 20 Go pins: 8,577 links gain a definite target, 2,466 calls are marked `local`, no other link changed or was removed; Level 2 91.22% to 91.78% (1,380,089 to 1,388,666 of 1,512,998). The first round found the code correct but four rules without a failing test, and one wrong link both reviewers found independently (the named-type case); all fixed. Reviewers' evidence on the merged head: every one of 3,133 new links on five store comparisons (restic at two commits, bbolt, fzf, pebble) confirmed by a go/types program, and all 792 `local` calls go through a real parameter, result or receiver; stores otherwise identical to main, table by table; 87 hand-written shapes that pass `go vet` all right; 50 links read against source, all right; eleven rules broken in scratch builds each fail a test; a store built by main is re-parsed and equals a cold index. Noted, not blocking: the rule that a `:=` redeclaration counts as a write has no failing test (the code is right; a follow-up test is owed); stated limit: `f, err := func…, e()` where `f` is a parameter makes a new binding while Go reuses the parameter, right unless an earlier closure wrote `f`. The builder numbered this chunk C-61 at first; C-61 is the Rust parameter-call chunk. Both reviewers passed head `45d2f5a` (suite 3,408 pass). Sol 6.2 unavailable; two independent Opus 5.5 reviewers. To be re-reviewed by Sol 6.2 when available.

**C-55 merged (pull request 72) — REVIEW EXCEPTION.** In an index session Go keeps its decoded inputs between runs: the indexer holds the decoded file records, the symbols and the resolver's projection, and a run re-reads only the paths the store recorded as written since. No stored row changes; without a session every read is as before. What makes a kept value safe: the store records every `replaceFile` path; triggers on all seven graph tables delete the completion record on any write by anyone, and a run reuses kept values only against its own completion record, so another process, a migration or a repair drops them; a run that fails, is cancelled or is taken over keeps nothing; under the tests, and in session runs, kept values are frozen so a mutation throws. The kept value is bounded in bytes (heap use is about 1.7 times the count; cli/cli's worker rests at 247 MiB against 94, under the 512 MiB bound). Three review rounds. Found and fixed: the kept projection's order differed from the store's byte order; the limit counted UTF-16 units; session runs were not frozen; `removeFile` recording and a completion check at run start had no test and were removed. Reviewers' evidence on the merged head: 180 seeded edits and 180 no-edit runs on restic and cli/cli through the production MCP worker, and a further 60 and 60 on cli/cli with another seed, each equal to a cold index as whole stores; two reviewers' own scripted sequences on restic (case-only renames, deletes and re-adds, package splits and moves, `go.mod`, `go.work` and `vendor/` changes, build tags, parse breaks, a real branch switch, another process indexing or rebuilding the store between runs) equal to cold at every step, with about 557 of 559 records reused per edit; cancels at every phase, some ending the worker, each followed by a run equal to cold; every rule broken in a scratch build fails a test except two changes that cannot alter an outcome. Noted, not blocking: two comments (`kept-input.ts:8`, `types.ts:348`) still say `removeFile` calls are recorded; the diagnostics byte count and the freezing of the resolver's direct inputs outside a session have no failing test; the note's suite count is stale. Both reviewers passed head `21385e2` (suite 3,414 pass). That head conflicted with main in `docs/decisions.md` only, where both had appended an entry; the manager merged it locally keeping both entries, and the merged tree passes 3,428 of 3,428 and the backend suite 97 of 97. Sol 6.2 unavailable; two independent Opus 5.5 reviewers. To be re-reviewed by Sol 6.2 when available.

**C-38A merged (pull request 68) — REVIEW EXCEPTION.** An index run claims the store before analysis, and the report names the analysis path. On main a run that analysed (not one that reused a kept analysis) claimed the store only at its first held write, so a run paused in analysis could write its rows over a store another run had since completed: a reviewer reproduced this against main on Go and Rust with a CLI index, a query that syncs and an MCP index as the second run. Now every run that will analyse sets its run mark and removes the completion record before analysis; a run that finds another run's mark where its own should be is rejected ("took it over") and writes nothing further. The index report gains `analysisPaths` (per language: `full`, `full (no previous index)`, or `reused`), decided from stored history (an `index-completed` record) and not from in-memory state; Go-only and Rust-only projects report no TypeScript path; a production run with nothing edited reports `reused`. Stated limit: the window before the claim. A run overtaken before it claims (paused at parse or after the walk) can still overwrite or delete another run's rows; it then ends `incomplete` and one more index repairs it. Closing that window is C-62. Two review rounds; round 1 found the path wrong on Go-only and Rust-only projects, "first index" decided from memory, and a no-edit run not reported as `reused`. Reviewers' evidence on the merged head: a paused real run on restic and on nine Vector crates overtaken at every point after the claim, by a CLI index, a query sync, MCP index and query, a third run and a second paused claimer, was rejected every time and the store equalled a cold index (at once or after one more index); a claimer killed with SIGKILL leaves the store reporting `incomplete` (exit 2, previous rows served with a warning) and the next index takes it over with no timeout or lease and ends equal to cold; with C-55's kept inputs a session drops what it kept when another run claims, and a failed or cancelled run drops them too; cold stores identical to main but for the report field; every mutation of the claim condition, the history record and the path rules fails a test; all race tests use handshakes. Noted, not blocking: a store written before the history record existed reports `no previous index` once; the record is written when a run reaches its finish, so "no run finished completely" is slightly wider than its wording; `docs/support.md` does not yet mention the `Analysis …` line. Both reviewers passed head `c997993` (suite 3,434 pass). Sol 6.2 unavailable; two independent Opus 5.5 reviewers. To be re-reviewed by Sol 6.2 when available.

**C-42 merged (pull request 54) — REVIEW EXCEPTION.** TypeScript environment globals declared by several typings; module version 51. A use of a global name that several installed typings declare (the DOM library, `@types/node`, bun, Workers and the like) is one merged declaration to the compiler, and is now stored as a definite link marked `mergedGlobal` under D23, where before it was a candidate set. The mark is denied by default: a second checker, run once per program whatever `skipLibCheck` says, checks every statement declaring a global name that two or more unit keys declare, and any diagnostic there, of any code, puts its unit in conflict and unmarks every set that unit is in. A diagnostic with related locations all in one unit key is dropped (a location in no unit is not counted); one with no related location always counts; a set whose units are all `node:*` is one unit key and is never unmarked by a conflict; a file in several programs keeps the mark only if every program gives it. Sweep installs force dev dependencies on and verify every package the lockfile lists is on disk, otherwise the pin is `install-unavailable`. On the 19 installed TypeScript pins: 11,938 links marked, Level 2 86.87% to 87.70% under D23 (1,252,028 to 1,263,966 of 1,441,294), no other link changed, row counts identical. Deny by default cost 1,291 marks against the earlier six-code rule (87.79%); narrowing it by an argument (a diagnostic that names no second unit unmarking only its own name) is recorded as further work with the figure of 1,025 environment-only sets unmarked, and was ruled out for now by the manager as not worth 0.09 points against a rule that is simple to state. Stated limits: a statement whose name only one unit declares is not checked (TS2430 and TS2420 fixtures leave marks in place; never seen in 41 published typings combinations or four pins); a checkout global that conflicts with a typings package does not count against the package; the measurement build logs the first 40 diagnostics per program. Eight review rounds. Rounds 1 to 3 found marks surviving compiler-reported conflicts under a rule made of listed codes (hence deny by default), an incomplete install admitted, and unaccounted environment-only sets. From round 4 on every reviewer found the code right (no mark surviving a reported conflict in 21 and in 41 projects built from published typings; audited marks right; figures reproduced; every mutation caught) and blocked on document statements only: stale figures, the old rule still described, the drop rule misstated, explanations the evidence did not support. The last round confirmed two documents-only commits applying the reviewers' wording. Noted, not blocking: a test's name and comments imply a conflict its two-`@types/node`-versions fixture does not produce; "two or more units" in the documents means unit keys. Both reviewers passed head `e36eeda` (suite 3,462 pass at `6d54c9a`, which differs only in three documents; that head merged cleanly with main and the merged tree's TypeScript module tests pass 297 of 297). Sol 6.2 unavailable; two independent Opus 5.5 reviewers. To be re-reviewed by Sol 6.2 when available.

**C-56a merged (pull request 73) — REVIEW EXCEPTION.** Go's analysis notes pass names its symbols without source offsets. The pass (`linkNotes`) built its own symbols with draft ids made from extractor keys, which carry a source offset, so a body edit changed the id of every declaration below it and nothing the pass builds could be kept across an edit. It now uses the core's id: path, module, kind, identity and the symbol's ordinal among the file's symbols of that kind and identity, in source order (range start, range end, then key). The draft ids were never stored, so no stored key, id or row changes; Go's module version is unchanged (33). A body edit keeps every id outside the edited declaration, with one stated exception: function-local types and anonymous structs are numbered within the enclosing declaration's identity, so declarations that share an identity (two `init`, two `func _`, package-level blank declarations) renumber each other; that edit also changes the global surface. The branch also carries leftovers from C-55's review: two corrected comments, a test that the diagnostics byte count is in bytes, and a test that the resolver gets frozen inputs without a session. Two review rounds; round 1 found the code right and blocked on one sentence that the merge with C-63 had made false (the version "stays 32"). Reviewers' evidence: cold stores identical to main row for row on pebble, go-sqlite3 (cgo), bbolt, restic and gin; over 120 scripted and seeded edit steps through the production MCP worker (several `init` added, reordered and removed, `func _`, build-tag twins, generic receivers, cgo and `//line` files, `_test` packages, syntax breaks) each equal to a cold index with the following no-edit run writing no file; no file ever had a duplicate id; ordinals sorted by key alone, ids swapped within a group, the ordinal dropped, an offset put back, diagnostics counted in UTF-16 units and `frozenFor` made a no-op each fail a test. Noted, not blocking: the notes project id changes no output and has no test; the evidence files were measured on the first base (`54cd0e6`), stated in the note. Both reviewers passed head `cc7957e` (suite 3,432 pass; merged with main the Go and session tests pass). Sol 6.2 unavailable; two independent Opus 5.5 reviewers. To be re-reviewed by Sol 6.2 when available.

**C-64 merged (pull request 79).** Replaced TypeScript programs are freed. Found while measuring C-52 on microsoft/TypeScript: a heap snapshot near the default heap limit showed six live TypeScript programs, four of them reachable from a live `SourceFile` through its `keyNames` entry. The name restorer added by C-49 was a closure built inside `extractFile`, so it held the program and its checker, and it is stored beside a source file; bundled library files stay live through `libCache`, and the compiler host's parse cache or a later program can keep reused project files live. Each source file has one entry, which a later registration can replace before its keys are cached. The restorer is now built at module level from a copy of plain strings. Stored rows unchanged; no module version change. microsoft/TypeScript, cold, default heap: main runs out of memory (the builder: 74 minutes, 3,747 MB peak live heap; a reviewer: exit 134 at 69 minutes, 4,068 MB at the limit); this head finishes (27,194 files, 502,461 links; 88 and 82 minutes, 3,218 and 3,322 MB). Stated, not fixed (a later chunk, C-65): a cached library declaration can keep a qualified target and its compiler symbol reachable during analysis; during differential analysis the retained base host can keep its program reachable through TypeScript's `realpath` wrapper (two programs alive at once on Puppeteer, Vitest and changesets); the checker writes a reference to its own types onto a shared parsed file; V8's feedback for `createProgram` holds one program. Reviewers' evidence: stored rows identical to main on Hono, Vitest, Astro, changesets and turborepo, including turborepo's webpack fixtures that bind `require` and `module` locally, with program and extraction counts identical; seeded edits through one MCP worker equal to a cold index; the rebuild test counts live checker types after forced full collections (main's closure gives 176, 275, 374, 473, 572, 671; the fix levels off), passes under altered heap and optimiser flags, and fails every time the closure is put back. Review: the fix was found right at the first head by both reviewers; the Sol 6.2 reviewer blocked on four statements in the note (how far the leak reached, the two omitted retention paths, what the test covers, RSS unit conversion) and then on a diagram that put project files under `libCache`; both corrected by documents-only commits. Noted: the decision entry's heading is stronger than its body. One Opus 5.5 and one Sol 6.2 reviewer passed head `660ef2d` (suite 3,474 pass at `d3e6c89`, which differs only in documents).

**C-56b merged (pull request 74).** Go's implements pass as a plain value; both index builds use stored ids. `implementsDecisions()` makes every decision the pass made before and returns them as symbol ids and flags: interfaces with a known, nonempty source-only method set; type/interface pairs that remain possible; and pairs that pass the source-only structural check, each with a pointer-receiver flag and a signature-identity annotation of `identical`, `different` or `unknown` (structural matches, not verified implementations). `applyImplements()` fills the dispatch sets and writes the `implements` links for the run's scope; the dispatch sets are read only by link resolution, after the pass. Under the tests the decisions pass through JSON before use. The notes pass now computes its ids under the store's project id, so its ids are the stored ids. No stored row changes; Go's module version is unchanged (33). Nothing is kept here: this is the step before C-56, and the note states the key C-56 must use, which review corrected three times: the first wording missed ordinary functions (a function named like an embedded type changes method sets), the order of declarations, files that fail to parse, and the resolver mode (the resolver that ignores lossy packages decides differently and needs its own value); the second missed directory-presence facts taken from every file given to the resolver, non-Go files included (a `testdata/src/io/` folder changes whether `io` is read as the standard library). Each gap was reproduced by a reviewer as a decision changing while the proposed key stayed equal. Three rounds. Also found in review and fixed: no test failed when a scoped run skipped an in-scope `implements` link; no test checked the project id on the live notes path; the note called structural matches implementations; a bullet promised one-file resolution for any receiver-method body edit. Reviewers' evidence: cold stores identical to main row for row on restic, pebble, samber/lo, go-sqlite3, bbolt, cilium/ebpf, protobuf-go and Fiber; edit sequences through the production MCP worker (interface and implementer edits, receivers, embedded and generic interfaces, package moves, sealed interfaces, build-tag twins, parse breaks) each equal to a cold index; stores identical with and without the JSON round trip; shuffling the decision lists changes nothing; notes ids equal stored ids for every symbol on six pins; dropping a decision kind, a flag, an implementer or an in-scope link, or changing the live project id, each fails a test. One Opus 5.5 and one Sol 6.2 reviewer passed head `c84e5fb` (suite 3,474 pass at `f8653c4`, which differs only in documents and one comment). That head conflicted with main in `docs/decisions.md` only, where both had appended an entry; the manager merged it locally keeping both, and the merged tree passes 3,476 of 3,476.

**C-50 merged (pull request 64, merge `ea4715f5`).** CLI graph and link commands can cancel an index and release its owned child processes. A stop after the last applicable checkpoint preserves the result while output drains. A second handled stop before the drain finishes exits 130. A write error other than a closed reader turns a successful exit into 1. Codex and Opus passed `6de843ff`, and the merge tree matches that head. Build and format checks passed, with 3,518 tests passing and zero skipped. The final reviews also checked stalled output, write failures and process ownership. Test backlog includes quoting temporary paths in the fake Go wrapper, giving the silent worker a separate cleanup marker argument and covering the wrapper before it exports its ownership token.

**C-62 merged (pull request 78, merge `e73cd444`).** A newer index claim prevents an overtaken run from writing graph rows or publishing a completion. A finished writer preserves a completion that a later no-edit run published at the same generation after verifying those rows. Capture verification runs under the first write lock after the claim commits and the indexer registers the check. A refused claim can leave unchanged records available for a stable retry. The builder passed all 3,547 tests on `4f9352a0`. The merged code then passed the focused ownership, cancellation and recovery checks. One cancellation fixture needed a shorter server mirror name for its Unix socket. The focused cancellation probe confirmed that cancelling the older publisher preserves the newer completion. Codex and Opus approved the final documentation at `43904855`.

**C-67 merged (pull request 81, merge `7f06204f`).** Go lookup answers are independent of earlier lookups. Each link gets a budget of 16 type hops, and an answer can be reused where its recorded height fits. Cyclic routes are left uncached. The Go module version is 34. Generic standard-library results can retain checkout candidates, including range variables, returned function results and fields whose types depend on the caller's type arguments. Concrete library iterator elements stay external. Across the 20 pinned projects, the final follow-up preserved all 1,512,998 Go links, existing targets and candidates, and each Level 2 count. The final merged code passed 43 focused tests and four mutation checks. The preceding merged code passed 3,592 main tests and 97 backend tests. Codex and Opus passed `8b69ebe5`. Conservative recorded lookup heights can still cause extra recomputation. C-56 can now reuse the implements decisions without a lookup reset.

**C-56 merged (pull request 76, merge `2742ea4a`).** Go's MCP index session can reuse structural interface decisions across edits that leave the inputs to those decisions unchanged. The notes and resolution builds each keep separate values for their normal and lossless resolvers. Abandoned runs drop retained values. C-67 gives the same link answers with or without the implements scan, so the production cache needs no lookup reset. The Go module version is 35 and the migration test rebuilds version 34 stores. The final code passed 45 focused tests with zero failures or skips. On pinned restic and cli/cli, the body edit and revert each reused both decisions, both matched recomputation, and the resulting stores matched cold. The earlier integrated draft passed 3,603 main tests and 97 backend tests. Codex and Opus passed `920705e3`.

**Clean-machine acceptance repair merged ([pull request 82](https://github.com/KarlLivesey/pymtheg/pull/82)).** The container driver loads without the host isolation helper. Its write audit allows the two D22 trust files and, only for the Go toolchain scenario, the cache for that fixture's checkout. The scenario trusts a fresh checkout, verifies that the real Go helper upgrades one link, then disables the route and verifies the source-only answer. The Go scenario passed 86 checks, with four expected failures and four observations. Both host isolation tests passed and both reviewers cleared head `cb59184f`. [Evidence](../evidence/r1-j/acceptance-trust-recheck.md)

**C-46 merged ([pull request 67](https://github.com/KarlLivesey/pymtheg/pull/67), merge `4d166471`).** TypeScript module 52 follows an unbuilt output to a source entry when a supported convention names one, with the convention recorded as an assumption. Emitted files still take precedence. The final fixes respect callback bindings and returned config arrays, withhold opaque declaration producers, and account for direct module augmentations in the comparison without a route. Both reviewers cleared `ca983da5`. The build and 32 entry-convention tests passed on that code. The broader test and corpus runs are identified by revision in the change note and [evidence](../evidence/c-46/follow-up-checks.txt).

The complete clean-machine gate passed on main `8acd147e` with all nine scenarios, 466 passes, 23 expected failures and 11 observations. [Evidence](../evidence/r1-j/acceptance-c46.md)

**C-41 merged ([pull request 53](https://github.com/KarlLivesey/pymtheg/pull/53), merge `0bc7c162`).** TypeScript module 53 gives type-literal members graph identities and follows the receiver to its possible producers. It withholds an object- or type-literal target for an unverified receiver. The final fixes cover mutable iterator callbacks, borrowed methods, namespace and expando escapes, inherited receivers and a depth bound on spread containment. Both reviewers cleared `6cf38ffd`, with its 35 literal-member tests passing. Earlier revisions and their broader results are recorded separately in the [integration evidence](../evidence/c-41/integration.md).

**C-65 merged ([pull request 83](https://github.com/KarlLivesey/pymtheg/pull/83), merge `bbff7658`).** TypeScript differential analysis releases the base host before creating a comparison program and preserves the shared parse cache. Requested-file accounting keeps the live set of paths available across rebuilds. The measured base program and checker objects were released, and the comparison preserved graph rows and work counts. Codex and Opus cleared `2759fc59`. The integrated build passed 100 focused tests and all 3,702 unit tests. The pinned swc checkout exhausted the default Node worker heap during TypeScript analysis on the C-65 candidate and a later C-38 preview. [Evidence](../evidence/c-65/README.md)

**C-66 merged ([pull request 84](https://github.com/KarlLivesey/pymtheg/pull/84), merge `33c53c63`).** TypeScript module 54 withholds class targets when the receiver walk cannot verify the producer. Proven class targets, enumerated alternatives and the interface fallback remain available. Codex and Opus cleared `946c10d4`; the integrated build and format check passed, with 230 focused tests and 3,703 unit tests passing. An existing limit is a callback whose alternate container methods agree on a written parameter type derived from mixed-value inference. [Evidence](../evidence/c-66/README.md)

**C-43 checkout answers merged ([pull request 62](https://github.com/KarlLivesey/pymtheg/pull/62), merge `31108d6c`).** Rust module 49 can use rust-analyzer to answer checkout links for a locally trusted project. The executable is checked against the checkout boundary before a probe. Cache metadata identifies the exact SCIP bytes, and warm verification is cancellable. Both reviewers cleared `188b29a6`. The repository formatting check and all 3,797 unit tests passed, including real rust-analyzer and the cache integrity regressions. A pre-existing limit is that an unchanged partial index can retry the route on a query. [Integrity evidence](../evidence/c-43-integrity/)

**C-43 library answers merged ([pull request 70](https://github.com/KarlLivesey/pymtheg/pull/70), merge `00af520a`).** Rust module 51 can apply a trusted library answer when its declaring path is proved and the source-only result permits it. Accepted answers carry toolchain provenance through the CLI and MCP, and their source-only facts remain recoverable. Ambiguous bare trait-impl owners and complete conditional checkout target sets are withheld. Codex and Opus cleared `313d490b`. Format and all 3,806 unit tests passed. [Verification](../evidence/c-43-owner/settlement-checks.md)

**C-43 source-first Rust refresh merged ([pull request 85](https://github.com/KarlLivesey/pymtheg/pull/85), merge `a2489ca2`).** Rust module 52 publishes current source-only rows with state `stale` on the first sync after a trusted index's inputs change. That sync launches no Rust tool processes. A later explicit index can refresh the trusted route, and an unchanged explicit index can reuse the verified cache. The full run on the unchanged production code passed 3,805 tests. Its four older immediate-refresh assertions were updated to verify the source-only sync and the later trusted answer, and all four real rust-analyzer cases passed on the final test revision. Both reviewers cleared `ddf4c034`. [Verification](../evidence/c-43/source-first.md)

**C-57 merged ([pull request 80](https://github.com/KarlLivesey/pymtheg/pull/80), merge `8996f412`).** Rust module 53 applies the first active `cfg_attr(path)` route and carries its guard through child modules. The final changes restore deduplication in macro lookup and include access conditions in the memo key where the filter reads them. Both reviewers cleared `83fc7af8`. The builder's full suite passed 3,630 tests and 1,000 seeded edits matched cold. The integrated core build, format and 39 focused tests passed. Embassy's final link comparison is recorded. The full rustix comparison remained unresolved, and its focused module-layout regression passed. [Verification](../evidence/c-57/integration-main.md)

**Toolchain route selection merged ([pull request 86](https://github.com/KarlLivesey/pymtheg/pull/86), merge `06a65cbc`).** Command settings keep authorized Go and Rust routes only for languages present in the captured source inventory. Effective trust independently invalidates retained sessions and stored checkpoints. The focused trust and session checks passed all 62 tests, and the route selection and source-first checks passed all six. Codex and Opus cleared `fdc25284`. [Trust transition evidence](../evidence/graph-route-selection/trust-boundary.md)

**C-52 merged ([pull request 66](https://github.com/KarlLivesey/pymtheg/pull/66), merge `3199d0e4`).** TypeScript module 55 bounds failed-file dependence work and reports an exhausted budget on each affected link. Unknown dependence includes up to eight sorted example paths. Known dependence keeps its causal paths. The pinned TypeScript checkout finished at the default Node heap with 27,194 indexed files, 502,796 links, zero analysis errors and zero placeholders. Of the 5,791 judge-bound unresolved links, at most 125 previously counted at Level 2. All 19 installed pins finished. Codex and Opus cleared `6d45d091`. [Corpus evidence](../evidence/c-52/bounded-graph-pin.md)

**C-38 merged ([pull request 50](https://github.com/KarlLivesey/pymtheg/pull/50), merge `19e9dad1`).** TypeScript module 56 can analyze a one-file edit by re-extracting only the edited file when the recorded inputs and shared budgets permit it. The full path handles all other edits. The integrated code preserves C-52's bounded result publication and the guards for compiler failures, neutral comparison and shared dependence budgets. Codex and Opus cleared `c6187645`. Formatting and all 3,929 unit tests passed on `78133d6c`, whose build and test inputs match the merge. [Integration evidence](../evidence/c-38/integration.md)

**Merged graph implementation verified on main `19e9dad1`.** All nine clean-machine scenarios passed with 466 passes, 23 expected failures and 11 observations. The gate checked source-only Go, Rust and TypeScript, both states of the trusted Go route, and the pinned restic checkout. All 97 backend integration tests passed on the same revision. [Acceptance evidence](../evidence/r1-j/acceptance-graph-main.md)

**Expanded coverage goal.** Reach 90% link-weighted Level 2 for each language on the fixed 40-pin cohorts. Measure the offline Go and Rust routes and installed TypeScript declarations with the recorded bare fallbacks. Keep the source-only scores and the outcome of every attempted pin visible. Reproduce each gain on the pinned dev server and audit changed definite targets before integration. [Expanded benchmark](../evidence/coverage-120/README.md)

- **C-68, Rust warm coverage and expanded baseline.** Owns the preserved sweep manifest, its measurement tooling and evidence, the Rust toolchain cache input fix, and the already verified MCP help corrections. Replay the cache fix on the Rust cohort, preserve cold and warm states, and measure the remaining unresolved groups. [Baseline evidence](../evidence/coverage-120/)
- **C-69, mixed Deno and TypeScript ownership.** Owns `src/graph/languages/typescript/deno.ts` and the TypeScript module wiring needed for ownership and invalidation, new Deno tests, and `docs/changes/C-69.md` and `evidence/c-69/`. Use Effect's real config and a deterministic fixture. Only apply a definite Node answer when the applicable configurations justify it. Measure Effect before and after and check an actual Deno pin for lost or changed targets.
- **C-70, Go generated descriptor nesting.** Owns the Go extraction walk and Go module version, new extractor tests, and `docs/changes/C-70.md` and `evidence/c-70/`. Keep the existing controls on genuine nesting. Recover valid flat concatenations such as the generated protobuf descriptors on SeaweedFS. Check those files and their downstream links and preserve pre-existing definite targets.
- **C-71, dependency preparation for the expanded TypeScript cohort.** Owns `scripts/sweep/install.mjs`, its new tests, and `docs/changes/C-71.md` and `evidence/c-71/`. Check the declared pins with installed-mode fallbacks. Start with Babel's Yarn catalogs and separate workspace-local package resolution from genuinely missing dependencies on Material UI, Drizzle and TanStack Query. Keep project lifecycle scripts and executable package-manager configuration disabled. Record install completeness before measuring the installed graphs.
- **C-72, Rust checkouts with several Cargo roots.** Initial diagnosis owns `evidence/c-72/`. Embassy has no top-level Cargo manifest and the current toolchain route is unavailable. Establish which packages, feature sets, targets and inputs Cargo can verify on representative parts of this pin. Size a proof boundary for applying configuration-labelled answers from several independently verified roots before changing the resolver.
- **C-73, Go cold indexing on the Distribution pin.** Owns `src/graph/languages/go/resolve.ts`, a new regression fixture if needed, and `docs/changes/C-73.md` and `evidence/c-73/`. Distribution reaches Go analysis on all 3,678 Go files and exhausts the default Node heap in the interface implementation pass. The live profile found more than four million entries in the selector memo. Reduce its retained work and verify the same link decisions, including vendor packages, under the default heap. Keep the pin and scoring rules fixed.
- **C-74, independent TypeScript package installs in the sweep.** Owns the installed-mode wiring in `scripts/sweep/run.mjs`, the explicitly pinned install-root selection, a focused runner test, and `docs/changes/C-74.md` and `evidence/c-74/`. Ionic's root and its `core` package each have a tracked npm lock. Verify both with script-free installs and record their outcomes. Keep all corpus pins and link-scoring rules fixed.
- **C-75, one selected nested Cargo package.** Owns the Rust toolchain command and route wiring, the setting and its checkpoint fingerprint, the focused tests, and `docs/changes/C-75.md` and `evidence/c-75/`. Start with one explicitly selected standalone host package in a rootless trusted checkout. Validate Cargo target ownership before joining SCIP to checkout coordinates. The scope and recorded configuration govern every accepted answer. Verify the two host controls in [C-72](../evidence/c-72/).
- **C-76, Babel installed-mode checker memory.** Initial diagnosis owns `evidence/c-76/`. The fixed Babel pin installs successfully. Its unconfigured TypeScript group has 17,336 roots and the group alone exhausts the default heap during checker warm-up. Identify the operation and the proof needed for a bounded implementation. C-69 retains its TypeScript source ownership while it investigates Effect.
- **C-77, verified Rust local references.** Owns the Rust compiler join and its application to already-captured local and generic bindings, focused tests, and `docs/changes/C-77.md` and `evidence/c-77/`. The audit found 80,660 open value or type references on five pins for which a unique same-document SCIP definition exactly matches a captured declaration and its existing graph owner. Require this proof before offering the C-10 owner under the existing configuration and source-only gates. Measure accepted answers and preserve distinct binding spans. Keep calls, inferred dispatch, generated declarations and trait method targets outside the chunk. [Anchor audit](../evidence/c-68/pinned-replay.md)
- **C-78, TypeScript library declarations in incomplete programs.** Diagnosis owns `evidence/c-78/`. On Rollup the installed graph leaves 7,540 `console.log` calls unresolved with `external`, and seven files fail syntax validation. Verify whether the whole-program failed-file check accounts for those calls, then identify which failed-file effects can be ruled out at an individual library site using existing facts. Preserve the current guards in production. Do not credit generated fixtures whose base or runtime declaration is absent.
- **C-79, Rustix source lookup completion.** Owns the Rust resolver and its lookup memo, focused regressions, and `docs/changes/C-79.md` and `evidence/c-79/`. On the fixed Rustix pin, a scratch count recorded nearly seven million active-cycle returns in eight million path lookup calls during source-only analysis. Reproduce the repeated work on a small fixture and reduce it while preserving exact resolver outcomes. Verify the fixed pin and completed Rust controls at the default heap. [Initial profile](../evidence/c-79/README.md)
- **C-80, Rust proc-macro artifacts in the default build.** Owns the root Rust toolchain route's expected build evidence, focused regressions, and `docs/changes/C-80.md` and `evidence/c-80/`. The fixed Fish pin has two workspace extraction macros that emit metadata without dynamically loadable libraries under the default all-targets Cargo check. Determine whether the route can prove that neither macro has a selected consumer before allowing their metadata-only build. Keep all missing or failed artifacts for active consumers as partial. Verify the exact Fish pin and preserve existing definite targets. [Cargo diagnostic](../evidence/c-68/pinned-replay.md)
- **C-81, Rust warm library identity.** Owns the Rust resolver's input restoration for library offers, focused lifecycle tests, `docs/changes/C-81.md` and `evidence/c-81/`. The pinned ripgrep replay finds 16 `None` references that change their library unit from `core` to `std` on an unchanged cached index. An unchanged analysis reuses stored rows whose publication cleared the `blocked` guard. Restore the proof inputs for resolution, preserve publication and source-only precedence, and verify the reproduction on real ripgrep and a minimal matching fixture. This predates C-77 and can be built on its head. [Replay](../evidence/c-68/pinned-replay.md)
- **C-82, Deno workspace package fallback.** Diagnosis owns `evidence/c-82/`. Installed Effect still has 133,792 `deno-import-unverified` links inside `packages/effect` after C-69. Compare the exact workspace's bindings using Deno 2.9.8 and the captured manifest, lock and declaration inputs. Identify a narrow, verifiable fallback for eligible bare specifiers that preserves import-map precedence, package exports and configuration agreement. Measure the affected group and verify positive and negative fixtures before changing TypeScript source. [C-69 evidence](../evidence/c-69/)
- **C-83, Rust evidence for references inside attribute macros.** Diagnosis owns `evidence/c-83/`. The verified Nushell preview records 51,356 checkout offers withheld by the opaque-expansion gate. Reconcile the stored offers with distinct open links and the attributes at those sites, and check whether a verified build can prove that a narrowly identified attribute preserves particular source occurrences and targets. Keep controls for removed and rewritten bodies and for competing macro bindings. Keep production joins and scoring unchanged during the diagnosis. [Nushell replay](../evidence/c-68/pinned-replay.md)
- **C-84, Rust receiver evidence after a successful compiler route.** Diagnosis owns `evidence/c-84/`. On warm toolchain graphs, reconcile open calls whose first stored blocker is `receiver-type-unverified` with the actual SCIP join and published decision. Quantify missed concrete definitions separately from absent source spans and trait dispatch. Use verified cached artifacts on several pinned repositories, beginning with Nushell and ripgrep. Test any proposed proof on a focused positive control and on a genuinely generic receiver. Keep production joins, scoring and scope unchanged during the diagnosis. [Pinned replay](../evidence/c-68/pinned-replay.md)
- **C-85, unchanged source encoding failures.** Owns the source-capture and previous-result handoff in `src/graph/indexer.ts`, focused regressions, `docs/changes/C-85.md` and `evidence/c-85/`. An unchanged deterministic UTF-8 decoding failure with known bytes rebuilds a whole TypeScript program. Preserve the named failure and reread the file while reusing its empty graph record when the captured bytes and certified result agree. Recheck real read failures, changed bytes, edits back to valid text, context and module changes, and interrupted runs. Verify the warm path on the fixed Microsoft TypeScript pin without dropping any fixture or changing the sweep rules. [Diagnosis](../evidence/c-85/README.md)
- **C-86, verified Rust slice method owners.** Owns library identity normalization in `src/graph/languages/rust/toolchain-join.ts`, focused tests, `docs/changes/C-86.md` and `evidence/c-86/`. C-84 found concrete inherent slice owners on open calls in Nushell, ripgrep and jj that the nominal owner parser refuses. Admit only the compiler-proved standard-library slice descriptors, keep trait dispatch and unsupported owners withheld, and measure definite warm gains with exact target-preservation checks. The existing opaque-expansion and candidate gates apply.
- **C-87, repeated Rust glob lookups before scope stabilization.** Diagnosis owns `evidence/c-87/`. The first analysis-worker profiles on the fixed Arrow, Bevy and Polars pins all contain recursive glob path lookups. Arrow spends much of that interval in standard macro shadow checks, which can run before the incomplete lookup memo is enabled. Measure repeated work and the stage that performs it, starting with Arrow. Prove which inputs an early lookup can reuse using a deterministic positive fixture and controls that change macro scope or cycle context. Keep the resolver unchanged while testing the hypothesis. [Initial profiles](../evidence/c-87/initial.md)
- **C-88, TypeScript calls to members through a zero comma expression.** Owns the call handling in `src/graph/languages/typescript/extract.ts`, focused tests, `docs/changes/C-88.md` and `evidence/c-88/`. In an existing ordinary call, an exact `(0, receiver.member)` callee passes the value of its right operand. Derive the same member evidence with the existing resolver, preserve the written range, and keep effectful left operands and calls with unresolved member evidence open. A scratch replay recovered 14,861 named JSX runtime targets on installed Material UI. Verify the fixed pin cold and warm with matching IDs and show the unchanged targets and parse failure. [Initial replay](../evidence/c-88/initial.md)
- **C-89, bounded lookup reuse in the first Rust macro pass.** Owns `src/graph/languages/rust/resolve.ts` and the existing lookup memo if needed, a focused regression, `docs/changes/C-89.md` and `evidence/c-89/`. Use C-87's demonstrated first-pass boundary. Reuse the existing incomplete trace only while scope inputs are stable, retain depth and complete-promotion semantics, and clear early entries before adding opacity and helper facts. Promote only with an exact completed Arrow run at the default heap, deterministic fixtures and a whole-store comparison on a completed control. [C-87 evidence](../evidence/c-87/)
- **C-90, absence of standard macro bindings.** Diagnosis owns `evidence/c-90/`. C-89 reached the Arrow cold wall limit while checking one `assert_eq` binding through glob paths. Enumerate every positive source of the current imported-standard predicate, including exported macro aliases and ambiguous namespace facts. Check whether an absence proof can end a query before following those paths. Compare predicate outputs, cache effects and full stored decisions on adversarial fixtures before applying a candidate on the exact Arrow request. Keep production unchanged during diagnosis. [C-89 attempts](../evidence/c-89/)

**Baseline and C-68 merged ([PR 87](https://github.com/KarlLivesey/pymtheg/pull/87), `ee62a4f0`).**
The 120-pin manifest and 240 baseline attempts are recorded. The pinned
server passed 3,933 package tests and 38 sweep tests on the reviewed tree.
Seven exact-build Rust samples retained their compiler answers on the warm
index. [Pinned cache replay](../evidence/c-68/pinned-replay.md)

**C-70 merged ([PR 88](https://github.com/KarlLivesey/pymtheg/pull/88), `379ea73f`).**
The merge tree passed 3,935 package tests and 38 sweep tests on the pinned
server. SeaweedFS reached 95.30% source-only and 95.33% offline Go Level 2.
The parser also reads both generated Unicode tables previously rejected on
the Distribution pin. [SeaweedFS evidence](../evidence/c-70/)

**C-70 and C-73 combined replay.** Distribution finished source-only and
offline cold and warm runs at the default heap, with zero failed files.
The paired calculation across all 40 Go pins is 90.73% source-only and
91.73% with offline Go. It substitutes the two replays into the frozen
baseline. [Integration evidence](../evidence/c-73/integration.md)

**C-73 merged ([PR 91](https://github.com/KarlLivesey/pymtheg/pull/91), `296b9be4`).**
Both reviewers cleared `f06456ab`. The resolver's bounded memo matched all
956,405 stored links and the other canonical rows in a matching-ID
comparison on Distribution. The combined run with C-70 and C-75 passed
3,939 package tests and formatting on the same tree subsequently merged
to main. The standalone Go merge tree also passed 3,936 package tests and
38 sweep tests. The fresh 40-pin Go replay on the Go integration build
scored 90.73% source-only and 91.73% with verified offline answers on all
40 pins after two cache-preparation retries. The first offline attempt's
two fallbacks are retained. [Resolver and cohort evidence](../evidence/c-73/integration.md)

**C-75 merged ([PR 93](https://github.com/KarlLivesey/pymtheg/pull/93), `35c8a2b2`).**
Both reviewers cleared `9684d2a7` and reproduced the selected Embassy
firmware result. Level 2 grew from 24 to 41 of 47 firmware links, 13
sibling rows were identical, the warm run reused its cache, and turning
off the route restored all 60 rows in the control. The pinned server
passed 3,939 package tests and formatting on the merged tree.
[Selected-manifest evidence](../evidence/c-75/)

**C-74 merged ([PR 90](https://github.com/KarlLivesey/pymtheg/pull/90), `3e4067df`).**
Both reviewers cleared `0466f73d` and reproduced the Ionic `core` result.
The exact integration tree passed 3,948 package tests and 49 focused
sweep and toolchain-mode tests on the pinned server. Ionic rose from
67,901 to 86,081 Level 2 links out of 118,874, including 775 merged
environment globals. [Ionic audit](../evidence/c-74/)

**C-77 merged ([PR 94](https://github.com/KarlLivesey/pymtheg/pull/94), `e9747455`).**
Both reviewers cleared `7d471543`. The pinned server passed 3,942
package tests on the reviewed product inputs, plus 51 sweep and Rust
checks on the prospective merge tree. The ripgrep replay gained 433
definite local references while preserving all 35,462 previous definite
targets in the warm graph. The earlier cold-to-warm library identity
changes are tracked in C-81. [Ripgrep replay](../evidence/c-77/)

**C-71, C-80 and C-81 integration preview.** The prospective tree
`0e335dfe23dfe4a8e530858b298840751a3a8fdd` combined C-80 `cfe57320`,
C-81 `f75caca8`, and C-71 `86e346ed` on `e9747455`. The pinned
server passed the core build, formatting, 75 focused tests including
the C-74 runner tests, and two scoring delta tests. The C-71 audit
reproduced 79.1518%. C-71's next round addresses the manifest-less
index selection finding. C-69 is awaiting fixes for Deno map scopes,
workspace map inheritance, and Unicode exclusion matching.

**C-69 and C-80 full preview checks.** The tree
`2d69e451c60c4643732cd99e9f26ea4c5e9c283f` combined C-80 `cfe57320`
and C-69 `2f19ee3b`. The pinned server passed the core build,
formatting, all 3,958 package tests and all 38 sweep tests.
The installed Effect replay finished cold and warm and confirmed
549,735 Level 2 targets plus 1,259 D20 module credits.

**C-80 merged ([PR 95](https://github.com/KarlLivesey/pymtheg/pull/95), `78908952`).**
Both reviewers cleared `cfe57320`. The exact-head Fish replay used the
offline route cold and reused SCIP on warm. It reached 75,571 of 89,074
Level 2 Rust links, including 12,426 C-77 local-reference upgrades,
from 31,349 on the baseline. All 31,354 prior definite targets kept
their identities. An analyzer exit 101 retains the partial result
even if it printed the completion marker. The standalone tree passed
3,952 package tests and 38 sweep tests. [Fish replay](../evidence/c-80/)

**C-71 merged ([PR 89](https://github.com/KarlLivesey/pymtheg/pull/89), `04fd3912`).**
Both reviewers cleared `388ea82e`. The pinned integration tree
`4f30d9520b1cb647fa7afaf6b32ec3f47453b2ce` passed 76 focused tests
and both scoring tests with C-80 and C-81, plus all 3,955 package tests.
The final installer and
receipt checks retained the three scored graph exports and reproduced
79.1518% with 36 installed graphs. [Coverage audit](../evidence/c-71/review-7/)

**C-81 merged ([PR 96](https://github.com/KarlLivesey/pymtheg/pull/96), `959bda94`).**
Both reviewers cleared `f75caca8`. The pinned standalone tree passed
3,954 package tests and 38 sweep tests. The reviewed lifecycle case
reproduced the version-54 warm identity change on an existing graph
and verified that version 55 refreshed the original answer. All 38,546
candidate ripgrep cold and warm rows matched byte for byte. The
verified prospective merge tree includes the C-80 toolchain changes.
[Ripgrep replay](../evidence/c-81/)

**C-89 remains unresolved.** The early memo preserved every stored
row on the completed ripgrep control. Arrow reached its 60-minute
cold limit at the default heap, and a separate operation-count probe
remained inside the same `assert_eq` query from three million to
twelve million resolver entries. The candidate stays on its local
branch. [Reports and retained attempts](../evidence/c-89/)

**C-86 merged ([PR 97](https://github.com/KarlLivesey/pymtheg/pull/97), `7b912a37`).**
Both reviewers cleared `e426d6e5`. The exact merge tree passed the core
build, formatting, 3,960 package tests and 57 sweep tests. The pinned
ripgrep replay added 379 slice method targets and preserved all 35,895
prior definite rows. All 38,546 cold and warm rows matched. Two opaque
offers stayed withheld. The persisted Rust module 55-to-56 upgrade
refreshed five fixture targets with the same cached SCIP bytes and route
key. [Slice evidence](../evidence/c-86/)

**C-90 isolated the next Arrow bottleneck.** The captured lookup tables
contained no provider for the pending `assert_eq` spelling. A scratch
pre-check returned false without a resolver lookup at that site and
matched all recorded reference prefixes and 176 full fixture
comparisons. The two-pass probe reached post-export resolution, which
used 5,663,536 entries before the operation budget expired. Arrow
completion remains open. [Diagnostic evidence](../evidence/c-90/)

**C-91 traced the post-export work to an impl trait.** At both operation
cutoffs the resolver remained on the `Default` trait lookup in Arrow's
`parquet/src/compression.rs`. That query alone used 5,429,918 resolver
entries at the higher cutoff. A captured test alias rules out the global
spelling-absence check for this name. The diagnosis preserves the
existing lookup and makes no coverage claim. [Profile](../evidence/c-91/)

Retaining 16 context-checked memo entries per key let every impl-owner
lookup finish. The 22 fixture snapshots kept identical row digests across
the four- and sixteen-entry builds. The extended bounded run reached
758,948 completed link-decision lookup roots before its operation cutoff.
An ordinary cold and warm source-only replay then completed on the scratch
build. It reused all 761 files on warm index and exported 173,319 Level 2
links of 511,934. The trusted offline run on the same build completed
within the 60-minute attempt, used the verified SCIP cache on warm,
preserved all 173,319 prior targets and exported 371,120 of 511,934
links at Level 2. [Memo receipts](../evidence/c-91/memo.json) ·
[Source-only replay](../evidence/c-91/source-only.json) ·
[Offline replay](../evidence/c-91/offline.json)

**C-92 diagnosed Drizzle's generated workspace entry.** The pinned
checker found targets for four previously unbound calls when supplied
the checked-in build's unique source entries and the library's own
private path mapping. Two calls needed that second step. A colliding
export key was excluded. The integration census found 30,023 matched
calls with new checkout compiler declarations. Graph gains remain
unmeasured. [Drizzle receipt](../evidence/c-92/)

**C-93, complete Arrow's Rust lookup with existing proofs.** Owns
`src/graph/languages/rust/resolve.ts`,
`src/graph/languages/rust/lookup-memo.ts`, focused Rust tests,
`docs/changes/C-93.md` and `evidence/c-93/`. Apply the C-90 negative
provider check to the two validated standard-macro passes and retain
the measured contextual memo width. Keep the existing cycle, depth,
context and complete-promotion rules. Prove unchanged decisions,
candidates and provenance on adversarial fixtures and a completed pin.
Reproduce the fixed Arrow source-only and trusted offline cold and warm
commands under the default heap and benchmark limits. Preserve any
failure and the production export's coverage rules.
[Arrow scratch replay](../evidence/c-91/)

The implementation at `3d39778e` reproduced the Arrow source-only and
offline numerators and preserved all prior definite targets. The
trusted offline attempt finished in 3,318 s with cached SCIP and all
761 files unchanged on warm. All 44 fixture comparisons and the
whole-store ripgrep audit matched main. Pinned build, formatting, 200
seeded comparisons and 24 focused toolchain tests passed. The normal
merge tree matches the draft head and independent review is underway.
[PR 98](https://github.com/KarlLivesey/pymtheg/pull/98)

The first C-93 review found that contextual traces can understate
lookup depth after a complete child. Retaining more traces widens
exposure to that existing recording gap. At `0b39c421` the resolver
records depth before either memo storage branch. The production
regression fails on `3d39778e` and verifies that a trace can replay at
the depth limit and is declined one frame deeper. The corrected Arrow
run reproduced both numerators, with 3,271 s for the trusted offline
attempt and all prior definite targets preserved. The draft awaits
independent re-review. [Depth evidence](https://github.com/KarlLivesey/pymtheg/tree/0b39c421b57ff3c99a1bd154d2a9070fa54f0e0a/evidence/c-93/review-depth)

The separate pinned build of `0b39c421` passed formatting, all 3,963
package tests and the 16 focused sweep tests. The six-pin follow-up uses
the same package digest as the corrected Arrow attempt.

**C-93 merged ([PR 98](https://github.com/KarlLivesey/pymtheg/pull/98),
`26eecd09`).** Both independent reviewers cleared `0b39c421`, and its
tree matches the merge commit. The second reviewer reproduced the depth
failure with the fix removed, matched every stored row in 42
near-boundary fixtures with and without contextual memoization, and
found zero macro-provider mismatches in the Rust suite, Vector and 12
adversarial fixtures. The replacement Arrow replay reproduced both
Level 2 counts. The retained database audit preserved all 173,319
source-only targets, and the stored SCIP bytes match the cache receipt.
The six additional pins supplied no scored denominator in either mode.
[Six-pin replay](../evidence/coverage-120/c93-critical-pins.json)
[Replacement receipt](../evidence/coverage-120/arrow-c93-replacement.json)

**C-94, verify the D20 module-import boundary.** The C-69 review found
unit-only named imports credited by the existing TypeScript refresh
inventory. The read-only audit reconciled every published D20 credit on
the selected graphs and identified 76 named bindings missing a member
target. Preserve D20's definition when tracing this through extraction
and the export, and report directives and unproved star bindings
separately. [Audit](../evidence/c-94/)

**C-95 profiled pnpm's Rust timeout.** The fixed checkout reached cold
Rust analysis on main and on the Arrow scratch build. The operation
probe passed standard provenance and opacity accumulation, then spent
5,425,757 entries in helper stabilization before its cutoff. A separate
one-million-entry probe stopped in the same stage after 148 completed
helper lookups and found `serde` active in `callbacks.rs`. Both probes
returned incomplete, unscored graphs. [pnpm profile](../evidence/c-95/)

**Paired Rust cohort on `04fd3912`.** Both exports record all 40 pin
attempts with build digest `7656e3c7`. Thirty-three pins supplied
source-only links, with 1,299,906 of 3,457,705 at Level 2. Hyper and TiKV
have no source-only links after Rust worker heap failures. Hyper's
offline report also has zero links. The paired export uses
29 warm offline graphs and six source-only fallbacks, raising the
numerator to 2,226,544 (64.39%). Five pins reached their cold limits
in both modes. Embassy and Wasmer account for 536,690 open links in
their source-only fallback graphs.
[Paired receipt](../evidence/c-68/integrated-pair-04fd3912.json)

**C-69 workspace-root exclusion review.** Deno 2.9.8 rejects discovery
when a workspace root has an invalid exclusion, even when the member's
list is valid. At `479367cb` the full graph still credited the member's
TypeScript target. `8650d1b3` withholds it and matches cold on both root
edits. A valid unrelated root exclusion restores the target. Pinned
build, format and 64 Deno, memory and reindex tests passed. The pinned
Effect and Fresh replays used the current sweep installer and completed
with the prior Level 2 numerators. Effect reached 540,587 source-only and
549,735 installed before D20, with all 2,395 files unchanged on each warm
index. Fresh reached 10,824 source-only before D20. Its installation was
unavailable.
[PR 92](https://github.com/KarlLivesey/pymtheg/pull/92)

**C-69 workspace discovery follow-up.** Deno started above a nested
non-member discovers files that the nested config excludes. The fixes
require proof from every enclosing config. A parent can use the child's
exclusion only for a workspace member with a default Deno config.
When both standard filenames are present, an explicitly selected
`deno.jsonc` also has to agree. The `31e0f574` build passed formatting,
67 focused tests and 16 Deno 2.9.8 discovery controls. The new selector
matched the prior selector at all retained Effect and Fresh file paths
under both ownership states. Independent re-review is running.
[Review evidence](https://github.com/KarlLivesey/pymtheg/blob/31e0f574e1bdddcedc09077c05b68c979c1240cb/evidence/c-69/README.md)

**C-82 implementation preview.** A worktree based on C-69 `8650d1b3`
reads exact string self-exports from the nearest captured package
manifest. Its selector agrees with Deno 2.9.8 at 1,837 Effect import
sites and leaves 435 other matching sites on their existing TypeScript
route. It withholds all 836 sites outside the proof. The new graph
regressions fail on C-69 and pass on the preview. All 66 focused tests
passed, and the broader TypeScript, memory and reindex suite passed all
550 tests. The fixed Effect source-only run gained 104,601 Level 2 links
before D20 on the same denominator. Its exact target audit found zero
retargets and two withdrawn targets that did not identify the called
declarations. Fresh matched. Installed Effect exhausted the default heap
with dependency installation already verified and has no scored result.
The installed trace found repeated eager dependency warm-up in small
programs. The snapshot reports 133 declared workspace links and no
synthetic links. A diagnostic checks the existing lazy dependency
policy with that installed workspace layout.

**C-69 merged ([PR 92](https://github.com/KarlLivesey/pymtheg/pull/92),
`c71f0e28`).** Both independent reviewers cleared `34755d70`.
Nested exclusions now require a default Deno config at the checkout root.
Deno 2.9.8 reproduced both missing-root cases and the positive controls.
The integrated product passed the pinned build, formatting and 552 focused
checks. The full 3,976-test suite passed on the fix before the C-93 merge.
Both exclusion audits found zero unsafe exclusions, and retained Effect
and Fresh selectors matched on all files. Full sweep results remain tied
to their recorded build digests.

**C-100, Rollup `this` receiver diagnosis.** Owns `evidence/c-100/`.
Classify the unresolved `this` member calls on the fixed Rollup pin using
its retained installed graph, captured sources and the selected compiler
programs. Keep generated and input fixtures distinct from Rollup's own
code. Measure the largest cohort with an identifiable target, then use
positive and negative controls to test its proof boundary. Report the
stored reasons, target evidence and any remaining gates. Keep production
extraction, scoring and the retained runs unchanged.

**C-101, Rust native test call evidence.** Owns `evidence/c-101/`.
Start from C-83's native `#[test]` control and the retained Arrow replay.
Check whether a pinned compiler can prove the identity, retaining
expansion stack, written token and single concrete checkout target for
an unqualified direct call in a plain test body. Reproduce this on one
selected Arrow target and test against renamed, removed and duplicated
proc-macro calls. Keep corpus and production gates unchanged, and report
the measured proof yield and its input and configuration requirements.
[Arrow census](../evidence/coverage-120/arrow-opaque-census.json)

**C-100 completed.** The selected programs supplied zero declarations at
17,955 unresolved Rollup calls rooted in `this`. The largest cohort is
the input and expected output of a parser regression fixture with an
absent base class. The 24 controls passed. The result supports keeping
the calls open. [Rollup evidence](../evidence/c-100/README.md)

**C-102, Drizzle generated workspace declarations.** Owns
`evidence/c-102/`. Classify which open calls reach the absent
`drizzle-orm/dist` publish directory through a declared workspace link.
An installed Drizzle graph has 24,727 `external-package` calls, including
unrelated providers. Measure the exact Drizzle cohort and the package
export map's proof boundary using captured build inputs and pinned
TypeScript controls in scratch. Keep package scripts, production source
and scoring unchanged. [Workspace preparation](changes/C-71.md)

**C-96 paired crate attributes.** The pinned compiler skips the exact
crate-inner `feature(register_tool)` and `register_tool` names when
selecting a procedural invocation. Competing imports in the controls
rejected the build without executing the proc attribute. The pnpm
scratch worker finished at the default heap after applying this
presence proof at 37 verified crate roots with the two C-95 checks.
It preserved all 63 previously complete impl-owner decisions in the
measured prefix. An ordinary cold and warm sweep is required to
measure stored graphs. [Compiler and worker evidence](../evidence/c-96/register-tool/paired/README.md)

**C-102 completed.** The retained Drizzle graph attributes 24,507 open
calls to the absent ORM publish directory and 220 to the separate seed
output. The captured export generator has a real key collision and the
declaration build strips internal items. The diagnostic narrowed an
assumed-entry convention and measured zero product gains.
[Drizzle evidence](../evidence/c-102/README.md)

**C-82 merged ([PR 100](https://github.com/KarlLivesey/pymtheg/pull/100),
`77d94ca7`).** Both reviewers cleared `58af29c3`. The deprecated
`patch` alias now withholds a competing npm self-export, including
when the field is malformed. All 13 Deno 2.9.8 controls and 562 focused
tests passed on the reviewed source. The merge tree matches that head.
On the earlier production replay build `ea70f785`, the exact Effect pin
had 645,188 source-only and 654,446 installed Level 2 links before
D20. The later head's selector comparison reproduced all decisions in
both retained Effect modes and Fresh. TypeScript module 58 is landed.
[Matched TypeScript checkpoint](../evidence/coverage-120/typescript-c82-matched-38.json)

**C-101 selected Arrow compiler proof.** A versioned evidence driver
on pinned Rust proved 658 of 670 offered unqualified calls in the
selected `parquet` library test target. It checked native test identity,
test registration, retaining expansion, written token and concrete
checkout declarations. The other 697 rows in the cohort are outside
that target. The evidence did not publish graph answers.
[Compiler receipts and controls](../evidence/c-101/README.md)

**C-96 pnpm pipeline diagnosis.** The pinned scratch build finished
both exact pnpm modes at the default heap. Warm reused all 5,469 files.
The two modes agreed on every stored link and yielded 14,385 of 18,624
TypeScript links at Level 2 before D20. The executable compiler proof
used Rust 1.98.1; upstream source confirms the dispatch rule in the
pin's declared 1.100.1. General source-only eligibility remains open.
[Scratch pipeline evidence](../evidence/c-96/pipeline/README.md)

**C-101 qualified-call follow-up.** Of 5,072 qualified calls in the
selected `parquet` tests, the compiler resolved 26 to free functions
and supplied 24 receipts. Most calls were associated functions or
constructors. Defining-crate facts also validated 75 cross-crate
targets from the earlier unqualified experiment. The 658 earlier
receipts still hold. [Qualified and cross-crate proof](../evidence/c-101/README.md)

**C-88 in independent review ([PR 101](https://github.com/KarlLivesey/pymtheg/pull/101)).**
Pinned build, formatting, 125 tests and an ordinary module-58 to 59
warm refresh passed on the draft. The exact Material UI installed
replay gained 14,861 React JSX runtime targets and preserved 911 D23
credits, prior targets and the existing syntax failure. Both modes
matched their own cold graphs on warm.

The next head, `23cc909d`, withheld the original parameter and aggregate
escape cases and retained the exact Material UI results. Re-review found
five wrong definite targets, with Node executing the replacement in each
control. The missed paths were a second cached CommonJS loader binding,
a write through a loader result, a method mutating its receiver through
`this`, an assignment value escaping as a call argument, and mutation of
a callable's own member after escape. The head is blocked. The follow-up
must cover those sharing paths and recheck the exact corpus result.
The second independent review found the reverse direction also fails.
Mutating the original namespace left wrong targets through a holder,
comma-value alias, destructuring, a function result, a class field and
a typed parameter. A runtime namespace origin needs affirmative evidence
before the detached call receives a target.

The unpublished `0a538b1e` build exposed a separate direction error in
its self-check. Rebinding an established alias to a typed factory value
gave that factory value a positive namespace origin. Preserve its replay
as a diagnostic and require a directed origin proof. A possible sharing
edge can invalidate a target but cannot establish one.
The same diagnostic build recovered zero installed Material UI targets.
Its legacy resolver replay probed 11 extra Babel helper contexts without
the checker's actual require mode. The follow-up reads the pinned program's
selected module cache and uses a conditional-exports control.
The compiler cache has no installed JavaScript provider for the Babel
interop helper. All 14,861 prior Material UI gain sites use that helper.
Paired runtime-only and declaration-observed controls pass, and the
candidate is parked at `b0980325`. A separate provider
proof would need the actual CommonJS selection and captured helper
behavior. PR 101 remains a draft at the blocked head.

**C-104, remaining TypeScript warm failures.** Owns `evidence/c-104/`.
Read the exact Microsoft TypeScript cold capture and reproduce the
first failure that declines same-snapshot warm reuse. Distinguish
JavaScript syntax, compiler limits, transient failures and unreadable
source. Test whether any repeated JavaScript diagnostics can be
certified from the captured file without relaxing option or diagnostic
equality. [Syntax probe](../evidence/c-85/README.md)
The bounded diagnosis matched all 12,680 stored failure bodies across
source-only and installed modes. The first actual retry loses diagnostic
order and failure metadata in the minimum retry record. A file-local
control matched diagnostic multisets at 8,326 syntax failures under both
decorator settings. Those matches are observations. They do not certify
the full ordered diagnostics or restore the digest used for warm reuse.
The production module reproduced the stored `import.defer` diagnostic on
one exact file and traced it to the receiver cause check. The first stored
transient analyzed cleanly in the same isolated setup.
[Failure census and controls](../evidence/c-104/README.md)

**Mountpoint compiler-only input diagnostic.** Keeping prepared
Git links available to Cargo while excluding them from graph capture
preserved every source-only row. The same 94,030 Rust link sites
scored 38,622 source-only and 60,568 offline, with all prior definite
targets preserved. Both warm indexes preserved graph rows and the
offline run reused SCIP. This core API run establishes the proof
boundary for a later sweep path with verified compiler-only inputs.
[Diagnostic](../evidence/c-68/mountpoint-hydrated.json)

**C-98 in independent review ([PR 102](https://github.com/KarlLivesey/pymtheg/pull/102)).**
The revised path tests passed the pinned 3,982-test suite before the
C-82 merge. The C-82 integration build passed formatting and 118
focused checks. Its exact Hyper replay produced 7,940 source-only and
10,965 trusted offline Level 2 links out of 28,928, with zero failures,
verified warm SCIP reuse and all prior definite targets preserved.

**C-103, prepared Git links in the trusted Rust copy.** Owns
`evidence/c-103/`. Test a scratch route that can supply the exact
verified Git links to the compiler copy of the Mountpoint pin without
adding those files to graph capture. Prove the parent and child
identities, confinement and cache invalidation. Use ordinary trusted
cold and warm indexing and compare with the unhydrated source-only
graph. Keep the standard sweep and production source unchanged.
[Core diagnostic](../evidence/c-68/mountpoint-hydrated.json)
The scratch implementation reproduced both modes through the ordinary
sweep CLI. It preserved all 38,622 source-only targets and exported
60,568 of 94,030 Rust links at Level 2 with the trusted route. Both captures
match the unhydrated baseline, and the warm route reused verified SCIP.
The 12 Git links were commit-verified. The native FUSE input remains a
separate part of the production cache proof.
[CLI evidence and controls](../evidence/c-103/README.md)

**C-95 and C-96 evidence.** The C-95 guards matched all 44 differential
fixtures, every stored ripgrep row and 128 helper and macro-use
comparisons. The C-96 history verified builtin dispatch exclusion
at all 25 upstream Rust 2024 release tags through 1.100.1. It
supports the exact guarded crate-root pair as an item-presence proof
in that language domain. The production resolver remains queued
behind C-98. [Provider and compiler history](../evidence/c-96/provider-history/README.md)

**C-98 merged ([PR 102](https://github.com/KarlLivesey/pymtheg/pull/102),
`0855aa70`).** Both reviewers cleared `ce1879ef` and reproduced Hyper's
paired counts, verified warm SCIP and prior-target preservation.
The merge tree matches the reviewed head. Rust module 57 is landed.

**C-96 production from `0855aa70`.** Owns the Rust parser, resolver,
module version, narrow Rust types, new focused tests, the change note
and `evidence/c-96-product/`. Keep the two provider absence checks
separate from the exact paired crate-root presence rule. Verify the
Rust 2024 proof and replay both exact pnpm modes on the production
candidate before review. Rust module 58 belongs to the presence change.
The pushed head `ba2fb873` completed both pnpm modes with 629,989 of
1,325,299 Rust links at Level 2. Each repeated index reused all 5,469
files. The full pinned unit suite finished with 3,992 passes, zero
failures and zero skips. All 14 build receipt paths match the retained
server build. Draft [PR 104](https://github.com/KarlLivesey/pymtheg/pull/104)
is in two independent reviews at `ba2fb873` against current main
`9f229426`. Its tested merge base is `0855aa70`.
The first reviewer reproduced a blocker. The malformed guard
`lint_mode junk` loses its token boundary, passes the pairing check
and turns an unresolved call into a definite target. Pinned rustc
rejects the guard. A focused correction is underway.
The token-aware fix at `3d7a8a3a` passed 42 compiler and graph
controls. Its integration with current main is `e86caf76`. Fresh pnpm
replays completed in both modes at the default heap with 629,989 of
1,325,299 Rust links at Level 2 and 5,469 unchanged warm files. Both
normalized stores match their previous completed stores on all
1,343,923 links, including candidates and targets, and match one
another. The corrected tree passed all 3,994 tests. Draft
[PR 104](https://github.com/KarlLivesey/pymtheg/pull/104) now points at
`f2cad696`, which adds the replay and test receipts. Both fresh independent
reviews were assigned at that head. The first passed 381 focused tests and
independently reproduced the guard regression and the complete corrected
pnpm comparison. The second identified Rust keywords that tree-sitter
classifies as identifiers inside attribute token trees.
The clean merge preview `3c935324` on `361c87bb` passed the core build,
formatting, all 59 sweep tests and all 117 focused tests at the default
Node heap. The focused run covered registration, Rust toolchain inputs
and cache freshness, and sweep mode and pnpm install behavior. It used
tree `96bf56f674e7ab4ddf73ed473f29e8a125eec086`.
The draft now points at `745dba81`, which rejects strict and reserved
keywords in guard and tool names while recognizing weak-keyword tokens.
The pinned 171-case matrix reproduced 59 false exemptions on `f2cad696`
and found zero on the correction. All 15 weak-keyword cases pass. The
pinned core build, formatting and all 1,276 Rust graph tests outside the
toolchain suite pass. The 42 affected pnpm parse results per mode match
byte for byte on the retained inputs. Fresh concurrent pnpm replays at
`745dba81` both finished cold and warm with the default heap, scoring
629,989 of 1,325,299 Rust links and reusing all 5,469 files. All 1,343,923
stored links match across modes and reproduce the historical normalized
digest. The new head still awaits review.
[Keyword controls](https://github.com/KarlLivesey/pymtheg/blob/745dba81b55180269131163719abfacf2df3dcf6/evidence/c-96-product/keyword-review.json)
[Exact-head pnpm replay](../evidence/coverage-120/pnpm-keyword-head-replay.json)
The C-96 and landed C-106 installers both report zero missing packages
on the same retained, completed pnpm installation. That check did not
rerun the pnpm sweep.

**C-106, parent-only installed workspace link.** Owns
`scripts/sweep/install.mjs`, its focused tests and `evidence/c-106/`.
Allow pnpm's ascending-only link text for the matching explicit
`link:` declaration, keeping the existing nearest entry, realpath,
confinement and manifest checks. Prove the exact Nitro install and
classify the changed targets under installed declarations.
[Nitro scratch evidence](../evidence/c-106/README.md)
The independent audit verified the 3,278 Vitest alias changes and used
the installed TypeScript checker to explain all 200 Vite withdrawals.
Those sites comprise 126 whole-module imports and 74 genuinely merged
named type sites. Keep these categories distinct in the production audit.
The production draft reproduced 33,580 source-only and 40,063 installed
Level 2 links across 46,888 sites. Both warm indexes reused all 1,128 files.
Independent review is assigned at `e425a377`.
[PR 103](https://github.com/KarlLivesey/pymtheg/pull/103)
One independent review passed and verified the remaining declaration
transitions. It found a pre-existing false definite target on Nitro's
merged `h3/rules` re-export plus separate conservative losses. Track the
indexer finding independently of the installer rule.
[Declaration findings](../evidence/c-106/review-findings.md)
Both reviewers cleared `e425a377`; the second replayed both pinned sweep
modes and passed all 3,986 unit tests. Main merge `9f229426` matches the
reviewed tree.

**C-107, locate Bevy's cold Rust analysis limit.** Owns `evidence/c-107/`.
Use the fixed Bevy pin and the C-96 build once its pnpm results are bound.
Capture one source-only production analysis request. Replay its unchanged
bytes at the default heap with a deterministic resolver-entry budget. Record
the active stage and lookup, the last completed decisions and how many
times the same structural lookup recurs under different ancestors. If the
budget stops before the long-running lookup, report the observed stage and
prefix. The earlier CPU profile saw recursive glob work but did not locate
the cutoff. Keep production source and scored inputs unchanged.
[Initial profile](../evidence/c-87/initial.md) ·
[C-98 limits](../evidence/coverage-120/c98-bevy-tikv.json)

Two replays of the same C-96 Bevy worker request stopped at three and
ten million lookup entries. The larger replay finished standard macro
provenance and opacity accumulation. Helper stabilization was still in
a `reflect` macro lookup in `bevy_reflect`. One structural key ran
229,800 times under different active ancestors. No Bevy score was recorded.
Stock and recency-based variant retention both reached 25 million calls
inside that same lookup. A larger memo hit the diagnostic wall. The live
provider inventory has just one `reflect` alias, in `bevy_internal`,
outside the active placement's captured dependency closure. This supports
testing a scoped provider inventory with conservative guards for unknown
dependencies and shared source placements.
The prototype passed six scoped controls and 128 existing comparisons
in each mode. It skipped 1,940 lookups on Bevy and stopped at 16 million
inside a different helper lookup, `type_name`. Its reachable alias in
`bevy_utils` still needs namespace and visibility evidence. Bevy remains
unscored.
[Bounded lookup evidence](../evidence/c-107/README.md)

**C-108, next offline Wasmer build barrier.** Owns `evidence/c-108/`.
The prepared `lib/napi` Git link restored lockfile metadata, and the
previous build stopped because locked dependencies require Rust 1.99.
The server also has Rust and Cargo 1.100.1, with compiler commit
`20ddd01716a87c0fcf06ae4752d85a4abc15bcdf` and Cargo commit
`3acc79c0c841844675bc53a605922dbfc441e750` for the x86-64 Linux host.
The diagnostic verified the three parent Git links, Cargo lock, V8 and
LLVM inputs, and staged the matching rust-analyzer and Rust sources.
All-targets Cargo checks pass offline for the default root package and
for the whole workspace with Cranelift and Singlepass selected. The
default whole workspace still fails at the unconfigured equivalence
fuzzer. Bind any future graph replay to explicit compiler, feature and
native inputs and the C-103 compiler-copy boundary.
Two offline rust-analyzer runs with the explicit feature pair produced
byte-identical SCIP with all 32 required library roots. A control showed
that `diagnostics` uses default Cargo settings while `scip` accepts the
selected features. The analyzer artifact remains a diagnostic until the
selected configuration can be checked end to end.
The LSP client then checked all 1,097 SCIP documents with the selected
features and detected a deliberate proc-macro panic in its control.
Wasmer's scan found no proc-macro expansion failure. It did report an
absent generated binding and feature-conflict errors despite successful
Cargo checks. The per-crate compiler configuration and full diagnostic
scope are open before this route can supply scores.
[Earlier Wasmer replay](../evidence/c-68/pinned-replay.md) ·
[Wasmer configuration probe](../evidence/c-108/README.md)

**C-109, verified Git links in the production Rust compiler copy.** Owns
the Rust toolchain route and its command-side key and reporting, local
trust configuration and its command, the sweep runner's input binding,
focused tests, `docs/changes/C-109.md` and `evidence/c-109/`.
Accept explicitly prepared inputs through the machine's per-project
trust configuration. Verify the parent and index Git links, child commit
and bytes before keying and again in the compiler copy. Keep the declared
FUSE inputs and helper used for the Mountpoint replay in the freshness
proof. The checkout and graph capture stay identical to the unhydrated
pin, and retrieval and dependency preparation happen before the offline
run. Replay both modes through the normal sweep and verify the warm
SCIP receipt, invalidation controls and preservation of prior targets.
[C-103 prototype](../evidence/c-103/README.md)

Draft [PR 106](https://github.com/KarlLivesey/pymtheg/pull/106) replayed
Mountpoint at `5505f9d2`. Normal CLI scoring produced 38,622 source-only
and 60,568 trusted offline Level 2 links out of 94,030 with unchanged
capture and verified warm SCIP reuse. The pinned suite passed 3,993.
Review reproduced the scored stores and identified a chain of symlinks
that evaded lexical confinement. A separate control found that an
earlier non-executable PATH entry interfered with identifying
`pkg-config`. Both checks fail on the old head and all seven focused
graph tests pass with the local correction. A fresh replay and full
suite on main `650a14ec` are underway.
Both corrected replays finished. The exact warm database kept all
38,625 source-only resolved or library Rust targets and scored the same
60,568 Level 2 links. The independent earlier C-109 source-only run
matched the capture. The native control reported stale after a header
edit and reused the original SCIP key after restoration. The corrected
product tree passed all 3,995 tests. Draft
[PR 106](https://github.com/KarlLivesey/pymtheg/pull/106) now points at
`8a6141ae`, which adds the replay and test receipts. Both fresh
independent reviews were assigned. The first passed both correction
controls, all nine focused checks and 59 sweep tests, and verified the
saved warm database, all 38,625 prior targets, 12 Git links and cache
provenance. Its full run passed 3,994 tests and failed the license check
on temporary review scripts. Both license checks passed after the
scripts were removed. The clean product run remains the full-suite
receipt. The merge against `1300302d` is clean and adds only C-111's
five TypeScript and evidence files to the reviewed tree. The second
independent review passed all 3,996 tests on that merged tree. Its audit
matched the saved warm capture, all 38,625 previous targets and the
native invalidation and restore receipts. [PR 106](https://github.com/KarlLivesey/pymtheg/pull/106)
merged as `3e44ea34` with the tested tree. Dangling links, including links
into an empty nested Git link, make the declaration unavailable.

**C-110, empty installed interfaces in a merged re-export.** Owns the
DOM compatibility-interface filter, its regression and refresh version.
The exact Nitro compiler declared both an empty `h3` interface and the
checkout augmentation. A reduced fixture reproduces the false definite
checkout target on `0855aa70`. Restrict the compatibility filter to a
symbol with a real TypeScript standard-library declaration, then verify
the mixed candidate set and warm refresh on the same installed Nitro
inputs. The local candidate `b885761b` is based on `9f229426` and has the
same core sources as the verified pre-merge build. All 319 focused
tests passed. Ordinary search refreshed the copied module-58 store and
the next search was unchanged. The full audit matched all 46,888 IDs
and found only the intended `RouteRules` transition to ambiguous.
Draft [PR 105](https://github.com/KarlLivesey/pymtheg/pull/105) is in two
independent reviews at `b885761b` against `9f229426`. The broader unit
suite's first run finished with 3,986 passes and one failure at the Unix
socket path limit. All nine cancellation tests passed in a shorter
mirror, where the full suite is running again.
Both independent reviews passed and reproduced the stored refresh and
the single intended Nitro row change. The first passed 319 focused
tests and the second passed 572 related tests. The second independently
recounted 40,062 installed Level 2 sites after the definite `RouteRules`
answer became ambiguous. The full rerun finished with all 3,987 tests
passing. [PR 105](https://github.com/KarlLivesey/pymtheg/pull/105) merged
as `650a14ec` with the exact reviewed tree.
[Review finding](../evidence/c-106/review-findings.md)

**C-111, unnamed TypeScript compiler parameters.** Owns
`symbols.ts`, its regression and the refresh version to be bound at
integration. All 219 stored compiler-pin transient diagnostics reproduced
when analyzed together. Of those, 217 threw from `anchorOf` while
handling an unnamed parameter in a JSDoc function type. The scratch
name guard cleared all 217 and preserved the two parser failures.
A two-file reproduction and a smaller control also distinguish the
stock build from the name guard. The pinned product build at local
`43dac888` reproduces the 217 recoveries and two unchanged parser failures.
The new graph regression fails on stock and passes with the guard. The
constructor-property control also passes. Module 59 is provisional.
All 246 resolution and installed-declaration tests passed on the pinned
server. Ordinary search refreshed the two-file fixture without failures
and the next search was unchanged.
The Microsoft TypeScript warm run remains unscored.
[Cohort evidence](../evidence/c-104/README.md)
The integrated local head `be6a8d3d` uses TypeScript module 60 on
`650a14ec`. All 3,988 tests passed. The exact retry cohort again recovered
217 files and preserved the two parser failures. The 59-to-60 warm
control passed.
[PR 107](https://github.com/KarlLivesey/pymtheg/pull/107) received two
independent reviews at `be6a8d3d`. The first reviewer passed the exact
head, independently reproducing all 219 base diagnostics, the 217
recoveries, the two unchanged parser
diagnostics and the 59-to-60 warm refresh. The second also passed all
3,988 tests and reproduced the cohort with a separate driver. The 217
recovered files contributed 2,774 symbols and 4,732 links. PR 107 merged
as `1300302d` with the exact reviewed tree. The cohort receipt in the PR
records the historical module 59 build; both module 60 reviews confirmed
its hashes. The fixed compiler pin's module 60 attempts both saved an
incomplete cold index with 12,463 failed files and two partial files.
The read-only audit found exactly 217 former transient failures clean
in both modes with unchanged source hashes and no new failures.
Both warm attempts reached the 120-minute total limit in TypeScript
analysis at the default Node heap. The pin remains unscored.
[Attempt and audit receipt](../evidence/coverage-120/typescript-c111-compiler-attempts.json)

**C-99 TypeScript checkpoint.** The frozen provisional build at
`30fae70a` finished the 40-pin attempt list. On standard D20 scoring
the 38 scored pins yield 71.13% source-only, 84.41% paired on initial
attempts and 85.22% paired with the two measured retries. The successful
Effect retry gains 27,003 targets and loses six explained global targets.
The floating-ui retry reproduces the old stored links. Effect's initial
installed index hit heap exhaustion on warm after shared-store metadata
invalidated eight probe-only records on cold. Keep the initial attempts
and retries separate. [Checkpoint](../evidence/coverage-120/typescript-c99-checkpoint.json)

The same eight Effect declaration paths changed inode metadata when two
fresh pnpm 11.20.0 installations shared a store. With copy imports, all
eight kept their first installation's metadata and all hashes matched.
Native pnpm 12.0.0 rejects the copy flag and hard-links under both tested
copy settings. Separate stores isolated the native control. The exact
Effect graph replay with an overlapping copy-mode install finished cold
and warm. It reused all 2,395 files with no stale declaration context.
[Installer controls](../evidence/coverage-120/pnpm-install-isolation.md)

The local C-99 preview `b9bbb9c2` combines the frozen C-99 branch with
the C-111 review head and binds TypeScript module 61. The only merge
conflict was the module version. The pinned Deno, dependency-input and
reindex-equality tests passed all 72 cases. The same tree at `b6ffadca`
on main `1300302d` passed all 3,994 pinned tests with zero failures or
skips. Its build digest matches the module 61 preview. The 40-pin score
above belongs to the earlier frozen build. Both Effect modes completed on module 61,
reused all 2,395 files on warm and matched their frozen counterparts
on all 752,240 links and stored targets and candidates. With D20,
Effect scored 646,463 source-only and 682,702 installed.
[Module 61 replay](../evidence/coverage-120/effect-module-61-replay.json)

The local production branch is based on landed C-111 `1300302d` and
keeps module 61. A new filesystem control found that a pathname using
`..` after a symlink to a regular file could prove a provider even
though the filesystem returns `ENOTDIR`. The correction at `7a9190fb`
requires a directory for intermediate components. The new regression
fails on the previous preview and passes on the correction. Pinned build
and formatting passed, along with all 72 focused tests. Both Effect
replays completed on the corrected build and reused all 2,395 files on
warm. Their normalized links, targets and candidates match the module 61
preview, including the same 646,463 source-only and 682,702 installed
Level 2 links. The corrected product commit `7a9190fb` passed all
3,994 pinned tests with zero failures or skips. Its merge with
`3e44ea34` is clean.
Ordinary graph search refreshed a linked-workspace fixture from module
60 to 61. Both linked calls resolved and the self-import answer stayed
the same. The repeat search was unchanged, and all 12 normalized links
matched a cold module 61 index. The local draft candidate was `b88d248a`.
The local merge `2a14baff` includes main `361c87bb`. The decision ledger
conflict was resolved by retaining both the C-99 and C-113 entries. The
C-99 product and test files match `b88d248a`; the core build and all six
linked-provider tests passed on the merged tree at the default heap.
T3 failed to attach the thread to the product worktree. It failed again
at the thread metadata update when retried using `2a14baff`. The PR tool
remains bound to the evidence branch, and the draft is pending.

**C-112, conditional Rust tuple elements on Bevy.** Owns diagnostic
evidence under `evidence/c-112/`. The first Bevy visibility experiment
still reaches the lookup limit. Two unknown aliases are downstream of
`bevy_render/src/lib.rs`, which the parser rejects at a `cfg` on a tuple
element. Pinned rustc accepts the reduced tuple under both settings.
Verify a scratch grammar correction against the fixed source, verify
that tuple-element conditions survive the graph parse, and replay the
captured Bevy request at the same limit. Production parser and refresh
ownership can be bound after C-96's review. No modified Bevy input is
eligible for coverage scoring.
[Bevy proof and limits](../evidence/c-107/README.md)

The scratch grammar passed its corpus tests and made 24 pinned Bevy files
parse cleanly. The other 2,015 parse results matched byte for byte. The
exact render root captured 556 links and retained the tuple element's cfg
condition. Replacing only that parse result in the captured request gave
both diagnostic aliases a crate owner. With the private-foreign alias
filter the replay completed helper stabilization and stopped at 33,100
completed post-export lookups, inside the `compile_error` macro in
`bevy_reflect`. A separate 64-million-entry diagnostic stopped in the same
lookup. Bevy remains unscored.
[Tuple grammar and replay evidence](../evidence/c-112/README.md)

The production grammar candidate is `c81bcabb` on main `1300302d`.
It reproduces WASM `2cd71c12` and recovers 24 exact Bevy parses.
The builder passed all 3,990 unit tests and 54 focused tests. The local
preview `3ab76dba` combines C-112 with corrected C-96 `745dba81` and main
`361c87bb`, preserving C-96's version 58 and binding the new grammar to
version 59. Build, formatting and all 61 focused tests passed. Ordinary
graph search with the new bytes at version 58 retains the cached failure.
At version 59 it reindexes both fixture files, clears the failure and
resolves the decorated element with its cfg condition. The repeat search
and fresh index produce identical stored rows using the same project ID.
The preview remains local pending C-96 integration. Bevy is unscored.

**C-113, isolate pnpm dependency metadata during installed sweeps.**
Owns `scripts/sweep/install.mjs`, its installer tests and
`evidence/c-113/`. Existing pnpm 8–11 installations can copy packages
from a shared content store. Native pnpm 12.0.0 rejects that flag and
ignores the tested settings. Keep its stores separate per checkout, with
the same arrangement for the other pnpm 12 route. Preserve lockfile,
script, workspace and install validation behavior. Verify the two-install
metadata controls and the fixed Effect warm run with overlapping installs.
Record failed or incomplete attempts separately. Score rules and product
graph logic are outside this chunk.
[Installer controls](../evidence/coverage-120/pnpm-install-isolation.md)

Draft [PR 108](https://github.com/KarlLivesey/pymtheg/pull/108) opened at
`a00b9c09`. The two-install controls pass on all five installer routes.
The exact Effect overlap replay reused all 2,395 files with zero stale
contexts. Build, formatting and focused tests passed; the first
independent review passed on the exact head. It reproduced all five
base failures and corrected results, with frozen lockfiles and disabled
scripts and hooks. The independent Effect attempt was stopped during cold
analysis after the overlapping install had completed. The retained
completed warm receipt was audited. The second review reproduced the
Effect replay end to end and confirmed the installer behavior. It found
that the rationale covered native pnpm 12.0.0 but was worded as applying
to Corepack 12.25.1 as well. The corrected draft is at `31944874`. With a
shared store, Corepack 12.25.1 copies with the flag and hard-links by
default. Both pnpm 12 routes keep separate stores in the sweep. The
installer's executable lines match the earlier draft, all 12 focused
tests passed. The first fresh review passed, independently confirming
the shared-store controls and all 13 focused checks on the current-main
preview. The second review found the same overstatement in a test
comment and asked for a committed command to reproduce the Corepack
receipt. Draft `3d4f20ab` fixes the comment and extends `--spellings`
to generate both Corepack rows with arguments and exits. The command
reproduced all ten controls, and all 12 focused tests passed. The
two fresh reviews passed at `3d4f20ab`. Each regenerated both Corepack
rows from the README command and passed 59 sweep and 86 focused tests
on the merged tree `61cbebfd` against `3e44ea34`. The earlier preview
`517e63bd` on main `1300302d` passed all 3,995 pinned tests. The updated
preview `188d5f42` against `3e44ea34` passed all 4,003 pinned tests at the
default heap. The final four-file delta consists of the opt-in evidence
harness, its receipt and documentation, and one test comment. PR 108
merged as `361c87bb`, whose tree matches the reviewed `61cbebfd`.

**C-114, Bevy conditional glob diagnostic.** The `compile_error` lookup
followed an import enabled only when a backend is active, while the call
requires both backends to be inactive. That contradiction led to repeated
type lookups through root globs. Skipping the one edge in the root-only
scratch replay completed 492,317 post-export lookups at the fixed
16-million limit, reaching a `bevy_image::TextureAccessError` import.
With all 24 failed parses refreshed, the matched control moved from
34,406 to 135,199 completed post-export lookups and reached a `writeln!`
call in `bevy_dev_tools`. Both replays remain incomplete.
[Trace and diagnostic limits](../evidence/c-114/README.md)

The narrow next diagnostic owns new files under `evidence/c-114/` only.
Test whether the resolver can use its existing cfg solver to omit an
incompatible glob before resolving the target path. Keep uncertain
guards and feasible alternatives. Confirm the effect on ordinary graph
results with compiler-backed controls and on the all-recovered Bevy
request at the fixed lookup limit. Crate-name lookup through prelude
globs is a separate question.

The general scratch guard passed ten whole-index controls and 21 pinned
rustc configurations. It reads the current lookup conditions and the
same import conditions the existing target resolution would add. At the
fixed 16-million limit on the all-recovered request it increased completed
post-export lookups from 34,406 to 135,222 and omitted 23 incompatible
glob traversals. The next stop is `Ordering::Equal` in Bevy's
`picking_debug.rs`, inside a type lookup for `bevy_picking::prelude`.
Both runs reached the limit before publishing graph outcomes.
[General diagnostic](../evidence/c-114/general-glob-method.md)

**C-115, skip an impossible TypeScript retry shortcut.** A stored failure
with ranges or analysis metadata cannot match the single-diagnostic result
the broken-configuration retry shortcut constructs. The local candidate
`35d1c589` declines before building the shortcut's model. Full analysis
still retries the file. The pinned controls reduce warm model builds from
two to one for a JS syntax failure in both source-only and installed
fixtures, with identical stored rows and diagnostics. The broken-config
and clean controls keep their previous model counts and decisions. The
broken-config regression and all six analysis-path tests passed. The fixed
Microsoft TypeScript pin has not been rerun with this candidate.

The local integration preview `746c09eb` joins the C-96 correction,
C-99 and C-115 with main `361c87bb`. The pinned core build, formatting,
59 sweep tests and 19 focused graph tests passed. The exact preview tree
is `e4ef59370ea022784980ce977ab371ec3c6c0988`. No corpus score follows from
this test run.

The next preview `e33459ae` adds C-112 and Rust module 59 to that tree.
Core build, formatting and all 22 focused tests pass at the default Node
heap. Mode runs on the same build cover all TypeScript pins, the Go pair
and source-only Rust. The single Microsoft TypeScript pin keeps its
120-minute limit. Other attempts keep their 60-minute limit.

A fresh capture from that exact build contains 2,039 pinned Bevy Rust
files, 104 context records and 594,571 parsed links. Four scratch resolver
variants reached the 16-million lookup limit without returning analysis.
Stock and cfg-only pruning stop in `reflect`. The scoped provider
inventory advances to `type_name`, with or without cfg pruning. The
cfg guard still avoids eight glob traversals and 32,900 standard-provenance
lookups. All ten reduced graph cases and 21 compiler configurations pass.
The follow-up applies the existing Rust visibility check to foreign
aliases. All nine scope controls preserve their graph snapshots, including
private foreign, crate-only and private local imports. The same Bevy
request then gets past both helper lookups. The visibility variant reaches
34,406 post-export completions. Adding the cfg guard reproduces 135,222
and stops inside `bevy_picking::prelude`. Both hit the lookup limit.
[Integrated Bevy diagnostic](../evidence/coverage-120/integrated-rust59-bevy.json)

A separate sensitivity control adds `::` to four glob paths in the captured
`picking_debug.rs` facts. At the same 16-million limit it completes 511,734
post-export lookups and stops at another prelude lookup in `bevy_sprite`.
Pinned rustc confirms that a direct local module can shadow a crate name,
a competing glob yields E0659, and an explicitly rooted path selects the
external crate despite the glob. The modified facts supply no corpus score.

**C-116, deferred TypeScript imports.** Local candidate `a6ea54bb`
uses the dynamic import route for literal deferred imports and avoids the
compiler assertion in generic callee queries. All six reduced fixtures
with exact pinned bytes recover. Three deferred import controls, seven
dependency or Deno controls, build and formatting pass. An ordinary query
refreshes the module 61 fixture to 62, resolves the callback's call and
leaves the repeat query unchanged. This candidate is separate from the
running module 61 benchmark build.

**Integrated Rust 59 first exports.** On the frozen `e33459ae` build,
all 40 Go source-only pins finished. Including complete library modules,
5,271,468 of 5,810,060 Go links are at Level 2 (90.73%). The 40 paired
results start at 5,314,227 of 5,809,820 (91.47%) with two source-only
fallbacks. An isolated cache preparation lets gRPC use the offline route
on cold and warm. It retains all 241,436 link sites and all prior definite
targets and increases Level 2 from 214,620 to 229,862. The OpenTelemetry
retry also reports `used` on cold and warm. With both retries the paired
result is 5,329,539 of 5,809,812 (91.73%) with all 40 warm offline routes
used. Mountpoint uses the verified inputs for
all 12 Git links on cold and warm and records 60,568 of 94,030 Rust links
at Level 2. Prepared offline retries for Actix, Helix and Ratatui also
report `used` on both indexes. Six more locked-cache retries report
`used` on both indexes. The mdBook retry preserves two Rust parse
failures and exit 2 in both passes. The original attempts are retained.
The 39-pin TypeScript source-only partition also finished, including pnpm.
It records 3,464,357 of 4,867,512 links at Level 2 (71.17%). The separately
scheduled Microsoft TypeScript pin remains outside that figure.
The paired Directus stores each have 240,270 TypeScript links. Preparing
its installed declarations removes all 199,959 `incomplete-config` reasons.
[First exports](../evidence/coverage-120/integrated-rust59-first-exports.json)

The same 39-pin TypeScript partition in paired mode records 4,154,082
of 4,867,512 links at Level 2 (85.34%). Babel's installed run exhausted
the heap and Fresh lacks an install manifest. Both select their source-only
graphs. The measured denominator leaves a gap of 226,679 targets to 90%.
The separate Microsoft TypeScript attempts reached the 120-minute limit
during the warm index in both modes. [Paired partition](../evidence/coverage-120/integrated-rust59-typescript-39.json) ·
[Compiler attempts](../evidence/coverage-120/integrated-rust59-compiler-attempts.json)

The native Rust retries use 87 signed Fedora packages and locked offline
Cargo inputs. Dioxus, Alacritty and Tauri all report `used` in both passes.
Their Level 2 counts are 134,138 of 150,404, 26,021 of 31,393 and 72,923 of
88,113 respectively. Tauri records eight Rust parse failures on both passes.
[Prepared native exports](../evidence/coverage-120/integrated-rust59-first-exports.json)

An interim Rust snapshot on the same build scores 1,498,069 of 3,999,523
source-only links (37.46%). The paired view scores 1,862,224 (46.56%) on
the same denominator, including 19 pins with verified offline results.
Both percentages cover 35 scored pins. Polars, SWC and TiKV reached the
cold wall limit, and Bevy and rustix were still running at capture.
[Interim Rust snapshot](../evidence/coverage-120/integrated-rust59-rust-progress.json)

**TypeScript file-scope binding reuse.** On the exact compiler pin,
a bounded model trace reached the 377,765-byte `manyConstExports`
baseline and spent its remaining allowance in JavaScript scope analysis.
Each use of `exports` repeated the file-level search. Local candidate
`88827cb7`, built on the deferred-import correction, reuses that search
by name within one parsed file. It classifies all 10,001 occurrences in
the exact fixture after one file-level search. The isolated full model
finishes in 5.9 observed seconds, with 27,190 readable source files and
17 groups. The stock 240-second fixture and model probes timed out. A
longer fixture replay returned all 10,001 classifications byte for byte
with the same digest as the candidate and 10,001 file-level searches.
All 21 scope boundary comparisons preserve classifications, and the
100-, 200- and 400-write controls each drop to one file-level search.
Core build, formatting and all 195 focused tests passed. On this
candidate the source-only compiler sweep finishes with 422,992 of 507,602
TypeScript links at Level 2. Cold and warm both report 12,456 failed files.
The installed cold index takes 51.4 observed minutes, down from 109.1
minutes on the frozen build. Its warm process exhausts the default heap.
The retained installed store has 922,442,851 characters of serialized
TypeScript file results. This identifies a warm-memory hypothesis for a
separate replay.
[Scope diagnostic](../evidence/coverage-120/typescript-file-scope-lookup.json)
· [Exact corpus attempts](../evidence/coverage-120/typescript-scope-corpus-attempts.json)

**Bevy contextual lookup memo.** A scratch index buckets each trace by
one required ancestor and still returns the oldest matching variant.
The 16-variant control matches the previous completed-answer digest and
blocked lookup on the unchanged capture. Trace tests fell from
10,302,606 to 6,900,698 over the same 16 million resolver calls. Two
seeded comparisons with FIFO memo selection reproduce all 59,666 reads.
With 64 variants the unchanged Bevy capture completed 511,825 post-export
lookups, up from 135,222. A replay stopped at the original completion
count reproduces the original completed-answer digest in 12,563,098
entries, down from 15,987,049. The new stop is the `pickable` value lookup in
`picking_backend.rs`, inside `bevy_math::prelude`. Both configurations
reached the operation limit without publishing graph rows.
At 32 million calls the 16,384- and 32,768-key variants complete 629,136
and 629,137 post-export lookups respectively. Both stop in `PrimaryWindow`
resolution in the camera example. A separate full-duration diagnostic
reached the wall limit with no graph. Its last sample had 165 million
resolver entries and 956,000 completed post-export lookups.
[Lookup evidence](../evidence/coverage-120/bevy-indexed-lookup-diagnostic.json)

**Effect's Vitest declarations in Deno manual mode.** The installed Effect
store has 23,883 unresolved `assert.*` calls with reason `no-symbol`.
The pinned compiler finds Chai declarations through Vitest when it reads the
installed checkout directly. The captured user config reproduces the loss
at `packages/vitest/src/index.ts`, where the snapshot host withholds the
bare Vitest import. Pinned Deno 2.9.8 selects the installed Vitest runtime
and the same declarations offline. Import-map and `deno` condition controls
select different entries. Candidate `33361b9a` requires the captured default
routes and selected declarations to agree. It recovers all 64 exact sample
sites, passes six focused tests and all 63 installed-declaration tests, and
fails the new regression on its base. The exact Effect installed score rises
from 682,702 to 714,438 of 752,240 links. The audit finds 31,736 new definite
targets, zero withdrawals and zero retargets. The source-only results match
across all 752,240 links. Both candidate warm passes reuse all 2,395 files.
[Vitest declaration diagnosis](../evidence/coverage-120/effect-vitest-declaration-diagnosis.json)

**Drizzle workspace build inputs.** Script-free pnpm installation leaves the
locked `drizzle-orm` link pointing to an absent `dist` directory. A direct
compiler probe that supplies nine source entries recovers checker signatures
at 1,653 of 2,693 selected sites in three test files. The build strips
internal declarations and rewrites declaration imports. Running just its
pinned TypeScript emit writes 448 declaration files and exits 2 because the
generated Prisma client is absent. The registry package's signature and
attestation verify. Its attested commit differs from the pin in three
unrelated workflow files. The package source, build scripts, root
TypeScript config, workspace definition and lockfile match. A replay
mounts the original installs read-only and places the published artifact
under an ignored dependency directory. It raises the pin's installed score
from 129,198 to 180,936 of 188,916 links. The warm pass reuses all 972 files.
Every previous definite target remains and both indexes exit 0. This
prepared run is recorded separately from the primary cohort.
[Drizzle diagnosis](../evidence/coverage-120/drizzle-workspace-diagnosis.json) ·
[Replay script](../evidence/coverage-120/drizzle-verified-declarations.sh)

**Rust cfg-incompatible glob imports.** Integrated candidate `49b32835`
combines the TypeScript changes with Rust module 60, which skips a glob
when the lookup and effective import conditions cannot hold together.
The new cfg-selected module test fails on the parent and passes on the
candidate. The build, formatting and 38 focused Rust tests pass.
The full suite and the 39-pin TypeScript pair are running at the default heap
on this candidate.

**Rustix, TiKV and Polars completion.** With the cfg check, the exact
Rustix analysis returns in 713,481 resolver entries. The frozen build
was still resolving `Dev` at the four-million-entry diagnostic limit and
reached the cold wall limit in the production sweep. On the integrated
candidate, both source-only passes finish in 194.643 observed seconds and
score 27,589 of 68,659 Rust links. The warm pass reuses all 461 files.
The first offline attempt lacks cached dependencies. Independent scratch
copies select the same generated lockfile from the unchanged, unlocked
pin. With that cache, the offline route reports `used` in both passes and
scores 28,687 of 68,659 links.
Of the other four pins replayed on the cfg candidate, Arrow gains 226
Level 2 links and Embassy gains two. Actix and Axum keep their counts.
All four preserve every previous definite target.

Reusing contextual traces during the first provenance pass takes the
TiKV diagnostic past `test_func_init` and into post-export decisions.
It matches all 7,723 baseline queries in order. Polars stays inside
`polars_bail` with or without early reuse. The separate absolute-import
controls also stay there. Candidate `a5a02dfc` passes nine focused tests,
including 200 seeded edits, and reproduces all 39,819 stored ripgrep
links and their evidence. Its exact TiKV attempt is in progress.
[Resolver study](../evidence/coverage-120/rust-resolver-wall-study.json)

The installed Babel diagnostic injected failures at two known checker
hotspots. The normal recovery path reached both fault sites. The next heap
exhaustion occurred in `getSymbolAtLocation` for `path.get("expressions")`
in `decorators.ts`, after 1.5 million compiler types and 531,020 cached
intersections. The diagnostic returned exit 3 and supplies no graph.
[Babel checker receipt](../evidence/coverage-120/babel-third-checker-failure.json)
A source-only SWC retry on `88827cb7` also
reaches the original 60-minute wall limit during cold TypeScript analysis.

**TypeScript full-analysis memory.** The installed Microsoft TypeScript warm
retry published 993,182 links in a scratch store after releasing decoded
prior results before opening the compiler programs. The checkout and installs
were read-only. The prior attempt exhausted the heap during warm analysis.
The diagnostic still reports 12,456 failed files, all under `tsc/testdata`,
and two partial files. The production change passes 165 focused checks.
The exact installed sweep on `15e84320` finishes with 424,523 Level 2
TypeScript links including library modules out of 507,602 (83.63%).
Both indexes report 12,456 failed fixture files. The cold pass takes
2,061.539 observed seconds and warm takes 1,868.887, both at the default
heap. The matching source-only sweep is running.
[Diagnostic receipt](../evidence/coverage-120/typescript-release-stored-results-probe.json) ·
[Installed sweep](../evidence/coverage-120/typescript-release-stored-results-installed.json)

**Ionic independent installed roots.** Ten additional tracked npm roots
installed with no scripts and no missing declared packages. With the pin and
build fixed, the diagnostic adds 7,380 Level 2 links including library modules
across the same 118,874 sites. Warm reuses all 1,850 files. Both passes report
one partial file. The changed declaration set introduces 211 resolved links
that become ambiguous and changes 7,629 library targets, including 5,231
that change only version or version provenance. This is a separate attempt
pending a closer audit of the changed targets.
[Preparation and comparison](../evidence/coverage-120/typescript-ionic-additional-roots.json)

**Rust parse recovery.** Local candidate `f7d892e3` reads primitive-named
turbofish calls, higher-ranked bounds after a plus, and numbered tuple fields
in struct patterns. On the exact 40 Rust pins, nine files become readable
and all 22,614 previously clean trees match. Vector and Nushell each recover
two files, and SWC recovers five. The 17 remaining failures persist.
The new grammar was rebuilt byte for byte on the pinned server and 52 focused
tests pass. Matched source-only graph replays gain 648 Level 2 links on Vector
and 80 on Nushell. The recovered files add 1,535 and 183 Rust links
respectively. No previous resolved or library target changes. The full TiKV
replay with early Rust lookup reuse still reaches the cold wall limit.
[Matched replays](../evidence/coverage-120/rust-grammar-0016-graph-comparison.json)

**Frozen 120-pin sweep.** On `e33459ae` at Node's default heap, the original
partitions and the prepared retries give these link-weighted results on
each language's own 40 pins.

| Language | Source-only pins scored | Source-only | Paired primary | Paired with verified retries |
| --- | ---: | ---: | ---: | ---: |
| Go | 40 | 90.73% | 91.47% | 91.73% |
| Rust | 35 | 37.46% | 40.08% | 56.26% |
| TypeScript and JavaScript | 39 | 71.17% | 85.34% | 85.34% |

The two Go retries bring the verified offline routes to 40. The 17 selected
Rust retries bring the usable offline routes to 25. The Rust score with
`seen` upgrades excluded is 40.04%. Microsoft TypeScript stops on warm in
both TypeScript modes. Bevy, Polars, Rustix, SWC and TiKV have no source-only
score on this build. The later Rustix completion and other candidate runs
have separate build digests.
[Exact attempts and retry selections](../evidence/coverage-120/integrated-rust59-frozen-120.json)

Five additional prepared Rust retries on the same frozen build finish
cold and warm with `used`. The locked pin keeps its lock bytes. Each
unlocked pin generates the same lock in two disposable checkouts from
its prepared cache. The 30 usable offline routes raise the paired score
to 2,311,277 of 3,999,523 links (57.79%). The score including only
`none-seen` upgrades is 40.30%.
[Additional retries](../evidence/coverage-120/integrated-rust59-rust-cache-follow-up.json)

**Remaining Bevy and TiKV syntax.** Local candidate `37c9ad2d` reads
type-position turbofish, negative integer const arguments, bounded
associated type defaults, unit where predicates and trailing commas
in closure parameters. The grammar reads all six previously failed
files on Bevy and TiKV and one on Embassy. All 22,623 syntax trees that
patch 0016 already read are identical across the 40 pins. The pinned
compiler and grammar agree on the positive suite and four malformed
controls. The pinned grammar rebuild matches byte for byte, all 51
focused tests pass, and ordinary search refreshes a module-61 store
before reusing it on the next query. Bevy and TiKV graph replays with
the experimental grammar are running separately.

**Current Rust opacity sample.** The resolver reproduces the stored
opacity reason on 192 sampled links each from Vector, Nushell and
Embassy. Derive and attribute witnesses often overlap at the same
site. `defmt::Format` appeared at 118 of the Embassy sites. The
focused control for cfg-incompatible derive imports already passes
on the parent, so that trial makes no product change.
[Sample counts](../evidence/coverage-120/rust-opacity-sample.json)

**Attribute guards and the `defmt` derive.** Local candidate `882d5603`
keeps application predicates in the interned source context for
`cfg_attr` links. It records the verified registry `defmt::Format` type
and derive facets under the existing provenance rules. The compiler
checks pass on defmt 1.0.1, 1.1.1 and 1.2.0. A local implementation
override can generate a sibling `Option` alias, and the graph continues
to withhold that route. All 64 focused tests pass. Ordinary search
refreshes the store to Rust module 63, recovers the named library target
under the existing scope assumption, and then reuses it. Matched
Embassy sweeps are running.
