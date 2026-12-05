# Rule audit: hard coding and guesses in existing resolution rules

Main `61534115`, source-only sweep (`scripts/sweep/run.mjs --local-build .`) of
10 pins per language from `sweep/repos-120.json`:

- Go: gin, chi, cobra, bbolt, raft, zap, klog, fzf, task, restic
- Rust: ripgrep, redb, crossbeam, fjall, cortex-m, serde, tower, async-executor, strum, rayon
- TypeScript: zod, zustand, changesets, yargs, floating-ui, hono, oclif/core, trpc, date-fns, react-hook-form

## Wrong-link sample

`sample.mjs WORK LANG 40 SEED` draws definite links (resolved, single or set,
and library targets; `contains` excluded) round-robin over strata of link
kind × target shape × data shape, spread across pins. Each was checked by hand
against the pinned source.

| Language | Sampled | Wrong |
| --- | ---: | ---: |
| Go (seed 11) | 40 | 0 |
| Rust (seed 23) + method calls only (seed 31, `ONLY='^(calls\|references\|values)\|.* [^ ]*\.'`) | 40 + 30 | 0 |
| TypeScript (seed 41) | 40 | 0 |

Calls through a local func literal or closure and uses of generic parameters
target the enclosing declaration, as documented. One TypeScript set
(`File` in react-hook-form) carried a target from the hand-written Node table (H1).

## Findings

| # | Where | What | Changes resolution | Action |
| --- | --- | --- | --- | --- |
| H1 | `typescript/global-types-node.ts` | Hand-written copy of @types/node 24's globals, used when node types are expected but not installed | Yes: 1,203 of 454,996 links in the 10 TS pins carry a `node` `declared-builtin` target | Removed (#298) |
| G1 | `go/import-names.ts` `plausibleNames`, `go/resolve-library.ts` `libraryImport` | Unnamed dependency import bound to a qualifier by its path's name (last element, `go-`/`-go`) | Yes: definite library links by naming convention | Bind only by elimination (#299) |
| H2 | `typescript/rename-builtins.ts:8-9` | `createRequire`/`pathToFileURL` from `node:module`/`node:url` keep `require` real | Classifies `require`; binding origin is proven | Keep: runtime module semantics |
| H3 | `typescript/global-types.ts`, `library.ts` | `@types/node` / `node` names to detect a missing node type package | Withholds only after #298 | Keep |
| H4 | `go/gomod-imports.ts` `STD_ROOTS`; `rust/resolve-state.ts` `standardDerives`, `coreStatementMacros`; `rust/macro-rules-tokens.ts`; `rust/parse.ts` `scopeNeutralStandardMacros` | Hand lists of standard-library items | Language std only | Keep; could come from the generated std tables |
| H5 | `go/resolve-library.ts` `testdataProvides` | `testdata/src/<path>` treated as checkout | Withholds only | Keep |
| A1 | Rust assumption E4 (docs/support.md) | Unseen macro output assumed not to define a standard macro name or rebind `derive` | Yes, recorded known limit | Listed; withholding would drop most std macro links beside any opaque macro |
| A2 | TS `ts-unbuilt-entry-is-compiler-emit` (C-25) | Unbuilt workspace entry mapped to its compiler emit source | Recorded in `data.assumes` | Listed; sampled cases correct |

Comments that name projects (`checker-bound.ts`, `receiver-arms.ts`,
`toolchain-cargo.ts`, `resolve-in-scope.ts`) change no behaviour.

## Re-audit of main `05961b75` (since `61534115`)

| # | Where | What | Changes results | Action |
| --- | --- | --- | --- | --- |
| H6 | `source-filter.ts` `alwaysExcluded` | `.codegraph` (another tool's index folder) never walked | Files under it are never indexed, whatever Git's rules say | Removed; Git's ignore rules and `graph.exclude` decide |
| H4 | `go/gomod-imports.ts` `STD_ROOTS` | Hand list of standard-library roots (lacked Go 1.27's `uuid`) | Yes | Replaced by the generated `go list std` table (#397) |
| G2 | `rust/cargo-cache-resolve.ts` | Without Cargo, versions chosen by a hand re-implementation of Cargo's offline resolver (highest cached version meeting each requirement) | Which dependency source is read | Listed: not Cargo's output; withholding loses links only where Cargo is absent or cannot resolve |
| D1 | `go/dependency-check.ts` | Second copy of the module-cache location and case escaping (`go/dependency-names.ts`) | No | Listed: one implementation should serve both |

No new named library, crate, package, macro or project in resolution or
analysis code. Package-manager and Deno file names (`dependency-check.ts`,
`identity.ts`, `deno*.ts`, `workspace.ts`) are toolchain formats.

## Level 2 before → after

`level2.mjs SCRATCH RESULTS MODULE` (run from the checkout) counts resolved
links and level-2 library targets per pin, the rule of `evidence/rank-go/scan.mjs`.

TypeScript, #298 (same 10 pins; links in the TS pins only):

| Pin | Main | #298 |
| --- | ---: | ---: |
| changesets | 21.39% | 21.39% |
| zod | 81.62% | 79.50% |
| date-fns | 90.40% | 74.08% |
| floating-ui | 52.69% | 52.04% |
| hono | 57.87% | 57.40% |
| oclif/core | 77.54% | 68.24% |
| zustand | 72.35% | 71.92% |
| react-hook-form | 56.93% | 53.06% |
| trpc | 64.52% | 63.51% |
| yargs | 48.52% | 40.55% |
| **All** | 305,359 / 454,265 = **67.22%** | 287,961 / 454,265 = **63.39%** |

The 17,398 links lost are global (ES, DOM, Node) answers in programs that
expect `@types/node` but do not have it installed; they are now
`missing-global-types`, as for any other missing type entry. The generic rule
that recovers them is reading `@types/node`'s own declarations where they are
installed (the installed sweep mode already does).
